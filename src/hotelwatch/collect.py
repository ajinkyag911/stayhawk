"""The deal finder's daily run: price all places, then file the results.

``fetch_all`` talks to the price source and returns one self-contained dict per place. One run
covers all places, so that every request of the day goes where it is worth most (``sampling.py``).
``merge_run`` files such a dict into the repo's data folder::

    data/finder/observations/   every price ever seen (observations.py)
    data/finder/catalog-*.json  the hotels followed in each place (catalog.py)
    data/finder/hints-*.json    cheap/average/high night labels, a guide for what to price next
    data/finder/shown.json      the stays now on the page, written with it (site.py)
    data/finder/waiting.json    the running score of the book-or-wait rule (waiting.py)
"""

from __future__ import annotations

import json
import logging
import random
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from functools import partial
from pathlib import Path
from statistics import median
from typing import Any

from hotelwatch import sampling, xotelo
from hotelwatch.catalog import MAX_PAGES, build_catalog, fill_panel, is_fresh
from hotelwatch.config import FinderConfig, Location
from hotelwatch.http import FetchJson, fetch_json
from hotelwatch.observations import to_row, write_run
from hotelwatch.pricelog import HotelLog, load_log
from hotelwatch.sampling import Job, Place, Turn

log = logging.getLogger(__name__)

WORKERS = 6
SPACING = 0.17  # seconds between requests, over all workers
GIVE_UP_AFTER = 25  # failures in a row, each already retried; the source is down
LISTS_PER_DAY = 3  # once every place has a list, so that they come up for renewal a few at a time
CLOSED_DAYS = 30
CLOSED_CHECKS = 4  # without any price, before a hotel leaves the comparison group


def now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def read_guide(path: Path, default: Any = None) -> Any:
    """``read_json`` for a file we can do without for a day: when broken, it counts as missing."""
    try:
        return read_json(path, default)
    except ValueError as exc:
        log.error("%s is unreadable: %s", path, exc)
        return default


