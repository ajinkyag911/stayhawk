"""What to price today. Requests are the scarce resource, so each one goes where it teaches most.

A day's checks are planned over all places at once, in this order:

* **Sweep.** The comparison group's fixed stays: one check-in a month for each hotel, priced every
  fortnight. The same stay seen at two times is the only thing that shows a trend.
* **Length.** One of those stays a week for each hotel, again for another number of nights.
* **Recheck.** The best stays on the page, daily: they are the prices people act on.
* **Audit.** Random stays at random hotels. Nobody picked them for looking cheap, so they show how
  far off our estimates are.
* **Scan.** Everything that is left goes round all hotels, one date each time: first those never
  asked about, then those that look like a deal or have few prices, then the oldest check.

Most scan dates are shared: every 2, 4, 8 or 16 days, depending on how many hotels a place has.
Several hotels priced for the same date tell us what that date does to prices, which is what turns
a few prices of one hotel into an estimate for all its dates. The rest go to dates that should be
cheap and to random ones.

All choices are the same all day, so a second run carries on where the first one stopped.
"""

from __future__ import annotations

import random
import zlib
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from functools import cached_property
from itertools import islice
from statistics import median
from typing import Any

from hotelwatch import xotelo
from hotelwatch.config import FinderConfig
from hotelwatch.pricelog import FRESH_DAYS, LEVEL_DAYS, HotelLog, recent_prices, season_of
from hotelwatch.pricing import SeasonModel

# The comparison group's stays. Checks before Dec 2026 used the same remainders of 16, so today's
# checks continue their history.
PHASES = 16
SWEEP_EVERY = 14
SWEEP_LATE = 15  # a stay not swept for longer has missed its turn
SWEEP_GAP = 5  # no catching up this close to the next turn: trends skip pairs closer than this
CATCH_UP = 2  # per hotel and day, so days off don't end in a flood of requests
CATCH_UP_SHARE = 0.1  # of a day's requests; a missed stay has its next turn within a fortnight

EXPLORE_FROM = 3  # days ahead; nobody plans a holiday for tomorrow
EXPLORE_AGAIN = 14
HINT_WEIGHT = 0.3
AUDIT_FAR_SHARE = 0.1  # of audits, for dates beyond the horizon

# Shared dates. A place with 200 hotels has one every 8 days.
SHARED_STEPS = (2, 4, 8, 16)
SHARED_RATIO = 1217  # divided by the number of hotels it gives the days between shared dates
FAR_FROM = 180  # days ahead; from here on dates are half as dense, as more of them have no prices
FIRST_CHECKS = 2  # a hotel's first ones go where the source nearly always has a price
FIRST_DAYS = (21, 90)
SHARED_SHARE, CHEAP_SHARE = 0.60, 0.25  # of scans; the others are random

# Who is asked next.
FEW_DATES = 5  # priced dates before a hotel's usual price is worth much
DEAL_DATES = 8  # and before a low price may be called a deal
LOOKS_LOW = 0.75
ASK_AGAIN = 3
# For hotels too dear for most people or without prices. Well within the 60 days a price counts
# towards the usual one, or a dear hotel would drop off the page when one check finds nothing.
SLOW_AGAIN = 45
GIVE_UP_TRIES = 3
SUMMARY_PRICES = 5  # latest prices that say what a hotel costs when the season model can't

HINTS_SHARE = 0.075  # of a day's requests: 150 of 2,000
HINTS_AGAIN = 7


@dataclass(frozen=True)
class Job:
    place: str
    key: str
    check_in: date
    nights: int
    why: str


@dataclass
class Place:
    """One place's hotels, most reviewed first, and all we know about them."""

    id: str
    hotels: Sequence[Mapping[str, Any]]
    logs: Mapping[str, HotelLog]
    today: date
    hints: dict[str, Any] = field(default_factory=dict)  # packed, see xotelo.py
    shown: Sequence[tuple[str, str]] = ()  # (hotel, check-in) of the best stays on the page

    def log(self, key: str) -> HotelLog:
        return self.logs.get(key) or HotelLog()

    @cached_property
    def prices(self) -> dict[str, dict[str, float]]:
        return recent_prices(self.logs, self.today)

    @cached_property
    def season(self) -> SeasonModel:
        return season_of(self.logs, self.today)


