"""Is waiting for a better price worth it? A rule is tried on the archive, and scored in public.

Only scheduled checks count. Stays checked for looking cheap mostly go back to normal, which would
make every rise look like a price not worth waiting on.

The archive is cut into three-week windows, counted from its first day. At the start of each the
rule picks the stays it would wait on, and their prices three weeks later say whether that saved
money. A window is scored once, a few days after it ends, and the score is kept in
``data/finder/waiting.json``: later runs only load recent months, and a result must not change
because old data dropped out.

The page gives no book-or-wait advice until ten windows exist and the rule has clearly earned it.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import date, timedelta
from pathlib import Path
from statistics import median
from typing import Any

from hotelwatch.collect import read_json, write_json
from hotelwatch.observations import first_day
from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import like_for_like, quantile
from hotelwatch.trends import by_hotel

WINDOW_DAYS = 21
SWEPT_WITHIN = 14  # days; a scheduled stay has a price this recent when a window starts
SETTLE_DAYS = 3  # wait this long after a window ends, in case a day's prices are filed late
WINDOWS_NEEDED = 10
HOTELS_NEEDED = 100
WAIT_ABOVE_MEDIAN = 1.10
SOLD_OUT_LOSS = 0.25  # a stay that vanished means paying for another hotel


def waiting_path(finder_dir: Path) -> Path:
    return finder_dir / "waiting.json"


def wait_signal(earlier: list[Check]) -> bool:
    """The rule under test: the price is 10%+ above this stay's own past median."""
    if len(earlier) < 4 or not earlier[-1].quote or not earlier[-1].quote.confirmed:
        return False
    ratios = [r for c in earlier[:-1] if (r := like_for_like(earlier[-1].sites, c.sites))]
    return len(ratios) >= 3 and median(ratios) >= WAIT_ABOVE_MEDIAN


def score_window(logs: Mapping[str, HotelLog], start: date) -> dict[str, Any]:
    """What waiting from ``start`` would have saved, as a share of the price then."""
    end = start + timedelta(days=WINDOW_DAYS)
    savings = []
    for key, log in logs.items():
        for day, checks in log.stays.items():
            if date.fromisoformat(day) < end:
                continue
            swept = [c for c in checks if c.why == "sweep"]
            earlier = [c for c in swept if c.day <= start]
            later = [c for c in swept if start < c.day <= end]
            if not earlier or (start - earlier[-1].day).days > SWEPT_WITHIN or not later:
                continue
            if not wait_signal(earlier):
                continue
            change = like_for_like(later[-1].sites, earlier[-1].sites)
            # Nothing to compare isn't the same as sold out.
            if change is None and (later[-1].sites or later[-1].dummies):
                continue
            savings.append((key, 1 - change if change else -SOLD_OUT_LOSS))
    hotels = by_hotel(savings)
    return {
        "start": start.isoformat(),
        "stays": len(savings),
        "hotels": sorted({k for k, _ in savings}),
        "saved": round(sum(hotels) / len(hotels), 4) if hotels else None,
    }


def update(finder_dir: Path, load: Callable[[], Mapping[str, HotelLog]], today: date) -> int:
    """Score the windows that have ended since the last run. ``load`` is only called if any have.
    Returns how many were added."""
    state = read_json(waiting_path(finder_dir), None) or {}
    since = date.fromisoformat(state["since"]) if state.get("since") else first_day(finder_dir)
    if since is None:
        return 0
    windows = list(state.get("windows", []))
    ended = (today - since - timedelta(days=SETTLE_DAYS)).days // WINDOW_DAYS
    due = range(len(windows), ended)
    if due:
        logs = load()
        windows += [score_window(logs, since + timedelta(days=WINDOW_DAYS * w)) for w in due]
    if due or not state:
        write_json(
            waiting_path(finder_dir), {"since": since.isoformat(), "windows": windows}, pretty=True
        )
    return len(due)


def summary(finder_dir: Path) -> dict[str, Any]:
    state = read_json(waiting_path(finder_dir), None) or {}
    windows = state.get("windows", [])
    saved = [w["saved"] for w in windows if w["saved"] is not None]
    hotels = {k for w in windows for k in w["hotels"]}
    won = sum(s > 0 for s in saved)
    ready = (
        len(windows) >= WINDOWS_NEEDED
        and len(hotels) >= HOTELS_NEEDED
        and len(saved) >= 0.8 * WINDOWS_NEEDED
        and won >= 0.8 * len(saved)
        and quantile(saved, 0.25) > 0
    )
    since = state.get("since")
    ready_on = since and date.fromisoformat(since) + timedelta(
        WINDOW_DAYS * WINDOWS_NEEDED + SETTLE_DAYS
    )
    return {
        "since": since,
        "windows": len(windows),
        "needed": WINDOWS_NEEDED,
        "ready_on": ready_on.isoformat() if ready_on else None,
        "ready": bool(ready),
        "stays": sum(w["stays"] for w in windows),
        "hotels": len(hotels),
        "windows_with_signal": len(saved),
        "windows_won": won,
        "saved_pct": round(sum(saved) / len(saved) * 100, 1) if saved else None,
    }
