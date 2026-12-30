"""Prices that aren't offers.

For dates a hotel isn't really selling it may list a dummy total, and every travel site copies it,
so "two sites agree" proves nothing. In Dec 2026 a Langkawi hotel that charges about ₹21,000 for
four nights was at ₹14.7 lakh on six sites. Two signs give such prices away:

* **Far above.** Over 6.5 times what the hotel normally charges, at the season's highest within a
  week either side. Real prices agreed by two sites went up to 6.2 times (a resort down to its last
  villas in New Year week); the dummies started at 7.
* **Repeated.** The same total on the same site for check-ins two months apart or more, at twice
  the normal price or more. No holiday lasts that long: a Goa resort was at exactly ₹2,00,000 from
  April to September. What the site lists close to that total in between, or up to a week either
  side, goes too: those stays are partly made of dummy nights.

What a hotel normally charges is its own level times the date index (``pricing.py``). The level is
taken from the lowest quarter of its dates, so it holds until three dates in four are dummies.

A hotel with under five priced dates has no such level yet. It is held against the lowest price any
one site has listed for it, and only the first sign counts. Tried on hotels cut to 1 to 4 random
stays from the real archive, that lost 3 of 23,000 real prices and set aside one dummy in four: the
rest are from hotels where no site has shown a real price yet. Comparing with the place can't settle
those, as real prices in Langkawi reach 17 times the typical one and dummies start at twice. They
stay, without a deal label, until the hotel's next price.

The archive keeps every price. These are only set aside when it is read.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date, timedelta
from functools import cache
from statistics import median

from hotelwatch.pricing import MIN_DATES_PER_HOTEL, firm_price, fit_season, quantile

FAR_ABOVE = 6.5
REPEATED_ABOVE = 2.0
REPEATED_OVER = timedelta(days=60)
CLOSE_TO_REPEATED = 0.25
WEEK = timedelta(days=7)

# hotel → check-in → one {site: total} per check
Checks = Mapping[str, Mapping[str, Sequence[Mapping[str, float]]]]


class Placeholders:
    """Learns what each hotel in a place normally charges, then says which prices are dummies."""

    def __init__(self, checks: Checks) -> None:
        prices = {
            hotel: {
                day: median(q.total for q in quotes)
                for day, seen in days.items()
                if (quotes := [q for sites in seen if (q := firm_price(sites))])
            }
            for hotel, days in checks.items()
        }
        season = fit_season(prices)
        self._index = season.index
        self._level: dict[str, float] = {}
        self._lowest: dict[str, float] = {}  # for hotels with too few dates for a level
        for hotel, days in prices.items():
            levels = [v / i for day, v in days.items() if (i := season.index_near(day))]
            if len(levels) >= MIN_DATES_PER_HOTEL:
                self._level[hotel] = quantile(levels, 0.25)
            elif levels:
                self._lowest[hotel] = min(
                    total / i
                    for day, seen in checks[hotel].items()
                    if (i := season.index_near(day))
                    for sites in seen
                    for total in sites.values()
                )
        self._peak_near = cache(self._find_peak_near)
        self._repeated = self._find_repeated(checks)

    def __call__(self, hotel: str, day: str, site: str, total: float) -> bool:
        level = self._level.get(hotel) or self._lowest.get(hotel)
        if level is None:  # nothing to judge by
            return False
        # A date without an index might be a holiday, so it gets the season's highest.
        peak = self._peak_near(day) or max(self._index.values())
        if total >= FAR_ABOVE * level * peak:
            return True
        return (
            hotel in self._level
            and total >= self._twice_normal(hotel, day)
            and any(
                first - WEEK <= date.fromisoformat(day) <= last + WEEK
                and abs(total / repeated - 1) <= CLOSE_TO_REPEATED
                for repeated, first, last in self._repeated.get((hotel, site), ())
            )
        )

    def _find_peak_near(self, day: str) -> float | None:
        """The highest date index within a week: prices stay up around a holiday."""
        middle = date.fromisoformat(day)
        near = ((middle + timedelta(days=n)).isoformat() for n in range(-WEEK.days, WEEK.days + 1))
        return max((self._index[d] for d in near if d in self._index), default=None)

    def _twice_normal(self, hotel: str, day: str) -> float:
        # Never less than twice a typical date: the index for a quiet month can be too low for a
        # hotel that hardly cuts its prices.
        return REPEATED_ABOVE * self._level[hotel] * max(1.0, self._peak_near(day) or 1.0)

    def _find_repeated(self, checks: Checks) -> dict[tuple[str, str], list[tuple]]:
        """(hotel, site) → (total, first check-in, last check-in) of every repeated dummy."""
        seen: dict[tuple[str, str, float], set[str]] = {}
        for hotel in self._level:
            for day, checked in checks[hotel].items():
                enough = self._twice_normal(hotel, day)
                for sites in checked:
                    for site, total in sites.items():
                        if total >= enough:
                            seen.setdefault((hotel, site, total), set()).add(day)
        out: dict[tuple[str, str], list[tuple]] = {}
        for (hotel, site, total), days in seen.items():
            first, last = (date.fromisoformat(f(days)) for f in (min, max))
            if last - first >= REPEATED_OVER:
                out.setdefault((hotel, site), []).append((total, first, last))
        return out