def _phase(key: str) -> int:
    return zlib.crc32(key.encode()) % PHASES


def _dice(*seed: object) -> random.Random:
    """Random choices that come out the same for the same day, hotel and so on."""
    return random.Random(" ".join(map(str, seed)))


# -- the comparison group --------------------------------------------------------------------------


def fixed_stays(key: str, today: date, far_days: int) -> list[date]:
    """The hotel's one check-in in each month ahead, the same whatever day it is worked out."""
    out = []
    end = today + timedelta(days=far_days)
    first = today.replace(day=1)
    while first <= end:
        stay = first + timedelta(days=(_phase(key) - first.toordinal()) % PHASES)
        if today < stay <= end:
            out.append(stay)
        first = (first + timedelta(days=31)).replace(day=1)
    return out


def sweep_dates(
    cfg: FinderConfig, key: str, log: HotelLog, today: date
) -> tuple[list[date], list[date]]:
    """The fixed stays whose turn it is today, and some of those that missed theirs."""
    due, missed = [], []
    for d in fixed_stays(key, today, cfg.far_days):
        checks = log.stays.get(d.isoformat()) or []
        if checks and checks[-1].age(today) <= 0:
            continue
        lead = (d - today).days
        if lead % SWEEP_EVERY == 0:
            due.append(d)
            continue
        last = next((c for c in reversed(checks) if c.why == "sweep"), None)
        # Within the last fortnight there is no later check left to compare with.
        late = last is None or last.age(today) > SWEEP_LATE
        if late and lead > SWEEP_EVERY and lead % SWEEP_EVERY >= SWEEP_GAP:
            missed.append(d)
    # The turn missed most recently first: its check still falls close to the right time.
    missed.sort(key=lambda d: (-((d - today).days % SWEEP_EVERY), d))
    return due, missed[:CATCH_UP]


