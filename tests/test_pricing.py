from __future__ import annotations

from datetime import date, timedelta

import pytest

from hotelwatch.pricing import few_sites, firm_price, fit_season, like_for_like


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
