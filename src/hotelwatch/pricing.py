"""Turning raw site prices into figures worth acting on. Pure functions, no I/O.

Five ideas, all checked against the first six weeks of archived prices (Nov-Dec 2026):

* **Firm price.** The single lowest listing is often a stale or members-only outlier. Replaying
  ten past days, a hotel's "best price" picked that way was still on offer within 5% at the next
  check 57% of the time. Asking that a second site comes within 5% raises that to 72%, for a
  figure about 3% higher. For the hotels the page called "super value" it went from 44% to 78%.
* **One owner, one vote.** Expedia.com and Hotels.com belong to one company and showed the very
  same price in 52% of 12,901 checks, so the two of them agreeing confirms nothing.
* **Season index.** Prices move with the calendar far more than with deals: Phuket ran at about
  2x its norm at New Year and 0.75x in late March. Dividing that out gives what a hotel *normally*
  charges for a given date, so a cheap date in low season isn't mistaken for a bargain. On
  held-out dates it halved the typical error in Phuket (20% to 10%) and trimmed Goa's (9% to 7%).
* **Like for like.** Travel sites come and go in the price source: Expedia and Hotels.com went
  from none of the checks to 86% of them within two weeks of Dec 2026, which lowered the best price
  without any hotel cutting its rate. So a price *change* only counts sites present both times.
* **Usual range.** A stay's normal price is given as a range that holds about 80% of prices, from
  how far each hotel's prices normally stray from the season model.
"""

from __future__ import annotations

import math
import zlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, timedelta
from statistics import median

SUPPORT_TOLERANCE = 0.05
MIN_HOTELS_PER_DATE = 5
MIN_DATES_PER_HOTEL = 5
INDEX_WINDOWS = (0, 1, 3, 8)  # days either side to pool when a date has too few hotels
NEARBY_DAYS = 3  # how far an unpriced date may borrow its index from
MIN_HOTELS_TO_JUDGE = 5  # hotels priced within a day of a date before calling a price low
SAME_OWNER = {"Hotels.com": "Expedia.com"}  # sites that count as one with another
FEW_BELOW_MEDIAN = 0.20


@dataclass(frozen=True)
class Quote:
    total: float
    site: str
    confirmed: bool  # at least one other site lists the stay at this price or close to it


def owner(site: str) -> str:
    return SAME_OWNER.get(site, site)


def firm_price(sites: Mapping[str, float]) -> Quote | None:
    """The lowest price that a second site, under another owner, comes within 5% of. When no two
    agree, the lowest price of the second-cheapest owner, and with a single owner its lowest price,
    both marked unconfirmed."""
    ranked = sorted(sites.items(), key=lambda kv: (kv[1], kv[0]))
    if not ranked:
        return None
    for n, (site, total) in enumerate(ranked):
        second = next((v for s, v in ranked[n + 1 :] if owner(s) != owner(site)), None)
        if second is not None and second <= total * (1 + SUPPORT_TOLERANCE):
            return Quote(total, site, confirmed=True)
    first = ranked[0]
    site, total = next((x for x in ranked if owner(x[0]) != owner(first[0])), first)
    return Quote(total, site, confirmed=False)


def few_sites(sites: Mapping[str, float], quote: Quote) -> tuple[int, int] | None:
    """``(sites with this price, sites in all)`` when only a cheap few have it, else None. Often
    that is a members-only price or another room.

    The test is a price over 20% below the middle site. Among the hotels labelled "great" on
    30 Dec 2026 there was a gap there: four sat 24% to 44% below the middle site, with a jump to the
    next listing, and the rest within 18%, with listings spread evenly upwards."""
    lowest: dict[str, float] = {}
    for site, total in sites.items():
        lowest[owner(site)] = min(total, lowest.get(owner(site), total))
    if quote.total >= median(lowest.values()) * (1 - FEW_BELOW_MEDIAN):
        return None
    near = sum(total <= quote.total * (1 + SUPPORT_TOLERANCE) for total in sites.values())
    return near, len(sites)


def like_for_like(now: Mapping[str, float], before: Mapping[str, float]) -> float | None:
    """Firm price now as a multiple of the earlier one, on the sites listed both times. None when
    fewer than two sites, counting one per owner, are in common."""
    common = now.keys() & before.keys()
    if len({owner(s) for s in common}) < 2:
        return None
    a = firm_price({s: before[s] for s in common})
    b = firm_price({s: now[s] for s in common})
    return b.total / a.total if a and b else None


