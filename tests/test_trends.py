from __future__ import annotations

from datetime import date, timedelta
from itertools import pairwise

import pytest

from hotelwatch import trends
from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import PriceModel, SeasonModel, fit_prices, quantile

TODAY = date(2027, 1, 20)


def _check(days_ago: int, price: float | None, why: str = "sweep") -> Check:
    seen = f"{TODAY - timedelta(days=days_ago)}T04:00:00+00:00"
    return Check(seen, {"A": price, "B": price * 1.01} if price else {}, why)


def _stay(lead: int) -> str:
    return (TODAY + timedelta(days=lead)).isoformat()


def _town(n: int = 8, dates: int = 12, ago: int = 7, **moves: float) -> dict[str, HotelLog]:
    """Hotels priced a while ago and today; ``moves`` changes today's price of hotel h<i>."""
    town = {}
    for i in range(n):
        base = 10000 + 1000 * i
        move = moves.get(f"h{i}", 1.0)
        town[f"h{i}"] = HotelLog(
            stays={
                _stay(30 + 3 * d): [
                    _check(ago, base * (1 + 0.01 * (d % 3))),
                    _check(0, base * (1 + 0.01 * (d % 3)) * move),
                ]
                for d in range(dates)
            }
        )
    return town


def _model(town):
    return fit_prices(
        {k: {d: c[-1].quote.total for d, c in log.stays.items()} for k, log in town.items()}
    )


def test_usual_range_covers_most_prices() -> None:
    town = _town()
    for i, log in enumerate(town.values()):  # give prices some scatter
        for n, checks in enumerate(log.stays.values()):
            price = checks[-1].quote.total * (1 + 0.05 * ((i * 7 + n * 5) % 9 - 4) / 4)
            checks[-1] = _check(0, price)
    model = _model(town)
    usual = model.usual("h0", _stay(30))
    assert usual.low < usual.expected < usual.high
    inside = [
        u.low <= c[-1].quote.total <= u.high
        for k, log in town.items()
        for d, c in log.stays.items()
        if (u := model.usual(k, d))
    ]
    assert sum(inside) / len(inside) >= 0.8
    assert model.usual("nobody", _stay(30)) is None


def test_no_range_from_a_handful_of_prices() -> None:
    model = _model(_town(n=2, dates=5))
    assert model.usual("h0", _stay(30)) is None


def test_quantile() -> None:
    assert [quantile([3, 1, 2], q) for q in (0, 0.5, 0.75, 1)] == [1, 2, 2.5, 3]


def test_recent_change_counts_each_hotel_once() -> None:
    change = trends.recent_change(_town(ago=14, h0=0.5, h1=0.9), TODAY, 14)
    assert change["pct"] == 0.0 and change["hotels"] == 8 and change["stays"] == 96
    assert change["down"] == 25 and change["up"] == 0
    assert trends.recent_change(_town(n=4, ago=14), TODAY, 14) is None  # too few hotels to say
    assert trends.recent_change(_town(ago=14), TODAY, 28) is None  # no checks that far back
    assert trends.recent_change(_town(), TODAY, 14) is None  # a week is not a fortnight


def test_recent_change_takes_each_stay_at_its_last_turn() -> None:
    """A stay in the comparison group has its turn once a fortnight, on a day of its own."""
    town = {
        f"h{i}": HotelLog(
            stays={
                _stay(40 + d): [_check(d + 28, 100), _check(d + 14, 120), _check(d, 90)]
                for d in range(15)
            }
        )
        for i in range(12)
    }
    change = trends.recent_change(town, TODAY, 14)
    assert (change["stays"], change["pct"]) == (12 * 15, -25.0)
    assert trends.recent_change(town, TODAY, 28)["pct"] == -10.0
    # Another check since then, for whatever reason, doesn't take a stay out of the count.
    for log in town.values():
        for checks in log.stays.values():
            checks.append(_check(0, 50, "recheck"))
    assert trends.recent_change(town, TODAY, 14) == change


def test_changes_never_start_from_a_cheap_pick() -> None:
    town = _town(ago=14)
    assert trends.recent_change(town, TODAY, 14) and trends.weekly_index(town)
    for log in town.values():
        for day, (a, b) in log.stays.items():
            log.stays[day] = [Check(a.seen, a.sites, "recheck"), b]
    assert trends.recent_change(town, TODAY, 14) is None
    assert trends.weekly_index(town) == []


