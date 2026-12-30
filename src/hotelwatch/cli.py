"""Command line: `hotelwatch run | scan | build | validate | show`."""

from __future__ import annotations

import argparse
import json
import logging
import re
import sys
import time
from dataclasses import replace
from pathlib import Path

from hotelwatch import __version__, clock, collect, scorecard, site, track, waiting
from hotelwatch.alerts import evaluate, send_ntfy, write_alerts
from hotelwatch.config import FinderError, read_finder_config
from hotelwatch.fx import Converter
from hotelwatch.http import BlockedError, fetch_json
from hotelwatch.models import Reading, Watchlist, WatchlistError, load_watchlist
from hotelwatch.pricelog import HotelLog, load_log
from hotelwatch.providers import ProviderError, get_provider
from hotelwatch.scan import ScanResult, run_scan
from hotelwatch.storage import (
    append_readings,
    append_scan_results,
    build_site_data,
    load_history,
    load_scans,
    write_json,
)

log = logging.getLogger("hotelwatch")

DEFAULTS = {
    "watchlist": Path("watchlist.json"),
    "history": Path("data/history.jsonl"),
    "scans": Path("data/scans.jsonl"),
    "site": Path("docs/data/history.json"),
    "alerts": Path("data/alerts.json"),
}
NO_ANSWER = 50  # replies in a run, all without a price: the source is not really working
MANY_FAILURES = 0.1  # of a run's requests


def _nights(n: int) -> str:
    return f"{n} night" if n == 1 else f"{n} nights"


def _read_watchlist(path: Path) -> Watchlist:
    try:
        return load_watchlist(json.loads(path.read_text()))
    except FileNotFoundError:
        raise WatchlistError(f"{path} not found") from None
    except json.JSONDecodeError as exc:
        raise WatchlistError(f"{path} is not valid JSON: {exc}") from exc


def _finder_paths(args: argparse.Namespace) -> tuple[Path, Path, Path]:
    """finder.json sits next to watchlist.json, its data next to history, its page data next to
    the main site file, unless overridden."""
    config = args.finder_config or args.watchlist.parent / "finder.json"
    data_dir = args.finder_dir or args.history.parent / "finder"
    out = args.finder_site or args.site.parent
    return config, data_dir, out


def _rebuild_finder_site(args: argparse.Namespace) -> bool:
    config, data_dir, out = _finder_paths(args)
    if not config.exists():
        return False
    site.write_site(read_finder_config(config), data_dir, out)
    return True


def _rebuild_site(args: argparse.Namespace, watchlist: Watchlist) -> None:
    write_json(
        args.site,
        build_site_data(watchlist, load_history(args.history), load_scans(args.scans)),
    )


def cmd_validate(args: argparse.Namespace) -> int:
    wl = _read_watchlist(args.watchlist)
    for t in wl.targets:
        get_provider(t.provider)
        print(f"ok  {t.id}: {t.room} · {t.check_in} → {t.check_out} ({_nights(t.nights)})")
    for s in wl.scans:
        get_provider(s.provider)
        print(
            f"ok  {s.id}: {s.room} · {_nights(s.nights)} · check-ins {s.from_date} → {s.to_date} "
            f"({len(s.check_in_dates())} dates)"
        )
    print(f"{len(wl.targets)} target(s), {len(wl.scans)} scan(s) valid")
    config, _, _ = _finder_paths(args)
    if config.exists():
        cfg = read_finder_config(config)
        print(
            f"ok  finder: {len(cfg.locations)} places · {cfg.requests_per_day:,} requests a day · "
            f"{_nights(cfg.nights)} · up to {cfg.far_days} days ahead · hotels rated "
            f"{cfg.min_rating} or better by {cfg.min_reviews} or more"
        )
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    wl = _read_watchlist(args.watchlist)
    history = load_history(args.history)
    providers: dict[str, object] = {}
    fx = Converter()
    readings: list[Reading] = []
    alerts = []
    failures = 0
    blocked = 0
    today = clock.today()
    if not args.dry_run:
        write_alerts(args.alerts, [])  # clear the last run's

    for t in wl.targets:
        if t.is_past(today):
            log.info("%s: check-in %s has passed, not checking it any more", t.id, t.check_in)
            continue
        prior = [r for r in history if r["target_id"] == t.id]
        try:
            if t.provider not in providers:
                providers[t.provider] = get_provider(t.provider)
            provider = providers[t.provider]
            reading = provider.fetch(t)  # type: ignore[attr-defined]
        except BlockedError as exc:
            # The site's bot check refused us even after retries. Not a bug on our side, so it
            # doesn't fail the run; the next run retries and any fallback target keeps data flowing.
            blocked += 1
            log.warning("%s: blocked by the site's bot check, will retry next run (%s)", t.id, exc)
            continue
        except Exception as exc:
            # Whatever goes wrong with one hotel, the others' readings must still be saved.
            failures += 1
            unexpected = not isinstance(exc, (ProviderError, RuntimeError))
            log.error("%s: %r", t.id, exc, exc_info=unexpected)
            continue
        reading = replace(reading, fx_rate=fx.rate(reading.currency))
        readings.append(reading)
        if not args.dry_run:
            append_readings(args.history, [reading])  # at once, in case the run is cut short
        new_alerts = evaluate(t, reading, prior)
        alerts.extend(new_alerts)
        if not args.dry_run:
            write_alerts(args.alerts, alerts)
        price = f"{reading.price:,.0f} {reading.currency}" if reading.price else "unavailable"
        log.info(
            "%s: %s (%s)%s",
            t.id,
            price,
            reading.plan_name or reading.note,
            f" · {len(new_alerts)} alert(s)" if new_alerts else "",
        )

    if args.dry_run:
        for r in readings:
            print(json.dumps(r.to_record(), indent=1, ensure_ascii=False))
        for a in alerts:
            print("ALERT", a.message)
        return 1 if failures else 0

    _rebuild_site(args, wl)
    if alerts and send_ntfy(alerts):
        log.info("sent %d alert(s) via ntfy", len(alerts))
    log.info("wrote %d reading(s); %d failure(s); %d blocked", len(readings), failures, blocked)
    if blocked:
        print(f"::warning::{blocked} target(s) blocked by a site bot check; will retry next run")
    return 1 if failures else 0


