from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from datetime import date, timedelta
from itertools import pairwise
from typing import Any

import pytest

from finder_fakes import CONFIG
from hotelwatch import sampling
from hotelwatch.config import load_finder_config
from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import SeasonModel
from hotelwatch.sampling import Job, Place

CFG = load_finder_config({**CONFIG, "far_days": 365})
TODAY = date(2027, 1, 1)
FLAT = SeasonModel(level={}, index={})
KEY = "g1-d7"


def _day(lead: int, today: date = TODAY) -> date:
    return today + timedelta(days=lead)


def _add(
    log: HotelLog, day: date, on: date, price: float | None = 40000, why: str = "scan"
) -> None:
    sites = {"A": price, "B": price * 1.01} if price else {}
    log.stays.setdefault(day.isoformat(), []).append(Check(f"{on}T04:00:00+00:00", sites, why))


def _log(
    prices: Mapping[int, float | None], age: int = 1, why: str = "scan", today: date = TODAY
) -> HotelLog:
    """Checks made ``age`` days ago for stays starting in so many days."""
    log = HotelLog()
    for lead, price in prices.items():
        _add(log, _day(lead, today), _day(-age, today), price, why)
    return log


def _place(
    logs: Mapping[str, HotelLog], today: date = TODAY, loc: str = "goa", panel=(), **kw: Any
) -> Place:
    hotels = [{"key": k, "panel": True} if k in panel else {"key": k} for k in logs]
    known = {k: log for k, log in logs.items() if log.stays or log.lengths}
    return Place(loc, hotels, known, today, **kw)


def _run(place: Place, jobs: list[Job], price: float | None = 40000) -> None:
    """Pretend today's checks were made."""
    logs = dict(place.logs)
    for j in jobs:
        log = logs.setdefault(j.key, HotelLog())
        check = Check(
            f"{place.today}T04:00:00+00:00", {"A": price, "B": price} if price else {}, j.why
        )
        if j.nights == CFG.nights:
            log.stays.setdefault(j.check_in.isoformat(), []).append(check)
        else:
            log.lengths.setdefault((j.check_in.isoformat(), j.nights), []).append(check)
    place.logs = logs


# -- the comparison group --------------------------------------------------------------------------


def test_fixed_stays_are_one_a_month_and_never_move() -> None:
    first = sampling.fixed_stays(KEY, TODAY, 365)
    assert [(d.year, d.month) for d in first[:12]] == [(2027, m) for m in range(1, 13)]
    phase = first[0].toordinal() % 16
    assert all(d.toordinal() % 16 == phase and d.day <= 16 for d in first)
    for n in range(1, 60):
        later = sampling.fixed_stays(KEY, _day(n), 365)
        assert {d for d in first if d > _day(n)} <= set(later)


def test_hotels_have_different_fixed_stays() -> None:
    days = {sampling.fixed_stays(f"g1-d{n}", TODAY, 365)[3] for n in range(200)}
    assert len(days) == 16


def test_a_stay_is_swept_every_fortnight() -> None:
    """Run a year day by day and look at how far ahead each stay was priced."""
    place = _place({KEY: HotelLog()}, panel=[KEY])
    leads: dict[date, list[int]] = {}
    for n in range(365):
        place = Place("goa", place.hotels, place.logs, _day(n))
        jobs = [j for j in sampling.fixed_jobs(CFG, [place], place.today) if j.why == "sweep"]
        assert len(jobs) <= 5
        for j in jobs:
            leads.setdefault(j.check_in, []).append((j.check_in - place.today).days)
        _run(place, jobs)
    settled = [v for d, v in leads.items() if date(2027, 3, 1) < d <= _day(364)]
    assert len(settled) == 10
    for v in settled:
        on_time = [x for x in v if x % 14 == 0]
        assert on_time == list(range(max(on_time), 0, -14))
        assert len(v) <= len(on_time) + 1  # a new hotel's stays may get a first check early


