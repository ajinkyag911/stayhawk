"""What to price today. Requests are the scarce resource, so each one has a job.

* **Schedule.** Every hotel has its own fixed check-in dates, one in eight, offset by hotel so that
  together they cover every date. Each is priced 280 to 7 days ahead at fixed distances: weekly in
  the last eight weeks, fortnightly out to the horizon, monthly beyond. The same stays seen at the
  same distances are what trends and booking-window curves need.
* **Recheck.** The hotel's cheapest known date, daily: it is the price people act on.
* **Explore.** One date a day that looks cheap but hasn't been priced lately. "Looks cheap" is the
  place's season curve nudged by the price source's own cheap/average/high labels ("hints").
* **Lengths.** Weekly, the cheapest date again for shorter and longer stays.

On dense grids of 62 hotels from Dec 2026, the schedule alone missed a hotel's true lowest price by
more than 5% for 50% (Goa), 50% (Phuket) and 28% (Langkawi) of hotels. A fortnight of exploring
brought that to 18%, 8% and 4%, better than following either the curve or the hints alone.
"""

from __future__ import annotations

import zlib
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, timedelta

from hotelwatch.config import FinderConfig
from hotelwatch.pricelog import HotelLog
from hotelwatch.pricing import SeasonModel

STEP = 8  # days between a hotel's scheduled dates; coprime with 7, so weekdays rotate
FAR_STEP = 16  # beyond the horizon; a multiple of STEP, so far dates stay scheduled as they near
WEEKLY_WITHIN = 56
FAR_CATCH_UP = 2  # unseen far dates priced per hotel and run while a new hotel fills in
CATCH_UP = 3  # missed dates priced per hotel and run, so days off don't end in a flood of requests
EXPLORE_FROM = 3  # days ahead; nobody plans a holiday for tomorrow
EXPLORE_AGAIN = 14
HINT_WEIGHT = 0.3


@dataclass(frozen=True)
class Job:
    key: str
    check_in: date
    nights: int
    why: str


def _phase(key: str) -> int:
    return zlib.crc32(key.encode()) % FAR_STEP


def interval(lead: int, horizon_days: int) -> int:
    """Days between checks of a stay this many days ahead."""
    if lead > horizon_days:
        return 28
    return 7 if lead <= WEEKLY_WITHIN else 14


def scheduled_dates(key: str, today: date, cfg: FinderConfig) -> list[date]:
    phase = _phase(key)
    out = []
    for lead in range(1, cfg.far_days + 1):
        d = today + timedelta(days=lead)
        step = STEP if lead <= cfg.horizon_days else FAR_STEP
        if d.toordinal() % step == phase % step:
            out.append(d)
    return out


def _due(cfg: FinderConfig, key: str, log: HotelLog, today: date) -> list[date]:
    """Scheduled dates at one of their fixed distances today, plus some of those that were missed,
    nearest first. A new hotel gets all its dates inside the horizon at once."""
    due, missed, unseen_far = [], [], []
    for d in scheduled_dates(key, today, cfg):
        lead = (d - today).days
        every = interval(lead, cfg.horizon_days)
        last = log.latest(d.isoformat())
        if last and last.age(today) == 0:
            continue
        if lead % every == 0:
            due.append(d)
        elif last is None and lead > cfg.horizon_days:
            unseen_far.append(d)
        elif last is None or last.age(today) > every + 1:
            missed.append(d)
    catch_up = missed[:CATCH_UP] if log.stays else missed
    return due + catch_up + unseen_far[:FAR_CATCH_UP]


def cheapest_dates(cfg: FinderConfig, log: HotelLog, today: date, count: int) -> list[date]:
    """The check-ins with the lowest firm prices, confirmed ones first."""
    far = cfg.last_day(today).isoformat()
    priced = []
    for d, check in log.fresh(today, cfg.horizon_days).items():
        quote = check.quote
        if quote and d <= far:
            priced.append((not quote.confirmed, quote.total, d))
    return [date.fromisoformat(d) for _, _, d in sorted(priced)[:count]]


def _hint_level(hints: Mapping[str, int], day: date, nights: int) -> float:
    """0 (all cheap nights) to 1 (all expensive); 0.5 when unknown."""
    levels = [hints.get((day + timedelta(days=n)).isoformat()) for n in range(nights)]
    known = [v for v in levels if v is not None]
    return sum(known) / len(known) / 2 if known else 0.5


def promising_dates(
    cfg: FinderConfig,
    log: HotelLog,
    today: date,
    season: SeasonModel,
    hints: Mapping[str, int],
    count: int,
) -> list[date]:
    """Dates likely to be cheap that haven't been priced in a fortnight. Every other day looks at
    a single month in turn, so each month ahead gets its cheapest dates found, not only the
    cheapest month."""
    days = []
    for lead in range(EXPLORE_FROM, cfg.horizon_days + 1):
        d = today + timedelta(days=lead)
        last = log.latest(d.isoformat())
        if last is None or last.age(today) >= EXPLORE_AGAIN:
            days.append(d)
    if today.toordinal() % 2:
        months = sorted({(d.year, d.month) for d in days})
        if months:
            pick = months[today.toordinal() // 2 % len(months)]
            days = [d for d in days if (d.year, d.month) == pick]
    if not season.index and not hints:
        return []

    def likely_price(d: date) -> float:
        level = season.index_near(d.isoformat()) or 1.0
        return level * (1 + HINT_WEIGHT * _hint_level(hints, d, cfg.nights))

    return sorted(days, key=lambda d: (likely_price(d), d))[:count]


def plan_hotel(
    cfg: FinderConfig,
    key: str,
    log: HotelLog,
    today: date,
    season: SeasonModel,
    hints: Mapping[str, int],
) -> list[Job]:
    jobs: dict[tuple[date, int], Job] = {}

    def add(days: list[date], nights: int, why: str) -> None:
        for d in days:
            jobs.setdefault((d, nights), Job(key, d, nights, why))

    add(_due(cfg, key, log, today), cfg.nights, "sweep")
    add(cheapest_dates(cfg, log, today, cfg.recheck_dates), cfg.nights, "recheck")
    add(
        promising_dates(cfg, log, today, season, hints, cfg.explore_dates), cfg.nights, "explore"
    )  # fmt: skip
    if (today.toordinal() + _phase(key)) % 7 == 0:
        for nights in cfg.other_nights:
            add(cheapest_dates(cfg, log, today, 1), nights, "length")
    return list(jobs.values())


def wants_hints(key: str, today: date, have: bool) -> bool:
    """Hints are refreshed weekly, a seventh of the hotels a day."""
    return not have or (today.toordinal() + _phase(key)) % 7 == 0