def cmd_scan(args: argparse.Namespace) -> int:
    wl = _read_watchlist(args.watchlist)
    scans = [s for s in wl.scans if not args.only or s.id in args.only]
    if not scans:
        log.error("no scans to run")
        return 2
    providers: dict[str, object] = {}
    fx = Converter()
    results: list[ScanResult] = []
    today = clock.today()
    for s in scans:
        dates = s.check_in_dates(today)
        if not dates:
            log.info("%s: the whole window has passed, not scanning it any more", s.id)
            continue
        try:
            if s.provider not in providers:
                providers[s.provider] = get_provider(s.provider)
            provider = providers[s.provider]
        except ProviderError as exc:
            log.error("%s: %s", s.id, exc)
            continue
        result = run_scan(s, provider, fx, today)  # type: ignore[arg-type]
        results.append(result)
        # Saved scan by scan, so a job that runs out of time keeps what it has. A scan the bot
        # check blocked outright has nothing to say; storing it would make the page read "nothing
        # available" instead of keeping the last real prices.
        if not args.dry_run and not (result.blocked and not result.points):
            append_scan_results(args.scans, [result])
        priced = [p for p in result.points if p.price is not None]
        if priced:
            best = min(priced, key=lambda p: p.price or 0)
            log.info(
                "%s: %d/%d dates priced, cheapest %s at %s %s (%d failure(s))",
                s.id, len(priced), len(dates), best.check_in,
                f"{best.price:,.0f}", result.currency, result.failures,
            )  # fmt: skip
        else:
            log.warning("%s: no priced dates (%d failure(s))", s.id, result.failures)

    if args.dry_run:
        for r in results:
            print(json.dumps(r.to_record(), indent=1, ensure_ascii=False))
        return 0

    blocked_out = [r for r in results if not r.points and r.blocked]
    for r in blocked_out:
        log.warning("%s: blocked by the site's bot check; keeping the previous results", r.scan_id)
        print(f"::warning::{r.scan_id} blocked by a site bot check; will retry next run")
    kept = [r for r in results if r not in blocked_out]
    _rebuild_site(args, wl)
    total_failures = sum(r.failures for r in kept)
    log.info("wrote %d scan result(s); %d failed date(s)", len(kept), total_failures)
    # Partial failures are tolerated; a scan with no data at all (and not blocked) is a job failure.
    return 1 if any(not r.points for r in kept) else 0


def cmd_build(args: argparse.Namespace) -> int:
    _rebuild_site(args, _read_watchlist(args.watchlist))
    print(f"wrote {args.site}")
    if _rebuild_finder_site(args):
        print(f"wrote {_finder_paths(args)[2]}")
    return 0