def test_missed_sweeps_are_caught_up_a_few_a_day() -> None:
    stays = sampling.fixed_stays(KEY, TODAY, 365)
    leads = [(d - TODAY).days for d in stays]
    log = _log(dict.fromkeys(leads, 40000), age=40, why="sweep")
    due, late = sampling.sweep_dates(CFG, KEY, log, TODAY)
    assert due == [d for d in stays if (d - TODAY).days % 14 == 0]
    assert len(late) == sampling.CATCH_UP
    # Those whose turn was missed most recently, but none that is about to have its next one.
    until = {d: (d - TODAY).days % 14 for d in stays if (d - TODAY).days > 14}
    assert [until[d] for d in late] == sorted(until.values(), reverse=True)[:2]
    recent = _log(dict.fromkeys(leads, 40000), age=15, why="sweep")
    assert sampling.sweep_dates(CFG, KEY, recent, TODAY) == (due, [])


def test_other_checks_do_not_stand_in_for_a_sweep() -> None:
    stays = sampling.fixed_stays(KEY, TODAY, 365)
    log = _log({(d - TODAY).days: 40000 for d in stays}, age=3, why="scan")
    assert len(sampling.sweep_dates(CFG, KEY, log, TODAY)[1]) == sampling.CATCH_UP


def test_catching_up_leaves_most_requests_to_the_others() -> None:
    logs = {f"g1-d{n}": HotelLog() for n in range(60)}
    jobs = sampling.fixed_jobs(CFG, [_place(logs, panel=logs)], TODAY)
    late = [j for j in jobs if j.why == "sweep" and (j.check_in - TODAY).days % 14]
    assert len(late) == CFG.requests_per_day * sampling.CATCH_UP_SHARE


def test_one_other_length_a_week_on_a_stay_priced_the_same_day() -> None:
    place = _place({KEY: HotelLog()}, panel=[KEY])
    lengths: list[tuple[int, Job]] = []
    for n in range(84):
        place = Place("goa", place.hotels, place.logs, _day(n))
        jobs = sampling.fixed_jobs(CFG, [place], place.today)
        standard = {j.check_in for j in jobs if j.nights == CFG.nights}
        for j in jobs:
            if j.why == "length":
                assert j.check_in in standard
                lengths.append((n, j))
        _run(place, jobs)
    assert 9 <= len(lengths) <= 13  # now and then no stay is due in the hotel's week
    assert Counter(j.nights for _, j in lengths).keys() == {2, 7}


def test_no_other_lengths_for_stays_without_a_price() -> None:
    today = next(
        d for d in map(_day, range(30)) if sampling.sweep_dates(CFG, KEY, HotelLog(), d)[0]
    )
    due = sampling.sweep_dates(CFG, KEY, HotelLog(), today)[0]
    empty = _log({(d - today).days: None for d in due}, age=14, why="sweep", today=today)
    assert sampling.length_job(CFG, "goa", KEY, HotelLog(), today, due)
    assert sampling.length_job(CFG, "goa", KEY, empty, today, due) is None


# -- rechecks and audits ---------------------------------------------------------------------------


def test_stays_on_the_page_are_rechecked_daily() -> None:
    logs = {"g1-d1": _log({30: 40000}), "g1-d2": _log({40: 40000})}
    shown = [
        ("g1-d1", _day(30).isoformat()),
        ("g1-d9", _day(30).isoformat()),  # not followed any more
        ("g1-d2", _day(0).isoformat()),  # begins today
        ("g1-d2", _day(40).isoformat()),
        ("g1-d2", _day(41).isoformat()),  # one more than is shown
    ]
    place = _place(logs, shown=shown[1:])
    jobs = [j for j in sampling.fixed_jobs(CFG, [place], TODAY) if j.why == "recheck"]
    assert [(j.key, j.check_in) for j in jobs] == [("g1-d2", _day(40))]
    place = _place(logs, shown=[shown[0], shown[0]])
    assert sum(j.why == "recheck" for j in sampling.fixed_jobs(CFG, [place], TODAY)) == 1
    _run(place, [Job("goa", "g1-d1", _day(30), 4, "recheck")])
    assert not [j for j in sampling.fixed_jobs(CFG, [place], TODAY) if j.why == "recheck"]


def test_audits_are_random_but_the_same_all_day() -> None:
    cfg = load_finder_config({**CONFIG, "audits_per_day": 400})
    places = [_place({f"g{p}-d{n}": HotelLog() for n in range(100)}, loc=f"p{p}") for p in range(3)]
    jobs = sampling.audit_jobs(cfg, places, TODAY)
    assert jobs == sampling.audit_jobs(cfg, places[::-1], TODAY)
    assert jobs != sampling.audit_jobs(cfg, places, _day(1))
    leads = [(j.check_in - TODAY).days for j in jobs]
    assert min(leads) >= 3 and max(leads) <= cfg.far_days
    assert 0.05 < sum(x > cfg.horizon_days for x in leads) / 400 < 0.16
    assert len({j.key for j in jobs}) > 200 and {j.place for j in jobs} == {"p0", "p1", "p2"}
    assert all(j.key.startswith(f"g{j.place[1]}-") for j in jobs)