@dataclass(frozen=True)
class SeasonModel:
    """price ~ hotel level x date index, where an index of 1 is a typical date in the window."""

    level: dict[str, float]
    index: dict[str, float]
    priced: Mapping[str, frozenset[str]] = field(default_factory=dict)  # date → hotels priced

    def is_thin(self, day: str) -> bool:
        """Whether too few hotels were priced around a date to call a price there low. Its index is
        then borrowed from up to eight days away, and a holiday or a quiet week goes unseen. Judged
        by the other hotels, an ordinary price looked 14% cheap or more on 17% of such dates, and on
        13% of well-checked ones (30 Dec 2026)."""
        if not self.priced:
            return False
        centre = date.fromisoformat(day)
        near = ((centre + timedelta(days=n)).isoformat() for n in (-1, 0, 1))
        hotels = frozenset().union(*(self.priced.get(d, frozenset()) for d in near))
        return len(hotels) < MIN_HOTELS_TO_JUDGE

    def expected(self, hotel: str, day: str) -> float | None:
        level, idx = self.level.get(hotel), self.index_near(day)
        return level * idx if level and idx else None

    def index_near(self, day: str) -> float | None:
        """The index on a date, or on the closest dates within a few days of it."""
        if day in self.index:
            return self.index[day]
        centre = date.fromisoformat(day)
        for gap in range(1, NEARBY_DAYS + 1):
            sides = [(centre + timedelta(days=s * gap)).isoformat() for s in (-1, 1)]
            found = [self.index[d] for d in sides if d in self.index]
            if found:
                return sum(found) / len(found)
        return None


def fit_season(
    prices: Mapping[str, Mapping[str, float]], rounds: int = 4, *, today: date | None = None
) -> SeasonModel:
    """Fit hotel levels and date indices by alternating medians (robust to odd prices and gaps).

    ``prices`` maps hotel → check-in date → stay total. The calendar is shaped by hotels with five
    dates or more. One with fewer has no say in it but still gets a level from the prices it has:
    replayed on Goa, Phuket and Langkawi, an estimate was typically 17% off with one price, 15% with
    two and 14% with three to eight (30 Dec 2026), as most of the error is the hotel's own ups and
    downs. Dates with too little data are left out, so ``expected`` returns None there.

    With ``today`` given, a typical date is one still ahead. Otherwise a level would mean something
    else just after the high season than just before it.
    """
    now = today.isoformat() if today else ""
    usable = {h: dict(p) for h, p in prices.items() if len(p) >= MIN_DATES_PER_HOTEL}
    level = {h: float(median(p.values())) for h, p in usable.items()}
    days = sorted({d for p in usable.values() for d in p})
    index: dict[str, float] = {}
    for _ in range(rounds):
        ratios: dict[str, list[float]] = {d: [] for d in days}
        for h, p in usable.items():
            for d, v in p.items():
                ratios[d].append(v / level[h])
        index = {}
        for d in days:
            for window in INDEX_WINDOWS:
                pooled = _pool(ratios, d, window)
                if len(pooled) >= MIN_HOTELS_PER_DATE:
                    index[d] = median(pooled)
                    break
        if not index:
            return SeasonModel(level={}, index={})
        norm = median([v for d, v in index.items() if d > now] or index.values())
        index = {d: v / norm for d, v in index.items()}
        for h, p in usable.items():
            adjusted = [v / index[d] for d, v in p.items() if d in index]
            if adjusted:
                level[h] = median(adjusted)
    model = SeasonModel(level=level, index=index)
    priced: dict[str, set[str]] = {}
    for h, p in prices.items():
        for d in p:
            priced.setdefault(d, set()).add(h)
        if h not in level and (seen := _levels(model, p)):
            level[h] = median(seen)
    return SeasonModel(level, index, {d: frozenset(hs) for d, hs in priced.items()})


def _levels(season: SeasonModel, prices: Mapping[str, float]) -> list[float]:
    """The hotel's level as each of its prices puts it."""
    return [v / i for d, v in prices.items() if (i := season.index_near(d))]


def _pool(ratios: Mapping[str, list[float]], day: str, window: int) -> list[float]:
    if not window:
        return ratios[day]
    centre = date.fromisoformat(day)
    out: list[float] = []
    for i in range(-window, window + 1):
        out += ratios.get((centre + timedelta(days=i)).isoformat(), [])
    return out


# -- what a stay usually costs ---------------------------------------------------------------------