def cmd_find_fetch(args: argparse.Namespace) -> int:
    deadline = time.monotonic() + args.max_minutes * 60
    config, data_dir, _ = _finder_paths(args)
    cfg = read_finder_config(config)
    if only := [loc_id for loc_id in re.split(r"[,\s]+", args.only) if loc_id]:
        cfg = cfg.only(only)
    today = clock.today()
    runs = collect.fetch_all(
        cfg, collect.read_stored(cfg, data_dir, today), today=today, fetch=fetch_json,
        workers=args.workers, spacing=args.spacing, deadline=deadline,
        refresh_lists=args.refresh_lists,
    )  # fmt: skip
    for loc_id, run in runs.items():
        collect.write_json(args.out / f"{loc_id}.json", run)

    def total(what: str) -> int:
        return sum(run[what] for run in runs.values())

    checks = [o for run in runs.values() for o in run["observations"]]
    priced = sum(1 for o in checks if o["p"] is not None)
    log.info(
        "wrote %d place(s) to %s: %d prices from %d requests, %d failed, %d skipped",
        len(runs), args.out, priced, total("requests"), total("failures"), total("skipped"),
    )  # fmt: skip
    # Many replies without a single price are no answer either.
    trouble = not runs or total("failures") or total("skipped") or len(checks) >= NO_ANSWER
    nothing = bool(trouble and not priced)
    problems = []
    bad = [
        loc.id
        for loc in cfg.locations
        if not (run := runs.get(loc.id))
        or (not run["observations"] and (run["failures"] or run["skipped"]))
    ]
    if nothing:
        problems.append("no prices at all")
    elif bad:
        problems.append(f"no prices for {', '.join(bad)}")
    if total("failures") > total("requests") * MANY_FAILURES:
        problems.append(f"{total('failures')} of {total('requests')} requests failed")
    if total("skipped") > len(checks):
        problems.append("more prices were skipped than asked for")
    for problem in problems:
        print(f"::warning::deal finder: {problem}; will catch up on the next runs")
    # What came in is worth filing whatever else went wrong, so the workflow reads this file at the
    # end and fails only then. A run with nothing to file fails here.
    note = args.out / "problems.txt"
    note.unlink(missing_ok=True)
    if problems:
        args.out.mkdir(parents=True, exist_ok=True)
        note.write_text("".join(f"{p}\n" for p in problems))
    return int(nothing and not any(run["listed"] for run in runs.values()))


def cmd_find_merge(args: argparse.Namespace) -> int:
    config, data_dir, out = _finder_paths(args)
    cfg = read_finder_config(config)
    known = {loc.id for loc in cfg.locations}
    total = 0
    for path in args.files:
        try:
            run = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            log.error("%s: %s", path, exc)
            continue
        if run["location"] not in known:  # taken out of finder.json while the run was going
            log.warning("%s: skipping %s, not a place we follow", run["location"], path)
            continue
        try:
            n = collect.merge_run(data_dir, run)
        except ValueError as exc:  # its prices are stored by now; the other places go on
            log.error("%s: could not file all of %s: %s", run["location"], path, exc)
            continue
        log.info("%s: filed %d check(s) from %s", run["location"], n, path)
        total += n
    today = clock.today()

    def load_all() -> dict[str, HotelLog]:
        places = (
            load_log(data_dir, loc.id, today=today, nights=cfg.nights, adults=cfg.adults)
            for loc in cfg.locations
        )
        return {key: hotel for place in places for key, hotel in place.items()}

    scored = waiting.update(data_dir, load_all, today)
    if scored:
        log.info("scored %d more window(s) of the waiting test", scored)
    collect.write_json(collect.shown_path(data_dir), site.write_site(cfg, data_dir, out, today))
    log.info("wrote the page data to %s", out)
    return 0 if total or not args.files else 1


def cmd_find_check(args: argparse.Namespace) -> int:
    config, data_dir, _ = _finder_paths(args)
    print(scorecard.text(scorecard.measure(read_finder_config(config), data_dir, clock.today())))
    return 0


def cmd_track(args: argparse.Namespace) -> int:
    config, _, _ = _finder_paths(args)
    cfg, today = read_finder_config(config), clock.today()
    event = json.loads(args.event.read_text())
    try:
        req = track.parse_track_request(event, cfg)
        added, scan_id = track.add_tracked_hotel(args.watchlist, req, cfg, today)
        _read_watchlist(args.watchlist)  # the result must still validate
    except (track.TrackError, WatchlistError) as exc:
        message = f"Could not add this hotel: {exc}"
        rc = 1
    else:
        if added:
            message = (
                f"Now tracking **{req['name']}** ({req['location'].name}) as `{scan_id}`: "
                f"every {cfg.nights}-night check-in from {cfg.first_day(today)} to "
                f"{cfg.last_day(today)}, "
                "priced daily from Booking.com, Agoda and Trip.com."
            )
        else:
            message = f"**{req['name']}** is already tracked as `{scan_id}`."
        rc = 0
    print(message)
    if args.message_out:
        args.message_out.write_text(message + "\n")
    if args.result_out:
        args.result_out.write_text(json.dumps({"ok": rc == 0, "added": rc == 0 and added}))
    return rc