def test_a_second_plan_on_one_day_leaves_out_what_was_checked() -> None:
    logs = {f"g1-d{n}": HotelLog() for n in range(20)}
    place = _place(logs, panel=[*logs][:5])
    jobs = sampling.fixed_jobs(CFG, [place], TODAY)
    assert {j.why for j in jobs} == {"sweep", "length", "audit"}
    _run(place, jobs)
    again = sampling.fixed_jobs(CFG, [place], TODAY)
    # Only more catching up is left.
    done = {(j.key, j.check_in, j.nights) for j in jobs}
    assert all(j.why == "sweep" for j in again)
    assert not done & {(j.key, j.check_in, j.nights) for j in again}


# -- whose turn it is ------------------------------------------------------------------------------


def _order(places: list[Place], today: date = TODAY) -> list[str]:
    return [t.key for t in sampling.scan_order(CFG, places, today)]


def test_new_hotels_come_first_and_places_take_turns() -> None:
    big = _place({f"big{n}": HotelLog() for n in range(5)}, loc="big")
    small = _place(
        {"small0": HotelLog(), "known": _log({20: 40000}, age=5), "small2": HotelLog()}, loc="small"
    )
    assert _order([big, small]) == [
        "big0", "small0", "big1", "big2", "small2", "big3", "big4", "known",
    ]  # fmt: skip


def _full(n: int, age: int, price: float = 40000) -> HotelLog:
    return _log({20 + 5 * i: price for i in range(n)}, age=age)


def test_who_is_asked_next() -> None:
    logs = {
        "old": _full(9, age=6),
        "older": _full(9, age=9),
        "recent": _full(9, age=2),
        "few": _full(4, age=1),
        "fewer": _full(1, age=1),
        "today": _full(1, age=0),
        "stale": _full(9, age=15),
    }
    assert _order([_place(logs)]) == ["stale", "fewer", "few", "older", "old"]


def test_a_price_that_looks_low_is_followed_up() -> None:
    logs = {f"h{n}": _full(9, age=1) for n in range(6)}
    low = _full(6, age=2)
    _add(low, _day(60), _day(-1), 28000)
    many = _full(9, age=2)
    _add(many, _day(65), _day(-1), 28000)  # enough prices to judge it by already
    place = _place({**logs, "few": _full(3, age=9), "low": low, "many": many})
    assert _order([place]) == ["low", "few"]


def test_dear_hotels_are_asked_every_45_days() -> None:
    dear = _full(2, age=44, price=4 * 30000)
    assert _order([_place({"dear": dear, "once": _full(1, age=9, price=4 * 30000)})]) == ["once"]
    # When that finds nothing, it is asked again before its prices are too old to count.
    empty = _full(2, age=47, price=4 * 30000)
    _add(empty, _day(70), _day(-2), None)
    assert _order([_place({"dear": empty})]) == ["dear"]
    assert _order([_place({"dear": empty}, _day(-1))], _day(-1)) == []
    # The first stays are past by the next turn, but still say what the hotel costs.
    later = _day(1)
    assert _order([_place({"dear": dear, "few": _full(2, age=9)}, later)], later) == ["dear", "few"]


def test_hotels_without_prices_are_asked_less_and_less() -> None:
    def empty(n: int, age: int) -> HotelLog:
        return _log(dict.fromkeys(range(20, 20 + n), None), age=age)

    assert _order([_place({"two": empty(2, 1), "three": empty(3, 44)})]) == ["two"]
    assert _order([_place({"three": empty(3, 45)})]) == ["three"]
    # One that did have prices once is tried a little more often.
    closed = empty(4, 15)
    _add(closed, _day(50), _day(-70))
    assert _order([_place({"closed": closed})]) == []
    assert _order([_place({"closed": closed}, _day(1))], _day(1)) == ["closed"]


