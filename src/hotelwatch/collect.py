"""The deal finder's daily run: price one place, then file the results.

``fetch_location`` talks to the price source and returns one self-contained dict per place, so
places can run as parallel jobs. ``merge_run`` files such a dict into the repo's data folder::

    data/finder/observations/   every price ever seen (observations.py)
    data/finder/catalog-*.json  the hotels followed in each place (catalog.py)
    data/finder/hints-*.json    cheap/average/high night labels, a guide for what to price next
    data/finder/waiting.json    the running score of the book-or-wait rule (waiting.py)
"""

from __future__ import annotations

import json
import logging
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from hotelwatch import xotelo
from hotelwatch.config import FinderConfig, Location
from hotelwatch.http import FetchJson, HttpError, fetch_json
from hotelwatch.observations import to_row, write_run
from hotelwatch.pricelog import HotelLog, season_of
from hotelwatch.sampling import Job, plan_hotel, wants_hints

log = logging.getLogger(__name__)

GIVE_UP_AFTER = 25  # failures in a row, each already retried; the source is down


def now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path: Path, data: Any, *, pretty: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    style: dict[str, Any] = {"indent": 1} if pretty else {"separators": (",", ":")}
    path.write_text(json.dumps(data, ensure_ascii=False, **style) + "\n", encoding="utf-8")


def catalog_path(finder_dir: Path, loc_id: str) -> Path:
    return finder_dir / f"catalog-{loc_id}.json"


def hints_path(finder_dir: Path, loc_id: str) -> Path:
    return finder_dir / f"hints-{loc_id}.json"


def plan(
    cfg: FinderConfig,
    catalog: dict[str, Any],
    logs: dict[str, HotelLog],
    hints: dict[str, Any],
    today: date,
) -> list[Job]:
    season = season_of(logs, today, cfg.horizon_days)
    jobs: list[Job] = []
    for h in catalog["hotels"]:
        key = h["key"]
        known = xotelo.unpack_hints(hints.get(key))
        jobs += plan_hotel(cfg, key, logs.get(key) or HotelLog(), today, season, known)
    return jobs


def fetch_location(
    cfg: FinderConfig,
    loc: Location,
    catalog: dict[str, Any],
    *,
    today: date,
    logs: dict[str, HotelLog] | None = None,
    hints: dict[str, Any] | None = None,
    fetch: FetchJson = fetch_json,
    workers: int = 2,
    spacing: float = 0.5,
    sleep=time.sleep,
    deadline: float | None = None,
) -> dict[str, Any]:
    """Price a place. Stops early, keeping what it has, at ``deadline`` (``time.monotonic``) or when
    the source fails ``GIVE_UP_AFTER`` times in a row."""
    logs, hints = logs or {}, dict(hints or {})
    pacer = xotelo.Pacer(spacing, sleep)
    lock = threading.Lock()
    failures = in_a_row = skipped = 0

    def failed(what: str, exc: Exception) -> None:
        nonlocal failures, in_a_row
        with lock:
            failures += 1
            in_a_row += 1
        log.warning("%s %s: %s", loc.id, what, exc)

    def out_of_time() -> bool:
        return deadline is not None and time.monotonic() > deadline

    def refresh_hints(key: str) -> None:
        if out_of_time():
            return
        try:
            levels = xotelo.hints(fetch, key, today, pacer)
        except (HttpError, OSError, ValueError, TypeError) as exc:
            log.info("%s hints %s: %s", loc.id, key, exc)  # nice to have; not a failure
            return
        with lock:
            new_hints[key] = xotelo.pack_hints(levels, today)

    new_hints: dict[str, Any] = {}
    keys = [h["key"] for h in catalog["hotels"]]
    observations: list[dict[str, Any]] = []

    def price(job: Job) -> None:
        nonlocal in_a_row, skipped
        if in_a_row >= GIVE_UP_AFTER or out_of_time():
            with lock:
                skipped += 1
            return
        try:
            found = xotelo.prices(fetch, job.key, job.check_in, job.nights, cfg.adults, pacer)
        except (HttpError, OSError, ValueError, TypeError, AttributeError) as exc:
            failed(f"{job.key} {job.check_in}", exc)
            return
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
        with lock:
            observations.append(obs)
            in_a_row = 0

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        # Hints first: today's plan uses them.
        list(pool.map(refresh_hints, [k for k in keys if wants_hints(k, today, k in hints)]))
        hints.update(new_hints)
        jobs = plan(cfg, catalog, logs, hints, today)
        by_reason = {w: sum(j.why == w for j in jobs) for w in ("sweep", "recheck", "explore")}
        log.info("%s: %d hotels, %d prices to check %s", loc.id, len(keys), len(jobs), by_reason)
        # In no fixed order, so a few hotels the source can't answer for don't look like the source
        # being down, and a run cut short doesn't always miss the same ones.
        random.Random(f"{loc.id} {today}").shuffle(jobs)
        list(pool.map(price, jobs))

    if skipped:
        why = "the source kept failing" if in_a_row >= GIVE_UP_AFTER else "out of time"
        log.warning("%s: left %d prices for the next run, %s", loc.id, skipped, why)
    observations.sort(key=lambda o: (o["key"], o["d"], o["nights"]))
    priced = sum(1 for o in observations if o["p"] is not None)
    log.info(
        "%s: %d priced, %d unavailable, %d failed",
        loc.id, priced, len(observations) - priced, failures,
    )  # fmt: skip
    return {
        "location": loc.id,
        "run_at": now_iso(),
        "adults": cfg.adults,
        "requests": len(jobs) - skipped,
        "failures": failures,
        "skipped": skipped,
        "catalog": catalog,
        "hints": new_hints,
        "observations": observations,
    }


def merge_run(finder_dir: Path, run: dict[str, Any]) -> int:
    loc_id = run["location"]
    rows = [to_row(o, loc_id, run["adults"]) for o in run["observations"]]
    write_run(finder_dir, loc_id, run["run_at"], rows)
    # A rerun of an older job must not put its hotel list or hints back over newer ones.
    catalog = run["catalog"]
    stored = read_json(catalog_path(finder_dir, loc_id)) or {}
    if stored.get("fetched_at", "") > catalog.get("fetched_at", ""):
        catalog = stored
    else:
        write_json(catalog_path(finder_dir, loc_id), catalog, pretty=True)
    followed = {h["key"] for h in catalog["hotels"]}
    path = hints_path(finder_dir, loc_id)
    hints = read_json(path, {})
    for key, new in (run.get("hints") or {}).items():
        if new["seen"] >= hints.get(key, new)["seen"]:
            hints[key] = new
    write_json(path, {k: v for k, v in sorted(hints.items()) if k in followed}, pretty=True)
    return len(rows)