def cmd_show(args: argparse.Namespace) -> int:
    wl = _read_watchlist(args.watchlist)
    data = build_site_data(wl, load_history(args.history), load_scans(args.scans))
    for t in data["targets"]:
        s = t["stats"]
        if s.get("current") is None:
            state = "unavailable" if t["readings"] else "no readings yet"
            print(f"{t['name']}: {state}")
            continue
        print(
            f"{t['name']}\n  current {s['current']:,.0f} INR  lowest {s['lowest']:,.0f}"
            f"  highest {s['highest']:,.0f}  readings {s['readings']}  plan: {s['current_plan']}"
        )
    for sc in data["scans"]:
        last = sc["history"][-1] if sc["history"] else None
        if not last or last["min"] is None:
            print(f"{sc['name']} (scan): no results yet")
            continue
        print(
            f"{sc['name']} (scan, {_nights(sc['nights'])})\n  cheapest check-in "
            f"{last['min_date']} at {last['min']:,.0f} INR  "
            f"median {last['median']:,.0f}  "
            f"{last['available']} dates available  runs {len(sc['history'])}"
        )
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="hotelwatch", description=__doc__)
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("-v", "--verbose", action="store_true")
    p.add_argument("--watchlist", type=Path, default=DEFAULTS["watchlist"])
    p.add_argument("--history", type=Path, default=DEFAULTS["history"])
    p.add_argument("--scans", type=Path, default=DEFAULTS["scans"])
    p.add_argument("--site", type=Path, default=DEFAULTS["site"])
    p.add_argument("--finder-config", type=Path, help="default: finder.json beside the watchlist")
    p.add_argument("--finder-dir", type=Path, help="default: finder/ beside the history file")
    p.add_argument(
        "--finder-site", type=Path, help="page data folder; default: beside the site file"
    )
    sub = p.add_subparsers(dest="command", required=True)

    run = sub.add_parser(
        "run", help="fetch spot prices, append history, rebuild site data, evaluate alerts"
    )
    run.add_argument("--alerts", type=Path, default=DEFAULTS["alerts"])
    run.add_argument("--dry-run", action="store_true", help="fetch and print, write nothing")
    run.set_defaults(func=cmd_run)

    scan = sub.add_parser("scan", help="price every check-in date in each scan window")
    scan.add_argument("--only", nargs="*", help="scan ids to run (default: all)")
    scan.add_argument("--dry-run", action="store_true", help="fetch and print, write nothing")
    scan.set_defaults(func=cmd_scan)

    sub.add_parser(
        "build", help="rebuild site data from the stored history and scans"
    ).set_defaults(func=cmd_build)
    sub.add_parser("validate", help="check watchlist.json").set_defaults(func=cmd_validate)

    find = sub.add_parser("find", help="deal finder: discover and price hotels in set places")
    find_sub = find.add_subparsers(dest="find_command", required=True)
    fetch = find_sub.add_parser("fetch", help="price hotels in all places with today's requests")
    fetch.add_argument(
        "--only", default="", metavar="IDS",
        help="place ids, separated by commas; they get their share of the day's requests",
    )  # fmt: skip
    fetch.add_argument(
        "--out", type=Path, default=Path("obs"), help="folder for one file a place (default: obs)"
    )
    fetch.add_argument(
        "--max-minutes", type=float, default=45, help="stop then and keep what there is"
    )
    fetch.add_argument(
        "--refresh-lists", action="store_true", help="read all hotel lists again, however new"
    )
    fetch.add_argument("--workers", type=int, default=collect.WORKERS)
    fetch.add_argument(
        "--spacing", type=float, default=collect.SPACING, help="seconds between requests"
    )
    fetch.set_defaults(func=cmd_find_fetch)
    merge = find_sub.add_parser("merge", help="file the prices from fetch and rebuild the page")
    merge.add_argument("files", nargs="*", type=Path)
    merge.set_defaults(func=cmd_find_merge)
    check = find_sub.add_parser("check", help="is the scan good enough yet: coverage and accuracy")
    check.set_defaults(func=cmd_find_check)

    track = sub.add_parser("track", help="add a hotel from a 'Track:' GitHub issue event")
    track.add_argument("--event", type=Path, required=True, help="path to the event JSON")
    track.add_argument("--message-out", type=Path, help="write the reply comment here")
    track.add_argument("--result-out", type=Path, help="write {ok, added} JSON here")
    track.set_defaults(func=cmd_track)
    sub.add_parser("show", help="print current stats").set_defaults(func=cmd_show)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )
    try:
        return args.func(args)
    except WatchlistError as exc:
        log.error("watchlist: %s", exc)
        return 2
    except FinderError as exc:
        log.error("finder: %s", exc)
        return 2


if __name__ == "__main__":
    sys.exit(main())
