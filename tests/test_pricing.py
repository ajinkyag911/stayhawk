from __future__ import annotations

import math
import random
from datetime import date, timedelta

import pytest

from hotelwatch.pricing import few_sites, firm_price, fit_prices, fit_season, like_for_like


@pytest.mark.parametrize(
    ("sites", "total", "site", "confirmed"),
    [
        ({"A": 100, "B": 104, "C": 150}, 100, "A", True),  # B backs A
        ({"A": 60, "B": 100, "C": 104}, 100, "B", True),  # lone low A is passed over
        ({"A": 60, "B": 100, "C": 150}, 100, "B", False),  # nobody agrees: second lowest
        ({"A": 60, "B": 100}, 100, "B", False),
        ({"A": 60}, 60, "A", False),
        # Expedia.com and Hotels.com are one company: they can't back each other, but either can
        # back a third site, and be backed by it.
        ({"Expedia.com": 43000, "Hotels.com": 43000}, 43000, "Expedia.com", False),
        (
            {"Agoda.com": 36168, "Expedia.com": 43000, "Hotels.com": 43000},
            43000,
            "Expedia.com",
            False,
        ),
        ({"Expedia.com": 60, "Hotels.com": 60, "A": 100}, 100, "A", False),
        ({"Expedia.com": 60, "Hotels.com": 61, "A": 100, "B": 104}, 100, "A", True),
        ({"Expedia.com": 100, "Hotels.com": 101, "A": 103}, 100, "Expedia.com", True),
        ({"A": 100, "Hotels.com": 104}, 100, "A", True),
    ],
)
def test_firm_price(sites, total, site, confirmed) -> None:
    q = firm_price(sites)
    assert q is not None
    assert (q.total, q.site, q.confirmed) == (total, site, confirmed)


def test_firm_price_without_sites() -> None:
    assert firm_price({}) is None


def test_a_new_cheaper_site_is_not_a_price_drop() -> None:
    before = {"A": 100, "B": 102}
    assert like_for_like({"A": 100, "B": 102, "New": 70, "New2": 71}, before) == 1.0
    assert like_for_like({"A": 90, "B": 92, "New": 70}, before) == pytest.approx(0.9)
    assert like_for_like({"A": 90, "New": 70}, before) is None  # one site is not a comparison


def test_one_company_is_not_a_comparison() -> None:
    before = {"Expedia.com": 100, "Hotels.com": 100}
    assert like_for_like({"Expedia.com": 80, "Hotels.com": 80, "A": 80}, before) is None
    assert like_for_like({"Expedia.com": 80, "A": 80}, {**before, "A": 100}) == pytest.approx(0.8)


def test_more_sites_in_a_check_are_not_a_fall() -> None:
    """The Astor, Goa, 3 Feb 2027: the firm price went from 40,668 to 38,412 when StayForLong was
    first listed, while every site listed both times had gone up."""
    before = {"Agoda.com": 33444, "Trip.com": 36128, "Vio.com": 40668, "Booking.com": 42688}
    after = {
        "StayForLong": 38412, "Trip.com": 39152, "Agoda.com": 41944, "Prestigia.com": 44328,
        "MakeMyTrip": 45936, "Booking.com": 52800, "Hotels.com": 55040, "Expedia.com": 57200,
    }  # fmt: skip
    assert firm_price(before).total == 40668 and firm_price(after).total == 38412
    assert like_for_like(after, before) == pytest.approx(41944 / 36128)


def _few(sites: dict[str, float]) -> tuple[int, int] | None:
    quote = firm_price(sites)
    assert quote is not None
    return few_sites(sites, quote)


def test_a_price_only_a_cheap_few_have_is_marked() -> None:
    kamala = {
        "Trip.com": 18640, "Prestigia.com": 19636, "StayForLong": 20244, "ZenHotels.com": 32472,
        "Agoda.com": 37600, "Priceline": 38972, "Expedia.com": 41232, "Hotels.com": 41232,
        "Booking.com": 41492,
    }  # fmt: skip
    assert firm_price(kamala).total == 19636 and _few(kamala) == (3, 9)


def test_a_normal_bargain_is_not_marked() -> None:
    hilton = {
        "Trip.com": 42384, "Prestigia.com": 44436, "Expedia.com": 47620, "Booking.com": 47656,
        "Agoda.com": 47656, "Hotels.com": 59300,
    }  # fmt: skip
    assert _few(hilton) is None
    assert _few({"A": 100, "B": 101, "C": 102, "D": 180}) is None  # most sites are low
    assert _few({"A": 100}) is None
    # Two sites of one company don't make the dear side the majority.
    assert _few({"A": 100, "B": 101, "Expedia.com": 150, "Hotels.com": 150}) is None


def _days(n: int) -> list[str]:
    return [(date(2027, 1, 1) + timedelta(days=i)).isoformat() for i in range(n)]


def test_season_separates_hotel_level_from_calendar() -> None:
    days = _days(20)
    shape = {d: 2.0 if i < 5 else 1.0 for i, d in enumerate(days)}  # a peak, then normal
    prices = {f"h{k}": {d: 1000 * (k + 1) * shape[d] for d in days} for k in range(6)}
    prices["h0"][days[2]] = 1000  # half price in peak week: a real bargain
    season = fit_season(prices)
    assert season.index[days[0]] == pytest.approx(2.0)
    assert season.index[days[10]] == pytest.approx(1.0)
    assert season.expected("h0", days[2]) == pytest.approx(2000)
    assert season.expected("h3", days[10]) == pytest.approx(4000)