def test_fixed_checks_do_not_use_up_a_hotels_turn() -> None:
    shown = _full(9, age=6)
    _add(shown, _day(20), _day(-1), why="recheck")
    member = _full(9, age=6)
    _add(member, _day(33), _day(-1), why="sweep")
    assert _order([_place({"shown": shown, "member": member}, panel=["member"])]) == [
        "shown", "member",
    ]  # fmt: skip


# -- which date ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("hotels", "step"), [(0, 16), (62, 16), (145, 16), (153, 8), (200, 8), (463, 4), (700, 2)]
)
def test_bigger_places_share_more_dates(hotels: int, step: int) -> None:
    assert sampling.shared_step(hotels) == step


def test_shared_dates_stay_shared() -> None:
    dates = sampling.shared_dates(200, TODAY, 365)
    near = [d for d in dates if d <= _day(180)]
    far = [d for d in dates if d > _day(180)]
    assert {(b - a).days for a, b in pairwise(near)} == {8}
    assert {(b - a).days for a, b in pairwise(far)} == {16}
    later = sampling.shared_dates(200, _day(40), 365)
    assert {d for d in dates if d >= _day(43)} <= set(later)
    assert set(near) <= set(sampling.shared_dates(400, TODAY, 365))


def _scan(places: list[Place], limit: int = 10**6, today: date = TODAY) -> list[Job]:
    return sampling.scan_jobs(CFG, sampling.scan_order(CFG, places, today), today, [], limit)


def test_first_checks_are_spread_evenly_over_near_shared_dates() -> None:
    place = _place({f"g1-d{n}": HotelLog() for n in range(200)})
    jobs = _scan([place])
    assert len(jobs) == 200 == len({j.key for j in jobs})
    count = Counter(j.check_in for j in jobs)
    shared = [d for d in sampling.shared_dates(200, TODAY, 365) if _day(21) <= d <= _day(90)]
    assert sorted(count) == shared
    assert max(count.values()) - min(count.values()) <= 1
    # The second check goes to another date.
    _run(place, jobs)
    second = _scan([_place(place.logs, _day(1))], today=_day(1))
    assert {(j.key, j.check_in) for j in jobs}.isdisjoint({(j.key, j.check_in) for j in second})


def test_later_checks_mix_shared_cheap_and_random_dates() -> None:
    hows = Counter(sampling._how(f"g1-d{n}", TODAY, 5) for n in range(4000))
    assert hows["shared"] / 4000 == pytest.approx(0.60, abs=0.03)
    assert hows["cheap"] / 4000 == pytest.approx(0.25, abs=0.03)
    assert hows["random"] / 4000 == pytest.approx(0.15, abs=0.03)
    assert sampling._how(KEY, TODAY, 1) == "first"
    logs = {f"g1-d{n}": _full(9, age=5) for n in range(300)}
    jobs = _scan([_place(logs)])
    leads = [(j.check_in - TODAY).days for j in jobs]
    assert min(leads) >= 3 and max(leads) <= CFG.far_days
    shared = set(sampling.shared_dates(300, TODAY, 365))
    assert 0.55 < sum(j.check_in in shared for j in jobs) / len(jobs) < 0.85
    assert sum(x > 180 for x in leads) > 30
    # The same plan again later that day.
    assert jobs == _scan([_place(logs)])


def test_a_date_is_left_alone_for_a_fortnight() -> None:
    shared = sampling.shared_dates(1, TODAY, 365)
    log = _log({(d - TODAY).days: 40000 for d in shared[1:]}, age=13)
    place = _place({KEY: log})
    dates = sampling._Dates(CFG, place, set())
    assert dates.pick(KEY, "shared") == shared[0]
    assert sampling._Dates(CFG, place, {(KEY, shared[0])}).pick(KEY, "shared") is None
    for n in range(40):
        today = _day(n)
        day = sampling._Dates(CFG, Place("goa", [], {KEY: log}, today), set()).pick(KEY, "random")
        last = log.latest(day.isoformat())
        assert last is None or last.age(today) >= 14