def _index(checks: list[Check], stays: int = 5) -> list[float]:
    """The weekly index of six hotels that all have these checks."""
    town = {f"h{i}": HotelLog({_stay(60 + d): checks for d in range(stays)}) for i in range(6)}
    index = trends.weekly_index(town)
    assert all(date.fromisoformat(x["week"]).weekday() == 0 for x in index)
    return [x["index"] for x in index]


def test_weekly_index_chains_the_same_stays() -> None:
    weekly = [_check(14, 100), _check(7, 110), _check(0, 99)]
    assert _index(weekly) == [100.0, 110.0, 99.0]
    assert _index(weekly, stays=4) == []  # too few to say anything about a week


def test_a_fortnights_change_is_spread_over_two_weeks() -> None:
    assert _index([_check(28, 100), _check(14, 121), _check(0, 121)]) == [
        100.0, 110.0, 121.0, 121.0, 121.0,
    ]  # fmt: skip
    # Sold out at its turn in between, so the next price is four weeks later.
    gone = [_check(28, 100), _check(14, None), _check(0, 146.41)]
    assert _index(gone) == [100.0, 110.0, 121.0, 133.1, 146.4]


def test_the_index_does_not_jump_when_the_schedule_changes() -> None:
    """Weekly checks of every hotel until some day, then fortnightly ones of a dozen, while prices
    go up by 1% a week all along."""

    def price(ago: int) -> float:
        return 10000 * 1.01 ** (-ago / 7)

    town = {}
    for i in range(30):
        stays = {}
        for d in range(8):
            ahead = 60 + 7 * d
            old = [_check(n, price(n)) for n in range(42 + d % 7, 92, 7)][::-1]
            new = [_check(n, price(n)) for n in range(d % 14, 42, 14)][::-1] if i < 12 else []
            stays[_stay(ahead)] = old + new
        town[f"h{i}"] = HotelLog(stays)
    values = [x["index"] for x in trends.weekly_index(town)]
    assert len(values) >= 12
    steps = [b / a for a, b in pairwise(values[1:])]
    assert all(step == pytest.approx(1.01, abs=0.002) for step in steps)
    assert trends.recent_change(town, TODAY, 14)["pct"] == pytest.approx(2.0, abs=0.05)
    assert trends.recent_change(town, TODAY, 28)["pct"] == pytest.approx(4.1, abs=0.05)


def _by_lead(town: dict[str, HotelLog]) -> dict[tuple[int, int], dict]:
    return {(b["from"], b["to"]): b for b in trends.by_lead([trends.lead_moves(town)])}


def test_by_lead_needs_many_hotels() -> None:
    town = _town(n=40, ago=14, **{f"h{i}": 0.9 for i in range(10)})
    bands = _by_lead(town)
    assert bands.keys() == {(29, 56), (57, 120)}
    assert bands[(29, 56)]["down"] == 25 and bands[(29, 56)]["up"] == 0
    assert _by_lead(_town(n=40)) == {}  # a week apart is not how stays are checked
    assert _by_lead(_town(n=20, ago=14)) == {}
    # Places are counted together.
    halves = [trends.lead_moves(_town(n=20, ago=14)), trends.lead_moves(
        {f"x{k}": v for k, v in _town(n=20, ago=14).items()})]  # fmt: skip
    assert {b["hotels"] for b in trends.by_lead(halves)} == {40}


def test_lead_is_counted_from_the_earlier_check() -> None:
    town = {
        f"h{i}": HotelLog(stays={_stay(14): [_check(14, 100), _check(0, 90)]}) for i in range(30)
    }
    [band] = _by_lead(town).values()
    assert (band["from"], band["to"], band["days"]) == (15, 28, 14)
    assert (band["down"], band["pairs"], band["hotels"]) == (100, 30, 30)


def test_drops_are_real_and_one_per_hotel() -> None:
    town = _town()
    day = _stay(30)
    town["h0"].stays[day] = [_check(7, 10000), _check(0, 8000)]
    town["h0"].stays[_stay(33)] = [_check(7, 10000), _check(0, 8800)]  # smaller: not listed
    # Back to normal after a spike, dearer than usual, one site only, and too long ago.
    town["h1"].stays[day] = [_check(14, 11000), _check(9, 11000), _check(7, 20000), _check(0, 9900)]
    town["h2"].stays[day] = [_check(7, 30000), _check(0, 20000)]
    lone = Check(_check(0, 1).seen, {"A": 5000})
    town["h3"].stays[day] = [_check(7, 13000), lone]
    town["h4"].stays[day] = [_check(40, 14000), _check(0, 9000)]
    drops = trends.find_drops(town, _model(town), TODAY, 120)
    assert [d.key for d in drops] == ["h0", "h1"]
    assert (drops[0].check_in, drops[0].pct, drops[0].before) == (day, 20.0, 10000)
    assert drops[1].pct == 10.0  # against its typical price, not the spike