# The usual range is meant to hold 80% of prices. It aims for 85%, as prices also move on after they
# were seen: replaying a sparse scan of Goa, Phuket and Langkawi, it held 78% to 85% of the prices
# found on other dates in the nine days after, for hotels with 1, 2, 3, 5 and 8 prices alike.
RANGE_SHARE = 0.85
POOL_WEIGHT = 20  # a hotel's own spread counts fully only well past this many dates
MIN_FOR_RANGE = 30  # prices in a place before a range is worth stating
PARTS = 5  # the prices are left out of the fit in this many turns, to see how far off it is


@dataclass(frozen=True)
class Usual:
    """What a stay normally costs: the middle of the range and its two ends."""

    expected: float
    low: float
    high: float


@dataclass(frozen=True)
class PriceModel:
    """The season model plus how far prices normally stray from it."""

    season: SeasonModel
    spread: dict[str, float]  # hotel → typical distance from expected, in log terms
    low: float = 0.0  # ends of the usual range, in units of spread
    high: float = 0.0
    dates: dict[str, int] = field(default_factory=dict)  # hotel → prices behind its level

    def usual(self, hotel: str, day: str) -> Usual | None:
        expected, spread = self.season.expected(hotel, day), self.spread.get(hotel)
        if not expected or not spread:
            return None
        return Usual(
            expected,
            expected * math.exp(self.low * spread),
            expected * math.exp(self.high * spread),
        )


def quantile(values: Iterable[float], q: float) -> float:
    ranked = sorted(values)
    at = q * (len(ranked) - 1)
    lower = math.floor(at)
    upper = min(lower + 1, len(ranked) - 1)
    return ranked[lower] + (ranked[upper] - ranked[lower]) * (at - lower)


def fit_prices(
    prices: Mapping[str, Mapping[str, float]], *, today: date | None = None
) -> PriceModel:
    """Season model and usual ranges from hotel → check-in → stay total.

    How far a price strays is measured on prices the model hasn't seen: a fifth at a time is left
    out, and the rest predicts it. Judged against a season it helped set, a price looks closer than
    an unseen one turns out to be: with a few prices a hotel, such ranges held 64% instead of 80%.

    n prices put a hotel's level about 1/sqrt(n) of the spread off, which widens its range. Hotels
    also differ in how much their prices jump about, but a handful of dates can't show it well, so
    each hotel's spread is pulled towards the place's. With under five dates it is the place's.
    """
    season = fit_season(prices, today=today)
    dates = {
        h: n for h, p in prices.items() if h in season.level and (n := len(_levels(season, p)))
    }
    strays: dict[str, list[float]] = {}
    for part in range(PARTS):
        rest = {h: {d: v for d, v in p.items() if _part(h, d) != part} for h, p in prices.items()}
        known = fit_season(rest)
        for h, p in prices.items():
            for d in p.keys() - rest[h].keys():
                expected = known.expected(h, d)
                if expected:
                    stray = math.log(p[d] / expected) / _widened(len(rest[h]))
                    strays.setdefault(h, []).append(stray)
    pooled = [g for gaps in strays.values() for g in gaps]
    if len(pooled) < MIN_FOR_RANGE:
        return PriceModel(season, {}, dates=dates)
    place = max(_mad(pooled), 0.02)
    own = dict.fromkeys(dates, place)
    for h, g in strays.items():
        if h in dates and len(g) >= MIN_DATES_PER_HOTEL:
            own[h] = math.sqrt(
                (len(g) * _mad(g) ** 2 + POOL_WEIGHT * place**2) / (len(g) + POOL_WEIGHT)
            )
    scaled = [g / own.get(h, place) for h, gaps in strays.items() for g in gaps]
    tail = (1 - RANGE_SHARE) / 2
    spread = {h: own[h] * _widened(n) for h, n in dates.items()}
    return PriceModel(season, spread, quantile(scaled, tail), quantile(scaled, 1 - tail), dates)


def _part(hotel: str, day: str) -> int:
    return zlib.crc32(f"{hotel} {day}".encode()) % PARTS


def _widened(prices: int) -> float:
    """How much further an unseen price lies from a level set by this many prices than from the true
    one."""
    return math.sqrt(1 + 1 / prices)


def _mad(values: list[float]) -> float:
    """Median absolute deviation, scaled to match a standard deviation for normal data."""
    middle = median(values)
    return 1.4826 * median(abs(v - middle) for v in values)
