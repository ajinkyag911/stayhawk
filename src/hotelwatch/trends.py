"""How a place's prices behave: by date, from week to week, and as a stay gets closer.

Everything about *change* compares the same stay (hotel, check-in, nights) at two times, on the
travel sites listed both times, and uses scheduled checks only (``sweep``). Rechecks and explored
dates are picked because they look cheap, so on average they can only go up.

Since 31 Dec 2026 only the comparison group has scheduled checks: twelve hotels a place, one
check-in a month, each priced every fortnight. Before that every hotel had them, weekly for stays in
the next eight weeks. Both kinds are in the archive for a while, so changes are always over a set
number of days or worked out per week, whatever the time between two checks.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise
from statistics import median
from typing import Any

from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import PriceModel, few_sites, like_for_like

MOVED = 0.05  # changes smaller than this are noise
MIN_HOTELS = 5
MIN_STAYS = 30  # for a point on the index: on a Monday the new week has only a handful
SWEEP_DAYS = 14  # between two scheduled checks of a stay (sampling.py)
# A stay that was sold out or skipped once has its next price after four weeks.
INDEX_GAPS = range(5, 2 * SWEEP_DAYS + 3)
# Days ahead from and to, and the days until the check it is compared with.
LEAD_BANDS = ((15, 28, SWEEP_DAYS), (29, 56, SWEEP_DAYS), (57, 120, SWEEP_DAYS))
MIN_DROP = 0.10
DROP_OVER_DAYS = 5


def by_hotel(changes: Iterable[tuple[str, float]]) -> list[float]:
    """One typical change per hotel, so a hotel with many dates counts once."""
    grouped: dict[str, list[float]] = {}
    for key, change in changes:
        grouped.setdefault(key, []).append(change)
    return [median(v) for v in grouped.values()]


# -- by date --------------------------------------------------------------------------------------


def typical_nightly(model: PriceModel, nights: int) -> float | None:
    levels = list(model.season.level.values())
    return median(levels) / nights if levels else None


def by_day(model: PriceModel, today: date, days: int) -> dict[str, float]:
    """The price level of every date ahead that has one; 1 is a typical date."""
    out = {}
    for n in range(1, days + 1):
        d = (today + timedelta(days=n)).isoformat()
        level = model.season.index_near(d)
        if level:
            out[d] = round(level, 3)
    return out


def by_month(levels: Mapping[str, float]) -> dict[str, float]:
    months: dict[str, list[float]] = {}
    for d, level in levels.items():
        months.setdefault(d[:7], []).append(level)
    return {m: round(median(v), 3) for m, v in months.items() if len(v) >= 7}


def event_effects(
    events: Iterable[Mapping[str, Any]], country: str, place: str, levels: Mapping[str, float]
) -> list[dict[str, Any]]:
    """Holidays and events ahead with the price level of the nights around them."""
    out = []
    for e in events:
        if country not in e.get("countries", []) and place not in e.get("places", []):
            continue
        start, end = date.fromisoformat(e["start"]), date.fromisoformat(e["end"])
        # Stays are four nights, so check-ins from two days before touch the event.
        inside = [
            levels[d]
            for n in range((end - start).days + 3)
            if (d := (start + timedelta(days=n - 2)).isoformat()) in levels
        ]
        if inside:
            out.append(
                {
                    "name": e["name"],
                    "start": e["start"],
                    "end": e["end"],
                    "level": round(median(inside), 2),
                }
            )
    return sorted(out, key=lambda e: e["start"])


# -- from week to week ----------------------------------------------------------------------------


def recent_change(logs: Mapping[str, HotelLog], today: date, days: int) -> dict[str, Any] | None:
    """How much the same stays cost now against about ``days`` before. "Now" is a stay's last
    scheduled check, up to a fortnight ago: over that time each stay has its turn once."""
    changes = []
    for key, log in logs.items():
        for checks in log.stays.values():
            swept = [c for c in checks if c.why == "sweep"]
            if not swept or swept[-1].age(today) > SWEEP_DAYS:
                continue
            now = swept[-1]
            before = [c for c in swept if abs((now.day - c.day).days - days) <= 3]
            change = like_for_like(now.sites, before[-1].sites) if before else None
            if change:
                changes.append((key, change))
    hotels = by_hotel(changes)
    if len(hotels) < MIN_HOTELS:
        return None
    stays = len(changes)
    return {
        "days": days,
        "pct": round((median(hotels) - 1) * 100, 1),
        "up": round(sum(c > 1 + MOVED for _, c in changes) / stays * 100),
        "down": round(sum(c < 1 - MOVED for _, c in changes) / stays * 100),
        "stays": stays,
        "hotels": len(hotels),
    }


def weekly_index(logs: Mapping[str, HotelLog]) -> list[dict[str, Any]]:
    """What the same stays cost from week to week, chained from 100 in the first week. A change
    between two checks is spread evenly over the weeks between them, or a fortnight's change would
    count as one week's and half of it be lost."""
    changes: dict[date, list[tuple[str, float]]] = {}
    first: date | None = None
    for key, log in logs.items():
        for checks in log.stays.values():
            swept = [c for c in checks if c.why == "sweep" and c.sites]
            if swept:
                first = min(first or swept[0].day, swept[0].day)
            for a, b in pairwise(swept):
                gap = (b.day - a.day).days
                change = like_for_like(b.sites, a.sites) if gap in INDEX_GAPS else None
                if not change:
                    continue
                weeks = round(gap / 7)
                for n in range(weeks):
                    week = _monday(b.day - timedelta(weeks=n))
                    changes.setdefault(week, []).append((key, change ** (1 / weeks)))
    if first is None:
        return []
    out = [{"week": _monday(first).isoformat(), "index": 100.0}]
    level = 100.0
    for monday in sorted(changes):
        hotels = by_hotel(changes[monday])
        if len(hotels) < MIN_HOTELS or len(changes[monday]) < MIN_STAYS:
            continue
        # Medians, though a mean follows small changes better: real prices jump about so much that
        # an index of twelve hotels was a third steadier with them (Goa, Phuket, Langkawi).
        level *= median(hotels)
        if monday.isoformat() == out[-1]["week"]:
            out[-1]["index"] = round(level, 1)
        else:
            out.append({"week": monday.isoformat(), "index": round(level, 1)})
    return out if len(out) > 1 else []


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