def test_a_price_only_a_few_sites_have_is_not_a_drop() -> None:
    town, day = _town(), _stay(30)
    others = {"C": 13000, "D": 13200, "E": 13400}
    before, now = _check(7, 10000), _check(0, 8000)
    town["h0"].stays[day] = [
        Check(before.seen, {**before.sites, **others}),
        Check(now.seen, {**now.sites, **others}),
    ]
    assert trends.find_drops(town, _model(town), TODAY, 120) == []


def test_a_drop_stays_listed_when_the_new_price_is_checked_again() -> None:
    town, day = _town(), _stay(30)
    history = [_check(9, 10000), _check(3, 8000), _check(2, 8000, "recheck")]
    town["h0"].stays[day] = [*history, _check(0, 8000, "recheck")]
    drops = trends.find_drops(town, _model(town), TODAY, 120)
    assert [(d.key, d.pct, d.before) for d in drops] == [("h0", 20.0, 10000)]
    # A gap in the checks doesn't hide a fall seen since.
    town["h0"].stays[day] = [_check(30, 10000), _check(3, 10000), _check(0, 8000)]
    assert [d.pct for d in trends.find_drops(town, _model(town), TODAY, 120)] == [20.0]
    # Two checks days apart are all there is of a new stay.
    town["h0"].stays[day] = [_check(1, 10000), _check(0, 8000)]
    assert [d.pct for d in trends.find_drops(town, _model(town), TODAY, 120)] == [20.0]


def test_any_two_checks_of_a_stay_can_show_a_drop() -> None:
    town, day = _town(), _stay(30)
    for first, last in (("scan", "recheck"), ("audit", "scan"), ("sweep", "audit")):
        town["h0"].stays[day] = [_check(14, 10000, first), _check(0, 8000, last)]
        [drop] = trends.find_drops(town, _model(town), TODAY, 120)
        assert (drop.key, drop.pct, drop.before) == ("h0", 20.0, 10000)
    # An empty reply in between is no price to compare with.
    town["h0"].stays[day].insert(1, _check(7, None, "scan"))
    assert [d.pct for d in trends.find_drops(town, _model(town), TODAY, 120)] == [20.0]


def test_event_effects() -> None:
    levels = {_stay(n): 1.5 if 10 <= n <= 14 else 1.0 for n in range(1, 40)}
    events = [
        {"name": "Fair", "start": _stay(12), "end": _stay(14), "countries": ["TH"], "places": []},
        {"name": "Local", "start": _stay(30), "end": _stay(30), "places": ["phuket"]},
        {"name": "Elsewhere", "start": _stay(12), "end": _stay(14), "countries": ["JP"]},
        {"name": "Far off", "start": _stay(90), "end": _stay(91), "countries": ["TH"]},
    ]
    found = trends.event_effects(events, "TH", "phuket", levels)
    assert [(e["name"], e["level"]) for e in found] == [("Fair", 1.5), ("Local", 1.0)]


def test_months_need_a_week_of_dates() -> None:
    levels = {f"2027-02-{d:02d}": 1.0 + d / 100 for d in range(1, 15)} | {"2027-03-01": 2.0}
    assert trends.by_month(levels) == {"2027-02": 1.075}


def test_length_factors_leave_out_the_season() -> None:
    """Seven nights from a cheap date run into dearer ones; that is not a dearer rate."""
    levels = {_stay(n): 1.0 if n < 34 else 1.5 for n in range(20, 50)}
    # A usual night is 1000, and 1500 later on: 4 nights 4000, 7 nights 4000 + 3 x 1500.
    model = PriceModel(SeasonModel(level={f"h{i}": 4000.0 for i in range(10)}, index={}), {}, -1, 1)

    def town(n: int) -> dict[str, HotelLog]:
        return {
            f"h{i}": HotelLog(
                stays={_stay(30): [_check(0, 4000)]},
                lengths={(_stay(30), 7): [_check(0, 7650)], (_stay(30), 2): [_check(5, 1)]},
            )
            for i in range(n)
        }

    assert trends.length_factors(town(10), model, levels, 4) == {7: pytest.approx(0.9)}
    assert trends.length_factors(town(9), model, levels, 4) == {}
    assert trends.length_factors(town(10), model, {}, 4) == {}  # no level for the later nights