def write_json(path: Path, data: Any, *, pretty: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    style: dict[str, Any] = {"indent": 1} if pretty else {"separators": (",", ":")}
    text = json.dumps(data, ensure_ascii=False, **style) + "\n"
    # In one step, so a run that is stopped here leaves the old file, not half of the new one.
    part = path.with_name(path.name + ".part")
    part.write_text(text, encoding="utf-8")
    part.replace(path)


def catalog_path(finder_dir: Path, loc_id: str) -> Path:
    return finder_dir / f"catalog-{loc_id}.json"


def hints_path(finder_dir: Path, loc_id: str) -> Path:
    return finder_dir / f"hints-{loc_id}.json"


def shown_path(finder_dir: Path) -> Path:
    return finder_dir / "shown.json"


@dataclass
class Stored:
    """What the data folder has for one place."""

    catalog: dict[str, Any] | None = None
    logs: dict[str, HotelLog] = field(default_factory=dict)
    hints: dict[str, Any] = field(default_factory=dict)
    shown: list[tuple[str, str]] = field(default_factory=list)  # (hotel, check-in)


def read_stored(cfg: FinderConfig, finder_dir: Path, today: date) -> dict[str, Stored]:
    """By place. One whose hotel list is unreadable is left out, or a run would start it afresh and
    lose its comparison group."""
    shown = (read_guide(shown_path(finder_dir)) or {}).get("stays") or {}
    out = {}
    for loc in cfg.locations:
        try:
            catalog = read_json(catalog_path(finder_dir, loc.id))
        except ValueError as exc:
            log.error("%s: its hotel list is unreadable, skipping it: %s", loc.id, exc)
            continue
        out[loc.id] = Stored(
            catalog,
            load_log(finder_dir, loc.id, today=today, nights=cfg.nights, adults=cfg.adults),
            read_guide(hints_path(finder_dir, loc.id), {}),
            [(key, day) for key, day in shown.get(loc.id, [])],
        )
    return out


class Source:
    """The price source during one run. It sets one pace for all places, counts what is asked and
    says when to stop asking."""

    def __init__(
        self, fetch: FetchJson, workers: int, spacing: float, sleep: Any, deadline: float | None
    ) -> None:
        self.pacer = xotelo.Pacer(spacing, sleep)
        self.asked: Counter[str] = Counter()  # by place; a request that is retried counts once
        self.failed: Counter[str] = Counter()
        self.skipped: Counter[str] = Counter()
        self.gave_up = False
        self._fetch = fetch
        self._workers = max(1, workers)
        self._deadline = deadline
        self._lock = threading.Lock()

    def for_place(self, loc_id: str) -> FetchJson:
        def counted(url: str, **kw: Any) -> Any:
            with self._lock:
                self.asked[loc_id] += 1
            return self._fetch(url, **kw)

        return counted

    def _out_of_time(self) -> bool:
        return self._deadline is not None and time.monotonic() > self._deadline

    def each(self, what: str, tasks: Iterable[tuple[str, str, Callable[[], None]]]) -> None:
        """Run all tasks, given as (place, name, call), several at a time. The rest is skipped when
        time is up or the source keeps failing. Failures in a row are counted for each kind of
        request on its own: when only the hotel lists are down, the prices still come in."""
        in_a_row = skipped = 0

        def run(task: tuple[str, str, Callable[[], None]]) -> None:
            nonlocal in_a_row, skipped
            place, name, call = task
            if in_a_row >= GIVE_UP_AFTER or self._out_of_time():
                with self._lock:
                    skipped += 1
                    self.skipped[place] += 1
                return
            try:
                call()
            except Exception as exc:  # whatever one odd reply does, the others still count
                log.warning("%s, %s of %s: %s: %s", place, what, name, type(exc).__name__, exc)
                with self._lock:
                    in_a_row += 1
                    self.failed[place] += 1
            else:
                with self._lock:
                    in_a_row = 0

        with ThreadPoolExecutor(max_workers=self._workers) as pool:
            list(pool.map(run, tasks))
        if skipped:
            self.gave_up = self.gave_up or in_a_row >= GIVE_UP_AFTER
            why = "the source kept failing" if in_a_row >= GIVE_UP_AFTER else "out of time"
            log.warning("%s: skipped the last %d, %s", what, skipped, why)


def lists_due(
    cfg: FinderConfig, stored: dict[str, Stored], now: datetime, refresh_all: bool = False
) -> list[Location]:
    """The places whose hotel list to read again, oldest first. All that have none or one in the
    old format, without review counts, and a few of those that are too old."""

    def fetched(loc: Location) -> str:
        return (stored[loc.id].catalog or {}).get("fetched_at", "")

    places = sorted(
        (loc for loc in cfg.locations if loc.id in stored), key=lambda loc: (fetched(loc), loc.id)
    )
    if refresh_all:
        return places
    age = cfg.list_max_age_days
    listed = [loc for loc in places if (stored[loc.id].catalog or {}).get("listed")]
    old = [loc for loc in listed if not is_fresh(stored[loc.id].catalog, age, now)]
    done = sum(fetched(loc)[:10] == now.date().isoformat() for loc in listed)
    due = [loc for loc in places if loc not in listed] + old[: max(LISTS_PER_DAY - done, 0)]
    # The prices are what the run is for, so lists get half of its requests at most.
    pages = 0
    out = []
    for loc in due:
        pages += MAX_PAGES * len(loc.location_keys)
        if not out or pages <= cfg.requests_per_day / 2:
            out.append(loc)
    return out


def _add_first_days(stored: Stored) -> None:
    """Say since when each hotel is followed, for those added before the list kept that."""
    for h in (stored.catalog or {}).get("hotels") or []:
        if "since" not in h and (hotel := stored.logs.get(h["key"])):
            seen = [c.seen for checks in hotel.stays.values() for c in checks]
            if seen:
                h["since"] = min(seen)[:10]


def update_panel(cfg: FinderConfig, catalog: dict[str, Any], place: Place) -> None:
    """Keep the comparison group complete, from what the archive says about the hotels."""
    season, today = place.season, place.today
    # A place with too few prices for a season still needs a group, or it would never get there.
    levels = season.level or {k: median(p.values()) for k, p in place.prices.items() if p}
    checks = {key: [c for s in h.stays.values() for c in s] for key, h in place.logs.items()}
    closed = set()
    for key, all_checks in checks.items():
        recent = [c for c in all_checks if c.age(today) <= CLOSED_DAYS]
        if len(recent) >= CLOSED_CHECKS and not any(c.quote for c in recent):
            closed.add(key)
    before = _panel(catalog)
    fill_panel(
        cfg,
        catalog,
        {key: total / cfg.nights for key, total in levels.items()},
        {key: len(c) for key, c in checks.items()},
        closed,
    )
    if _panel(catalog) != before:
        catalog["panel_at"] = now_iso()


def _panel(catalog: dict[str, Any]) -> set[str]:
    return {h["key"] for h in catalog.get("hotels") or [] if h.get("panel")}


def fetch_all(
    cfg: FinderConfig,
    stored: dict[str, Stored],
    *,
    today: date,
    fetch: FetchJson = fetch_json,
    workers: int = WORKERS,
    spacing: float = SPACING,
    sleep: Callable[[float], None] = time.sleep,
    deadline: float | None = None,
    refresh_lists: bool = False,
) -> dict[str, dict[str, Any]]:
    """Price all places with one day's requests, hotel lists included. Stops early, keeping what it
    has, at ``deadline`` (``time.monotonic``) or when the source fails ``GIVE_UP_AFTER`` times in a
    row. A place without a hotel list, now or before, is left out of the result."""
    source = Source(fetch, workers, spacing, sleep, deadline)
    now = datetime.fromisoformat(now_iso())

    def left() -> int:
        return max(cfg.requests_per_day - source.asked.total(), 0)

    catalogs = {i: s.catalog for i, s in stored.items() if (s.catalog or {}).get("hotels")}

    def refresh(loc: Location) -> None:
        _add_first_days(stored[loc.id])
        catalogs[loc.id] = build_catalog(
            cfg, loc, source.for_place(loc.id),
            previous=stored[loc.id].catalog, now=now, pacer=source.pacer,
        )  # fmt: skip
        listed.add(loc.id)

    listed: set[str] = set()
    due = lists_due(cfg, stored, now, refresh_lists)
    source.each("the hotel list", [(loc.id, loc.name, partial(refresh, loc)) for loc in due])

    places = []
    for loc in cfg.locations:
        if loc.id not in stored:
            continue
        if not (catalog := catalogs.get(loc.id)):
            log.error("%s: no hotel list, nothing to price", loc.id)
            continue
        s = stored[loc.id]
        place = Place(loc.id, catalog["hotels"], s.logs, today, dict(s.hints), s.shown)
        update_panel(cfg, catalog, place)
        places.append(place)

    new_hints: dict[str, dict[str, Any]] = {p.id: {} for p in places}
    observations: dict[str, list[dict[str, Any]]] = {p.id: [] for p in places}

    def read_hints(turn: Turn) -> None:
        place = turn.place
        levels = xotelo.hints(source.for_place(place.id), turn.key, today, source.pacer)
        new_hints[place.id][turn.key] = xotelo.pack_hints(levels, today)

    failed: set[str] = set()
    answered: set[str] = set()

    def price(job: Job) -> None:
        ask = source.for_place(job.place)
        try:
            found = xotelo.prices(ask, job.key, job.check_in, job.nights, cfg.adults, source.pacer)
        except Exception:
            failed.add(job.key)
            raise
        answered.add(job.key)
        obs = {
            "key": job.key,
            "d": job.check_in.isoformat(),
            "nights": job.nights,
            "p": min(found.totals.values(), default=None),
            "sites": found.totals,
            "seen": now_iso(),
            "why": job.why,
        }
        if found.taxes:
            obs["taxes"] = found.taxes
        observations[job.place].append(obs)

    pages = source.asked.total()
    fixed = sampling.fixed_jobs(cfg, places, today)[: left()]
    turns = sampling.scan_order(cfg, places, today)
    room = left() - len(fixed)
    # Hints first: they help to choose the dates.
    limit = min(round(cfg.requests_per_day * sampling.HINTS_SHARE), room // 2)
    wanted = sampling.hints_wanted(turns[:room], today, limit)
    source.each("price labels", [(t.place.id, t.key, partial(read_hints, t)) for t in wanted])
    for place in places:
        place.hints.update(new_hints[place.id])
    scans = sampling.scan_jobs(cfg, turns, today, fixed, left() - len(fixed))
    log.info(
        "%d places, %d hotels: %d list pages, %d price labels, %d prices to check %s",
        len(places), sum(len(p.hotels) for p in places), pages, len(wanted),
        len(fixed) + len(scans), dict(Counter(j.why for j in fixed + scans)),
    )  # fmt: skip
    # In no fixed order, so a few hotels the source can't answer for don't look like the source
    # being down. The scan goes last: it is the part that can wait a day.
    dice = random.Random(today.isoformat())
    jobs = dice.sample(fixed, len(fixed)) + dice.sample(scans, len(scans))
    source.each("the price", [(j.place, f"{j.key} {j.check_in}", partial(price, j)) for j in jobs])

    runs = {}
    for place in places:
        if not source.gave_up:  # or the fault wasn't the hotels'
            _note_errors(catalogs[place.id], failed - answered, answered, today)
        found = sorted(observations[place.id], key=lambda o: (o["key"], o["d"], o["nights"]))
        priced = sum(1 for o in found if o["p"] is not None)
        log.info(
            "%s: %d priced, %d unavailable, %d failed",
            place.id, priced, len(found) - priced, source.failed[place.id],
        )  # fmt: skip
        runs[place.id] = {
            "location": place.id,
            "run_at": now_iso(),
            "adults": cfg.adults,
            "requests": source.asked[place.id],
            "failures": source.failed[place.id],
            "skipped": source.skipped[place.id],
            "listed": place.id in listed,
            "catalog": catalogs[place.id],
            "hints": new_hints[place.id],
            "observations": found,
        }
    return runs


def _note_errors(
    catalog: dict[str, Any], failed: set[str], answered: set[str], today: date
) -> None:
    """Remember which hotels the source has no proper answer for. The archive has only answers, so
    they would look as if they had never been asked, and be first in line every day."""
    for h in catalog["hotels"]:
        if h["key"] in failed:
            n = h.get("errors", {}).get("n", 0) + 1
            h["errors"] = {"n": n, "on": today.isoformat()}
        elif h["key"] in answered:
            h.pop("errors", None)


def _version(catalog: dict[str, Any]) -> tuple[str, str]:
    """When the list was read and when its comparison group last changed."""
    return catalog.get("fetched_at", ""), catalog.get("panel_at", "")


def merge_run(finder_dir: Path, run: dict[str, Any]) -> int:
    loc_id = run["location"]
    rows = [to_row(o, loc_id, run["adults"]) for o in run["observations"]]
    write_run(finder_dir, loc_id, run["run_at"], rows)
    # A rerun of an older job must not put its hotel list or hints back over newer ones.
    catalog = run["catalog"]
    stored = read_json(catalog_path(finder_dir, loc_id)) or {}
    if _version(stored) > _version(catalog):
        catalog = stored
    else:
        if group := _panel(stored) if not _panel(catalog) else None:
            # A run that knew nothing of the comparison group, as it was started without our data.
            for h in catalog["hotels"]:
                if h["key"] in group:
                    h["panel"] = True
        write_json(catalog_path(finder_dir, loc_id), catalog, pretty=True)
    followed = {h["key"] for h in catalog["hotels"]}
    path = hints_path(finder_dir, loc_id)
    hints = read_guide(path, {})
    for key, new in (run.get("hints") or {}).items():
        if new["seen"] >= hints.get(key, new)["seen"]:
            hints[key] = new
    write_json(path, {k: v for k, v in sorted(hints.items()) if k in followed}, pretty=True)
    return len(rows)