# -- as a stay gets closer ------------------------------------------------------------------------


Moves = dict[tuple[int, int, int], list[tuple[str, float]]]  # band → (hotel, price ratio)


def lead_moves(logs: Mapping[str, HotelLog]) -> Moves:
    """What happened next to the price of each scheduled stay, by how far ahead it was."""
    moves: Moves = {b: [] for b in LEAD_BANDS}
    for key, log in logs.items():
        for day, checks in log.stays.items():
            check_in = date.fromisoformat(day)
            swept = [c for c in checks if c.why == "sweep"]
            for i, a in enumerate(swept):
                lead = (check_in - a.day).days
                band = next((x for x in LEAD_BANDS if x[0] <= lead <= x[1]), None)
                if not band:
                    continue
                due = [c for c in swept[i + 1 :] if abs((c.day - a.day).days - band[2]) <= 2]
                change = like_for_like(due[0].sites, a.sites) if due else None
                if change:
                    moves[band].append((key, change))
    return moves


def by_lead(places: Iterable[Moves]) -> list[dict[str, Any]]:
    """How often prices fell and rose next, over all places."""
    together: Moves = {b: [] for b in LEAD_BANDS}
    for moves in places:
        for band, changes in moves.items():
            together[band] += changes
    out = []
    for band, changes in together.items():
        hotels = len({key for key, _ in changes})
        if hotels < 30:
            continue
        n = len(changes)
        out.append(
            {
                "from": band[0],
                "to": band[1],
                "days": band[2],
                "down": round(sum(c <= 1 - MOVED for _, c in changes) / n * 100),
                "up": round(sum(c >= 1 + MOVED for _, c in changes) / n * 100),
                "pairs": n,
                "hotels": hotels,
            }
        )
    return out


