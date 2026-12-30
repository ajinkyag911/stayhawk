"""The archive, arranged for use: every check of every stay, by hotel and check-in date, with dummy
prices set aside (``placeholders.py``)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from functools import cached_property
from pathlib import Path
from typing import Any

from hotelwatch.observations import read_archive
from hotelwatch.placeholders import Placeholders
from hotelwatch.pricing import Quote, SeasonModel, firm_price, fit_season

ARCHIVE_DAYS = 200  # how far back to look; covers the window plus the history charts
# A check older than this says nothing reliable about today's price. Dates beyond the horizon are
# visited every four weeks, so they get longer.
FRESH_DAYS = 15
FAR_FRESH_DAYS = 35
# What a hotel usually charges changes slowly, so older prices still count towards that. Most hotels
# are checked every few days, on another date each time, and need this long to build up a picture.
LEVEL_DAYS = 60


@dataclass(frozen=True)
class Check:
    seen: str
    sites: Mapping[str, float]
    why: str = "sweep"
    dummies: Mapping[str, float] = field(default_factory=dict)  # prices set aside, by site

    @cached_property
    def quote(self) -> Quote | None:
        return firm_price(self.sites)

    @cached_property
    def day(self) -> date:
        return date.fromisoformat(self.seen[:10])

    def age(self, today: date) -> int:
        return (today - self.day).days


@dataclass
class HotelLog:
    """All checks of one hotel, oldest first within each check-in date."""

    stays: dict[str, list[Check]] = field(default_factory=dict)
    # Checks at other stay lengths: (check-in, nights) → checks
    lengths: dict[tuple[str, int], list[Check]] = field(default_factory=dict)

    def latest(self, day: str) -> Check | None:
        checks = self.stays.get(day)
        return checks[-1] if checks else None

    def fresh(self, today: date, horizon_days: int) -> dict[str, Check]:
        """The latest check of each check-in still ahead, leaving out those too old to trust."""
        far = (today + timedelta(days=horizon_days)).isoformat()
        out = {}
        for day in sorted(self.stays):
            if day <= today.isoformat():
                continue
            check = self.stays[day][-1]
            if check.age(today) <= (FAR_FRESH_DAYS if day > far else FRESH_DAYS):
                out[day] = check
        return out

    def recent_prices(self, today: date) -> dict[str, float]:
        """The latest firm price of each check-in from the last ``LEVEL_DAYS`` days, to work out the
        usual price. A date that has since sold out keeps its price here, and so does one that has
        passed: it says as much about the hotel's level, and a dear hotel that is only checked every
        two months would otherwise lose its few prices one by one."""
        out = {}
        for day, checks in self.stays.items():
            for check in reversed(checks):
                if check.age(today) > LEVEL_DAYS:
                    break
                if check.quote:
                    out[day] = check.quote.total
                    break
        return out


def arrange(rows: Iterable[Mapping[str, Any]], nights: int, adults: int) -> dict[str, HotelLog]:
    logs: dict[str, HotelLog] = {}
    for r in rows:
        if r["adults"] != adults:
            continue
        log = logs.setdefault(r["key"], HotelLog())
        check = Check(r["seen"], r["sites"], r.get("why", "sweep"))
        if r["nights"] == nights:
            log.stays.setdefault(r["check_in"], []).append(check)
        else:
            log.lengths.setdefault((r["check_in"], r["nights"]), []).append(check)
    for log in logs.values():
        for checks in (*log.stays.values(), *log.lengths.values()):
            checks.sort(key=lambda c: c.seen)
    return logs


def set_dummies_aside(logs: dict[str, HotelLog], nights: int) -> dict[str, HotelLog]:
    is_dummy = Placeholders(
        {key: {d: [c.sites for c in s] for d, s in log.stays.items()} for key, log in logs.items()}
    )

    def split(check: Check, key: str, day: str, stay: int) -> Check:
        # Other stay lengths are judged at the same price a night.
        scale = nights / stay
        out = {s: v for s, v in check.sites.items() if is_dummy(key, day, s, v * scale)}
        if not out:
            return check
        kept = {s: v for s, v in check.sites.items() if s not in out}
        return replace(check, sites=kept, dummies=out)

    for key, log in logs.items():
        log.stays = {d: [split(c, key, d, nights) for c in s] for d, s in log.stays.items()}
        log.lengths = {
            (d, n): [split(c, key, d, n) for c in s] for (d, n), s in log.lengths.items()
        }
    return logs


def load_log(
    finder_dir: Path, loc_id: str, *, today: date, nights: int, adults: int
) -> dict[str, HotelLog]:
    since = today - timedelta(days=ARCHIVE_DAYS)
    logs = arrange(read_archive(finder_dir, loc_id, since=since), nights, adults)
    return set_dummies_aside(logs, nights)


def recent_prices(logs: Mapping[str, HotelLog], today: date) -> dict[str, dict[str, float]]:
    return {key: log.recent_prices(today) for key, log in logs.items()}


def season_of(logs: Mapping[str, HotelLog], today: date) -> SeasonModel:
    """The place's price level by date, from what its hotels have charged lately."""
    return fit_season(recent_prices(logs, today), today=today)
