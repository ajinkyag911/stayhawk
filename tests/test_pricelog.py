from __future__ import annotations

from datetime import date, timedelta

import pytest

from hotelwatch.pricelog import Check, HotelLog, recent_prices, season_of

TODAY = date(2027, 1, 20)


def _check(days_ago: int, price: float | None, why: str = "scan") -> Check:
    seen = f"{TODAY - timedelta(days=days_ago)}T04:00:00+00:00"
    return Check(seen, {"A": price, "B": price * 1.01} if price else {}, why)


def _stay(ahead: int) -> str:
    return (TODAY + timedelta(days=ahead)).isoformat()


def test_the_usual_price_rests_on_each_dates_latest_price() -> None:
    log = HotelLog(
        stays={
            _stay(30): [_check(50, 100), _check(20, 120)],
            _stay(40): [_check(60, 200)],  # the last day that counts
            _stay(50): [_check(61, 300)],
            _stay(60): [_check(61, 400), _check(5, None)],  # sold out, and the price too old
            _stay(70): [_check(40, 500), _check(5, None)],  # sold out, but it had a price
            _stay(80): [_check(5, None)],
        }
    )
    assert log.recent_prices(TODAY) == {_stay(30): 120, _stay(40): 200, _stay(70): 500}


def test_a_stay_that_has_passed_still_says_what_the_hotel_costs() -> None:
    """A dear hotel is asked twice and then left alone for two months."""
    log = HotelLog(stays={_stay(-9): [_check(50, 90000)], _stay(-30): [_check(50, 100000)]})
    assert log.recent_prices(TODAY) == {_stay(-9): 90000, _stay(-30): 100000}
    assert log.fresh(TODAY, 120) == {}  # but it is nothing to book


def test_seen_prices_have_to_be_fresh() -> None:
    log = HotelLog(
        stays={
            _stay(0): [_check(1, 100)],
            _stay(1): [_check(15, 100)],
            _stay(120): [_check(16, 100)],
            _stay(121): [_check(35, 100)],
            _stay(130): [_check(36, 100)],
            _stay(140): [_check(2, 100), _check(1, None)],
        }
    )
    fresh = log.fresh(TODAY, 120)
    assert list(fresh) == [_stay(1), _stay(121), _stay(140)]
    assert fresh[_stay(140)].quote is None  # sold out is news too


def test_a_place_with_a_few_prices_a_hotel_gets_a_season() -> None:
    """Forty hotels with seven prices each, on dates of their own, as the scan leaves them."""
    logs = {}
    for h in range(40):
        stays = {}
        for n in range(7):
            ahead = 1 + (h * 7 + n * 17) % 118
            peak = 1.5 if ahead <= 30 else 1.0
            stays[_stay(ahead)] = [_check(n * 8, 4000 * (1 + h / 10) * peak)]
        logs[f"h{h}"] = HotelLog(stays)
    logs["silent"] = HotelLog(stays={_stay(9): [_check(1, None)]})
    assert recent_prices(logs, TODAY)["silent"] == {}
    season = season_of(logs, TODAY)
    assert season.level.keys() == logs.keys() - {"silent"}
    assert season.expected("h10", _stay(15)) == pytest.approx(12000, rel=0.02)
    assert season.expected("h10", _stay(80)) == pytest.approx(8000, rel=0.02)