def test_dates_with_the_fewest_hotels_go_first() -> None:
    shared = sampling.shared_dates(90, TODAY, 365)
    covered = {(d - TODAY).days: 40000 for d in shared if d != shared[5]}
    logs = {f"g1-d{n}": _log(covered, age=20) for n in range(30)}
    logs |= {f"g2-d{n}": _full(2, age=3) for n in range(60)}
    dates = sampling._Dates(CFG, _place(logs), set())
    picks = Counter(dates.pick(f"g2-d{n}", "shared") for n in range(60))
    # The date that lacks prices gets most, but not all of a day's checks.
    assert picks.most_common(1)[0][0] == shared[5] and 15 <= picks[shared[5]] <= 30
    # Asked, but so long ago that the prices don't count any more: all dates are equal again.
    logs = {k: _log(covered, age=61) for k in logs}
    dates = sampling._Dates(CFG, _place(logs), set())
    picks = Counter(dates.pick(k, "shared") for k in logs)
    assert max(picks.values()) - min(picks.values()) <= 4 and len(picks) == len(shared)


def test_the_scan_stops_at_its_limit() -> None:
    place = _place({f"g1-d{n}": HotelLog() for n in range(50)})
    assert [j.key for j in _scan([place], 7)] == [f"g1-d{n}" for n in range(7)]
    assert _scan([place], 0) == []


def test_cheap_looking_dates_follow_the_season_and_the_hints() -> None:
    days = [_day(n) for n in range(1, 121)]
    index = {d.isoformat(): 0.8 if d.month == 3 else 1.0 for d in days}
    season = SeasonModel(level={}, index=index)
    first = sampling.promising_dates(CFG, HotelLog(), TODAY, season, {}, 1)[0]
    assert first == date(2027, 3, 1)
    dear = {f"2027-03-{n:02d}": 2 for n in range(1, 31)} | {
        f"2027-03-{n}": 0 for n in range(20, 24)
    }
    assert sampling.promising_dates(CFG, HotelLog(), TODAY, season, dear, 1) == [date(2027, 3, 20)]
    # Priced within the last fortnight: look elsewhere.
    log = _log({(first - TODAY).days: 100})
    assert sampling.promising_dates(CFG, log, TODAY, season, {}, 1) == [date(2027, 3, 2)]


def test_cheap_looking_dates_come_from_each_month_in_turn() -> None:
    index = {_day(n).isoformat(): 1.0 + n / 1000 for n in range(1, 160)}
    season = SeasonModel(level={}, index=index)

    def month(turn: int) -> int:
        return sampling.promising_dates(CFG, HotelLog(), TODAY, season, {}, 1, turn)[0].month

    assert [month(n) for n in (1, 3, 5, 7)] == [1, 2, 3, 4]
    assert {month(n) for n in (0, 2, 4)} == {1}  # the cheapest of all
    # Hotels asked on one day don't all look at the same month.
    place = _place({f"g1-d{n}": _full(9, age=20) for n in range(40)})
    place.season = season
    dates = sampling._Dates(CFG, place, set())
    assert {dates.pick(k, "cheap").month for k in place.logs} == {1, 2, 3, 4, 5}


def test_without_a_guide_a_cheap_date_becomes_a_shared_one() -> None:
    assert sampling.promising_dates(CFG, HotelLog(), TODAY, FLAT, {}, 3) == []
    day = sampling._Dates(CFG, _place({KEY: _full(1, age=20)}), set()).pick(KEY, "cheap")
    assert day in sampling.shared_dates(1, TODAY, 365)


def test_hints_are_read_where_they_are_about_to_be_used() -> None:
    logs = {f"g1-d{n}": _full(9, age=5) for n in range(80)}

    def pack(age: int) -> dict[str, Any]:
        return {"seen": _day(-age).isoformat(), "from": _day(-age).isoformat(), "levels": ""}

    plain = _place(logs)
    turns = sampling.scan_order(CFG, [plain], TODAY)
    cheap = [t.key for t in turns if t.how == "cheap"]
    assert 10 <= len(cheap) <= 30
    hints = {cheap[0]: pack(3), cheap[1]: pack(10), cheap[2]: pack(30)}
    turns = sampling.scan_order(CFG, [_place(logs, hints=hints)], TODAY)
    wanted = [t.key for t in sampling.hints_wanted(turns, TODAY, 100)]
    assert wanted == [*cheap[3:], cheap[2], cheap[1]]  # none yet, then the oldest; one is new
    assert [t.key for t in sampling.hints_wanted(turns, TODAY, 2)] == cheap[3:5]
    assert sampling.hints_wanted(turns, TODAY, -1) == []