# -- drops ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Drop:
    key: str
    check_in: str
    price: float
    site: str
    before: float
    pct: float
    seen: str
    seen_before: str


def _drop(log: HotelLog, day: str, now: Check) -> tuple[float, Check] | None:
    """How far a stay fell, as a price ratio, and the check it fell from. Measured against the price
    most of a week ago, so a fall doesn't vanish the day after when the new price is checked again,
    and against the stay's typical price until then, taking the smaller fall: a price coming back
    from a brief spike is not a bargain."""
    earlier = [c for c in log.stays[day][:-1] if c.sites]
    recent = [c for c in earlier if (now.day - c.day).days <= 21]
    if not recent:
        return None
    base = ([c for c in recent if (now.day - c.day).days >= DROP_OVER_DAYS] or recent[:1])[-1]
    last = like_for_like(now.sites, base.sites)
    if last is None:
        return None
    before = earlier[: earlier.index(base) + 1]
    return max(last, median(r for c in before if (r := like_for_like(now.sites, c.sites)))), base


def find_drops(
    logs: Mapping[str, HotelLog], model: PriceModel, today: date, horizon_days: int
) -> list[Drop]:
    """The biggest real fall per hotel: the same stay on the same sites, down 10% or more, backed by
    two sites, not just a cheap few of many, and now below what the hotel usually charges for those
    dates."""
    out = []
    for key, log in logs.items():
        best: Drop | None = None
        for day, now in log.fresh(today, horizon_days).items():
            quote, usual = now.quote, model.usual(key, day)
            if now.age(today) > 7 or not quote or not quote.confirmed or not usual:
                continue
            if few_sites(now.sites, quote):
                continue
            fell = _drop(log, day, now)
            if not fell or fell[0] > 1 - MIN_DROP or quote.total > usual.expected:
                continue
            change, before = fell
            drop = Drop(
                key, day, quote.total, quote.site, round(quote.total / change),
                round((1 - change) * 100, 1), now.seen, before.seen,
            )  # fmt: skip
            if best is None or drop.pct > best.pct:
                best = drop
        if best:
            out.append(best)
    return sorted(out, key=lambda d: -d.pct)


# -- stay length ----------------------------------------------------------------------------------


def length_factors(
    logs: Mapping[str, HotelLog], model: PriceModel, levels: Mapping[str, float], standard: int
) -> dict[int, float]:
    """What other stay lengths really cost against what the planner would expect, once ten hotels
    show it: 0.9 means 10% less. The planner expects the standard stay's price, plus the hotel's
    usual price for each further night. Counting those nights at the standard stay's own rate would
    make long stays look dear, because they are checked from the cheapest date and so run into
    dearer ones."""
    ratios: dict[int, list[tuple[str, float]]] = {}
    for key, log in logs.items():
        nightly = model.season.level.get(key, 0) / standard
        for (day, nights), checks in log.lengths.items():
            start = date.fromisoformat(day)
            later = [
                levels.get((start + timedelta(days=n)).isoformat()) for n in range(standard, nights)
            ]
            if not nightly or None in later:
                continue
            for c in checks:
                same = [x for x in log.stays.get(day, []) if x.day == c.day and x.quote]
                change = like_for_like(c.sites, same[-1].sites) if same else None
                if change:
                    paid = same[-1].quote.total
                    expected = paid * min(nights, standard) / standard + nightly * sum(later)
                    ratios.setdefault(nights, []).append((key, change * paid / expected))
    found = {nights: by_hotel(changes) for nights, changes in ratios.items()}
    return {nights: median(hotels) for nights, hotels in found.items() if len(hotels) >= 10}