def test_season_stays_silent_without_enough_data() -> None:
    days = _days(10)
    few_hotels = fit_season({"a": dict.fromkeys(days, 100.0), "b": dict.fromkeys(days, 200.0)})
    # Two hotels over seven pooled days is enough for an index; one hotel on one day is not.
    assert few_hotels.expected("a", days[5]) == pytest.approx(100)
    assert fit_season({"a": {days[0]: 100.0}}).expected("a", days[0]) is None
    assert fit_season({}).index == {}


def test_dates_few_hotels_were_priced_on_are_thin() -> None:
    start = date(2027, 2, 1)
    days = [(start + timedelta(days=n)).isoformat() for n in range(20)]
    prices = {f"h{h}": dict.fromkeys(days[:10], 100.0 + h) for h in range(6)}
    prices["h0"] |= dict.fromkeys(days[10:], 100.0)  # from here on only two hotels are priced
    prices["h1"] |= dict.fromkeys(days[10:], 101.0)
    season = fit_season(prices)
    assert not season.is_thin(days[0]) and not season.is_thin(days[9])
    assert not season.is_thin(days[10])  # the day before was well checked
    assert season.is_thin(days[11]) and season.is_thin(days[19])
    assert season.is_thin("2027-06-01")  # nothing near it at all
    assert season.expected("h0", days[15])  # the planner still gets its estimate


def test_a_few_prices_give_a_level_but_do_not_shape_the_season() -> None:
    days = _days(40)
    shape = {d: 2.0 if i < 10 else 1.0 for i, d in enumerate(days)}
    known = {f"h{k}": {d: 1000 * (k + 1) * shape[d] for d in days} for k in range(6)}
    few = {
        "one": {days[3]: 8000.0},  # in the peak, so its usual price is half of this
        "three": {days[3]: 8000.0, days[20]: 4400.0, days[30]: 3800.0},
        "off the map": {"2027-09-01": 5000.0},  # nobody else has a price near this date
    }
    season = fit_season({**known, **few})
    assert season.index == fit_season(known).index
    assert season.level["one"] == pytest.approx(4000)
    assert season.level["three"] == pytest.approx(4000)  # the middle of 4000, 4400 and 3800
    assert season.expected("one", days[20]) == pytest.approx(4000)
    assert "off the map" not in season.level
    model = fit_prices({**known, **few})
    assert (model.dates["one"], model.dates["three"], model.dates["h0"]) == (1, 3, 40)
    assert "off the map" not in model.dates and "off the map" not in model.spread
    # Alone in a new place there is no season to judge a price by.
    assert fit_prices(few).season.level == {} and fit_prices(few).dates == {}


def test_a_typical_date_is_one_still_ahead() -> None:
    """Past the high season, a hotel's usual price is that of the months to come."""
    days = _days(100)
    prices = {f"h{k}": {d: 3000.0 if i < 60 else 1000.0 for i, d in enumerate(days)}
              for k in range(6)}  # fmt: skip
    today = date.fromisoformat(days[59])
    assert fit_season(prices).level["h0"] == pytest.approx(3000)
    ahead = fit_season(prices, today=today)
    assert ahead.level["h0"] == pytest.approx(1000) and ahead.index[days[0]] == pytest.approx(3)
    assert fit_season(prices, today=date(2028, 1, 1)).level["h0"] == pytest.approx(3000)


def _market(hotels: int, **jumpy: float) -> dict[str, dict[str, float]]:
    """Made-up prices for every date: hotel level x season x a stray of 10% to 20%, or as given."""
    dice = random.Random(1)
    season = {d: math.exp(0.3 * math.sin(i / 20)) for i, d in enumerate(_days(120))}
    out = {}
    for h in range(hotels):
        level = 5000 * math.exp(dice.gauss(0, 0.5))
        stray = jumpy.get(f"h{h}", dice.uniform(0.10, 0.20))
        out[f"h{h}"] = {d: level * s * math.exp(dice.gauss(0, stray)) for d, s in season.items()}
    return out


@pytest.mark.parametrize("dates", [1, 2, 3, 5, 8])
def test_the_usual_range_holds_about_four_in_five_unseen_prices(dates: int) -> None:
    market, dice = _market(90), random.Random(2)
    seen = {
        h: dict(dice.sample(sorted(p.items()), dates if i % 3 == 0 else 15))
        for i, (h, p) in enumerate(market.items())
    }
    model = fit_prices(seen)
    inside = [
        usual.low <= price <= usual.high
        for h in list(market)[::3]
        for d, price in market[h].items()
        if d not in seen[h] and (usual := model.usual(h, d))
    ]
    # Aimed a little higher than 80%, since real prices also drift after they were seen.
    assert len(inside) > 3000 and 0.76 <= sum(inside) / len(inside) <= 0.90


def test_the_range_narrows_with_every_price() -> None:
    market = _market(60)
    seen = {
        h: dict(sorted(p.items())[i % 7 :: 120 // n][:n])
        for i, (h, p) in enumerate(market.items())
        for n in [i % 5 + 1 if i < 20 else 20]
    }
    model = fit_prices(seen)
    width = [model.spread[f"h{n - 1}"] for n in (1, 2, 3, 4)]  # these have 1 to 4 dates
    assert [model.dates[f"h{n - 1}"] for n in (1, 2, 3, 4)] == [1, 2, 3, 4]
    assert width == sorted(width, reverse=True)
    assert width[0] / width[3] == pytest.approx(math.sqrt(2 / 1.25))


def test_a_jumpy_hotel_gets_a_wider_range() -> None:
    model = fit_prices(_market(30, h0=0.03, h1=0.4))
    assert model.spread["h0"] < 0.1 < model.spread["h2"] < 0.25 < 0.3 < model.spread["h1"]