def length_job(
    cfg: FinderConfig, place: str, key: str, log: HotelLog, today: date, swept: Iterable[date]
) -> Job | None:
    """Once in the hotel's own week, one of the stays swept today for another number of nights. The
    price for the usual nights has to be from the same day, or the two can't be compared."""
    turn = today.toordinal() + _phase(key)
    week_began = today - timedelta(days=turn % 7)
    if any(c.day >= week_began for checks in log.lengths.values() for c in checks):
        return None
    for d in swept:
        last = log.latest(d.isoformat())
        if cfg.other_nights and (last is None or last.quote):
            nights = cfg.other_nights[turn // 7 % len(cfg.other_nights)]
            return Job(place, key, d, nights, "length")
    return None


# -- everything but the scan -----------------------------------------------------------------------


def _checked_today(place: Place, key: str, day: str) -> bool:
    last = place.log(key).latest(day)
    return last is not None and last.age(place.today) <= 0


def audit_jobs(cfg: FinderConfig, places: Sequence[Place], today: date) -> list[Job]:
    hotels = sorted((h["key"], p.id) for p in places for h in p.hotels)
    dice = _dice("audit", today)
    jobs = []
    for _ in range(cfg.audits_per_day if hotels else 0):
        key, place = dice.choice(hotels)
        near = dice.randint(min(EXPLORE_FROM, cfg.horizon_days), cfg.horizon_days)
        far = dice.randint(min(cfg.horizon_days + 1, cfg.far_days), cfg.far_days)
        lead = far if dice.random() < AUDIT_FAR_SHARE else near
        jobs.append(Job(place, key, today + timedelta(days=lead), cfg.nights, "audit"))
    return jobs


def fixed_jobs(cfg: FinderConfig, places: Sequence[Place], today: date) -> list[Job]:
    """Everything that doesn't depend on how many requests are left, most important first."""
    sweeps, late, lengths, rechecks = [], [], [], []
    for p in places:
        for h in p.hotels:
            if not h.get("panel"):
                continue
            key, log = h["key"], p.log(h["key"])
            due, missed = sweep_dates(cfg, key, log, today)
            sweeps += [Job(p.id, key, d, cfg.nights, "sweep") for d in due]
            late += [Job(p.id, key, d, cfg.nights, "sweep") for d in missed]
            if job := length_job(cfg, p.id, key, log, today, due):
                lengths.append(job)
        followed = {h["key"] for h in p.hotels}
        rechecks += [
            Job(p.id, key, date.fromisoformat(day), cfg.nights, "recheck")
            for key, day in p.shown[: cfg.shown_rechecks]
            if key in followed and day > today.isoformat()
        ]
    # Not always the same places first.
    late = _dice("late", today).sample(late, len(late))
    sweeps += late[: round(cfg.requests_per_day * CATCH_UP_SHARE)]
    by_id = {p.id: p for p in places}
    jobs: dict[tuple[str, date, int], Job] = {}
    for job in sweeps + lengths + rechecks + audit_jobs(cfg, places, today):
        done = job.nights == cfg.nights and _checked_today(
            by_id[job.place], job.key, job.check_in.isoformat()
        )
        if not done:
            jobs.setdefault((job.key, job.check_in, job.nights), job)
    return list(jobs.values())


# -- whose turn it is ------------------------------------------------------------------------------


@dataclass(frozen=True)
class Standing:
    """How well we know a hotel."""

    tries: int
    waited: int  # days since its last check on a date of the scan's choosing
    empty: int  # latest checks in a row that found no price
    priced: bool  # whether any check ever found one
    dates: int  # check-ins with a recent price
    nightly: float | None  # usual price; None while there are too few prices to call it dear
    ratio: float  # its latest price as a multiple of what is usual for that date


def standing(cfg: FinderConfig, place: Place, hotel: Mapping[str, Any]) -> Standing:
    key = hotel["key"]
    log, today = place.log(key), place.today
    checks = sorted(
        ((c, day) for day, stay in log.stays.items() for c in stay),
        key=lambda x: (x[0].seen, x[1]),
        reverse=True,
    )
    # Checks that keep returning to the same stays say nothing about when the others were seen.
    fixed = {"recheck", "sweep"} if hotel.get("panel") else {"recheck"}
    scanned = next((c.day for c, _ in checks if c.why not in fixed), date.min)
    empty = next((n for n, (c, _) in enumerate(checks) if c.quote), len(checks))
    latest = list(islice(((c.quote.total, day) for c, day in checks if c.quote), SUMMARY_PRICES))
    total = place.season.level.get(key) or (median(t for t, _ in latest) if latest else 0)
    price, day = next((x for x in latest if x[1] > today.isoformat()), (0, ""))
    usual = place.season.expected(key, day) if day else None
    return Standing(
        tries=len(checks),
        waited=(today - scanned).days,
        empty=empty,
        priced=bool(latest),
        dates=len(place.prices.get(key, ())),
        nightly=total / cfg.nights if len(latest) >= 2 else None,
        ratio=price / usual if usual else 1.0,
    )


def _priority(cfg: FinderConfig, s: Standing) -> tuple[int, int]:
    """(group, days to wait after a scan). Lower groups go first."""
    if not s.tries:
        return 0, 0
    if not s.priced and s.tries >= GIVE_UP_TRIES:
        return 1, SLOW_AGAIN
    # One that used to have prices is asked less and less often, or it would use up a check a day
    # for as long as it stays closed.
    backing_off = min(2**s.empty, SLOW_AGAIN)
    if (s.nightly or 0) > cfg.weekly_max_nightly_inr:
        # An empty reply is followed up soon: by the next turn the last price would be too old.
        return 1, backing_off if s.empty else SLOW_AGAIN
    pause = backing_off if s.empty >= GIVE_UP_TRIES else 1
    if s.ratio <= LOOKS_LOW and s.dates < DEAL_DATES:
        return 2, pause
    # Prices this old have gone from the page, so the hotel is due however many we have.
    if s.dates < FEW_DATES or s.waited >= FRESH_DAYS:
        return 3, pause
    return 4, max(pause, ASK_AGAIN)


@dataclass(frozen=True)
class Turn:
    """A hotel to scan today and how to pick the date: first, shared, cheap or random."""

    place: Place
    key: str
    how: str


def _how(key: str, today: date, tries: int) -> str:
    if tries < FIRST_CHECKS:
        return "first"
    draw = _dice("how", today, key).random()
    if draw < SHARED_SHARE:
        return "shared"
    return "cheap" if draw < SHARED_SHARE + CHEAP_SHARE else "random"


def _failed_lately(hotel: Mapping[str, Any], today: date) -> bool:
    """Whether asking about the hotel gave an error of late. It is left alone longer each time."""
    if not (errors := hotel.get("errors")):
        return False
    waited = (today - date.fromisoformat(errors["on"])).days
    return waited < min(2 ** errors["n"], SLOW_AGAIN)


def scan_order(cfg: FinderConfig, places: Sequence[Place], today: date) -> list[Turn]:
    """The hotels whose turn it could be today, most useful first. Places take turns: each one's
    most-reviewed hotel comes before any place's second."""
    ranked = []
    for n, place in enumerate(places):
        for rank, h in enumerate(place.hotels):
            s = standing(cfg, place, h)
            group, wait = _priority(cfg, s)
            if s.waited < wait or _failed_lately(h, today):
                continue
            within = (s.ratio,) if group == 2 else (-s.waited, s.dates)
            turn = Turn(place, h["key"], _how(h["key"], today, s.tries))
            ranked.append(((group, within, rank, n), turn))
    ranked.sort(key=lambda x: x[0])
    return [turn for _, turn in ranked]


def hints_wanted(turns: Iterable[Turn], today: date, limit: int) -> list[Turn]:
    """Hotels whose hints are about to be used, those without any first, then the oldest."""

    def seen(t: Turn) -> str:
        return (t.place.hints.get(t.key) or {}).get("seen", "")

    again = (today - timedelta(days=HINTS_AGAIN)).isoformat()
    old = [t for t in turns if t.how == "cheap" and seen(t) <= again]
    return sorted(old, key=seen)[: max(limit, 0)]


# -- which date ------------------------------------------------------------------------------------


def shared_step(hotels: int) -> int:
    wanted = SHARED_RATIO / max(hotels, 1)
    return next((s for s in SHARED_STEPS if s >= wanted), SHARED_STEPS[-1])


def shared_dates(hotels: int, today: date, far_days: int) -> list[date]:
    """The dates a place's hotels have in common. They stay the same from day to day, and the ones
    far ahead are still among them when they get closer."""
    step = shared_step(hotels)
    days = (today + timedelta(days=n) for n in range(EXPLORE_FROM, far_days + 1))
    return [
        d for d in days if d.toordinal() % (step if (d - today).days <= FAR_FROM else step * 2) == 0
    ]


def _hint_level(hints: Mapping[str, int], day: date, nights: int) -> float:
    """0 (all cheap nights) to 1 (all expensive); 0.5 when unknown."""
    levels = [hints.get((day + timedelta(days=n)).isoformat()) for n in range(nights)]
    known = [v for v in levels if v is not None]
    return sum(known) / len(known) / 2 if known else 0.5


def _asked_lately(log: HotelLog, day: date, today: date) -> bool:
    last = log.latest(day.isoformat())
    return last is not None and last.age(today) < EXPLORE_AGAIN


def promising_dates(
    cfg: FinderConfig,
    log: HotelLog,
    today: date,
    season: SeasonModel,
    hints: Mapping[str, int],
    count: int,
    turn: int = 0,
) -> list[date]:
    """Dates likely to be cheap that haven't been priced in a fortnight. Every other ``turn`` looks
    at a single month, the next one each time, so each month ahead gets its cheapest dates found,
    not only the cheapest month."""
    if not season.index and not hints:
        return []
    ahead = (today + timedelta(days=n) for n in range(EXPLORE_FROM, cfg.horizon_days + 1))
    days = [d for d in ahead if not _asked_lately(log, d, today)]
    if turn % 2:
        months = sorted({(d.year, d.month) for d in days})
        if months:
            pick = months[turn // 2 % len(months)]
            days = [d for d in days if (d.year, d.month) == pick]

    def likely_price(d: date) -> float:
        level = season.index_near(d.isoformat()) or 1.0
        return level * (1 + HINT_WEIGHT * _hint_level(hints, d, cfg.nights))

    return sorted(days, key=lambda d: (likely_price(d), d))[:count]


class _Dates:
    """Hands out one place's dates, and keeps count of how many hotels each shared date has."""

    def __init__(self, cfg: FinderConfig, place: Place, taken: set[tuple[str, date]]) -> None:
        self.cfg, self.place, self.today, self.taken = cfg, place, place.today, taken
        self.shared = shared_dates(len(place.hotels), self.today, cfg.far_days)
        first, last = (self.today + timedelta(days=n) for n in FIRST_DAYS)
        self.first = [d for d in self.shared if first <= d <= last]
        self.asked = Counter(
            day
            for log in place.logs.values()
            for day, checks in log.stays.items()
            if checks[-1].age(self.today) <= LEVEL_DAYS
        )
        # Which of several equally covered dates goes first changes daily.
        self.order = {d: _dice(place.id, self.today, d).random() for d in self.shared}

    def pick(self, key: str, how: str) -> date | None:
        log = self.place.log(key)
        found = None
        if how == "cheap":
            hints = xotelo.unpack_hints(self.place.hints.get(key))
            turn = self.today.toordinal() + _phase(key)  # hotels asked today get different months
            likely = promising_dates(
                self.cfg, log, self.today, self.place.season, hints, count=5, turn=turn
            )
            found = next((d for d in likely if (key, d) not in self.taken), None)
        elif how == "random":
            found = self._random(key, log)
        elif how == "first":
            found = self._shared(key, log, self.first)
        found = found or self._shared(key, log, self.shared)
        if found:
            self.asked[found.isoformat()] += 1
        return found

    def _free(self, key: str, log: HotelLog, day: date) -> bool:
        return (key, day) not in self.taken and not _asked_lately(log, day, self.today)

    def _shared(self, key: str, log: HotelLog, dates: Sequence[date]) -> date | None:
        """The date fewest hotels were asked about, if possible one that is new for this hotel."""
        free = [d for d in dates if self._free(key, log, d)]
        if dates is self.shared:
            # Each hotel looks at a third of them, or a date that has just come within reach would
            # get all of the place's checks on one day and then none for weeks.
            free = _dice("shared", self.today, key).sample(free, -(-len(free) // 3))

        def rank(d: date) -> tuple[bool, int, float]:
            last = log.latest(d.isoformat())
            known = last is not None and last.age(self.today) <= LEVEL_DAYS
            return known, self.asked[d.isoformat()], self.order[d]

        return min(free, key=rank, default=None)

    def _random(self, key: str, log: HotelLog) -> date | None:
        far = self.cfg.far_days
        leads = [*range(EXPLORE_FROM, min(FAR_FROM, far) + 1), *range(FAR_FROM + 2, far + 1, 2)]
        days = [self.today + timedelta(days=n) for n in leads]
        free = [d for d in days if self._free(key, log, d)]
        return _dice("date", self.today, key).choice(free) if free else None


def scan_jobs(
    cfg: FinderConfig, turns: Iterable[Turn], today: date, planned: Iterable[Job], limit: int
) -> list[Job]:
    """One check for each of the first hotels, up to ``limit``."""
    taken = {(j.key, j.check_in) for j in planned}
    dates: dict[str, _Dates] = {}
    jobs = []
    for t in turns:
        if len(jobs) >= limit:
            break
        if t.place.id not in dates:
            dates[t.place.id] = _Dates(cfg, t.place, taken)
        if day := dates[t.place.id].pick(t.key, t.how):
            jobs.append(Job(t.place.id, t.key, day, cfg.nights, "scan"))
    return jobs
