from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

import pytest

from finder_fakes import CONFIG
from hotelwatch import sampling
from hotelwatch.config import load_finder_config
from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import SeasonModel

CFG = load_finder_config(CONFIG)
TODAY = date(2027, 1, 1)
FLAT = SeasonModel(level={}, index={})


def _log(prices: dict[int, float | None], age: int = 1, today: date = TODAY) -> HotelLog:
    """Checks made ``age`` days ago for stays starting in so many days."""
    seen = f"{today - timedelta(days=age)}T04:00:00+00:00"
    return HotelLog(
        stays={
            (today + timedelta(days=lead)).isoformat(): [
                Check(seen, {"A": p, "B": p * 1.01} if p else {})
            ]
            for lead, p in prices.items()
        }
    )


def test_hotels_share_out_the_dates() -> None:
    keys = [f"g1-d{n}" for n in range(200)]
    near = Counter(
        d for k in keys for d in sampling.scheduled_dates(k, TODAY, CFG) if d <= CFG.last_day(TODAY)
    )
    assert len(near) == CFG.horizon_days  # every date is some hotel's
    assert min(near.values()) >= 5


def test_a_date_stays_scheduled_as_it_gets_closer() -> None:
    first = set(sampling.scheduled_dates("g1-d7", TODAY, CFG))
    later = set(sampling.scheduled_dates("g1-d7", TODAY + timedelta(days=60), CFG))
    still_ahead = {d for d in first if d > TODAY + timedelta(days=60)}
    assert still_ahead and still_ahead <= later


def test_a_stay_is_checked_at_fixed_distances() -> None:
    """Run the schedule day by day and record how far ahead one stay was priced."""
    key, log = "g1-d7", HotelLog()
    stay = sampling.scheduled_dates(key, TODAY, CFG)[-1]
    leads = []
    for n in range((stay - TODAY).days):
        today = TODAY + timedelta(days=n)
        for job in sampling.plan_hotel(CFG, key, log, today, FLAT, {}):
            log.stays.setdefault(job.check_in.isoformat(), []).append(
                Check(f"{today}T04:00:00+00:00", {"A": 100.0, "B": 100.0}, job.why)
            )
            if job.check_in == stay and job.why == "sweep":
                leads.append((stay - today).days)
    fixed = [280, 252, 224, 196, 168, 140, 112, 98, 84, 70, 56, 49, 42, 35, 28, 21, 14, 7]
    assert [x for x in leads if x in fixed] == [x for x in fixed if x <= (stay - TODAY).days]
    # One extra when the hotel was added, one when the stay came inside the horizon.
    assert len(leads) <= len(fixed) + 2


def test_missed_checks_are_caught_up() -> None:
    key = "g1-d7"
    stay = next(d for d in sampling.scheduled_dates(key, TODAY, CFG) if (d - TODAY).days % 7 == 3)
    lead = (stay - TODAY).days
    assert stay not in sampling._due(CFG, key, _log({lead: 100}, age=5), TODAY)
    dates = sampling.scheduled_dates(key, TODAY, CFG)
    log = _log(dict.fromkeys([(d - TODAY).days for d in dates], 100))
    log.stays[stay.isoformat()] = _log({lead: 100}, age=30).stays[stay.isoformat()]
    assert stay in sampling._due(CFG, key, log, TODAY)


def test_a_long_break_is_caught_up_over_days() -> None:
    key = "g1-d7"
    dates = sampling.scheduled_dates(key, TODAY, CFG)
    leads = [(d - TODAY).days for d in dates]
    due = sampling._due(CFG, key, _log(dict.fromkeys(leads, 100), age=60), TODAY)
    on_time = [n for n in leads if n % sampling.interval(n, CFG.horizon_days) == 0]
    late = [n for n in leads if n not in on_time]
    assert sorted((d - TODAY).days for d in due) == sorted(on_time + late[: sampling.CATCH_UP])


def test_a_new_hotel_fills_far_dates_gradually() -> None:
    due = sampling._due(CFG, "g1-d7", HotelLog(), TODAY)
    far = [d for d in due if d > CFG.last_day(TODAY)]
    assert len(due) - len(far) == 15
    assert len(far) <= sampling.FAR_CATCH_UP + 2


def test_cheapest_dates_prefer_prices_two_sites_back() -> None:
    log = _log({10: 100, 20: 90, 30: None, 200: 10})
    lone = (TODAY + timedelta(days=40)).isoformat()
    log.stays[lone] = [Check(f"{TODAY}T00:00:00+00:00", {"A": 50})]
    days = sampling.cheapest_dates(CFG, log, TODAY, 5)
    assert [(d - TODAY).days for d in days] == [20, 10, 40]  # nothing past the horizon


def test_old_prices_are_not_rechecked_as_cheapest() -> None:
    assert sampling.cheapest_dates(CFG, _log({10: 100}, age=16), TODAY, 1) == []


def test_exploring_follows_the_season_and_the_hints() -> None:
    days = [TODAY + timedelta(days=n) for n in range(1, 121)]
    index = {d.isoformat(): 0.8 if d.month == 3 else 1.0 for d in days}
    season = SeasonModel(level={}, index=index)
    today = TODAY if TODAY.toordinal() % 2 == 0 else TODAY + timedelta(days=1)  # any month
    first = sampling.promising_dates(CFG, HotelLog(), today, season, {}, 1)[0]
    assert first == date(2027, 3, 1)
    dear = {f"2027-03-{n:02d}": 2 for n in range(1, 31)} | {
        f"2027-03-{n}": 0 for n in range(20, 24)
    }
    assert sampling.promising_dates(CFG, HotelLog(), today, season, dear, 1) == [date(2027, 3, 20)]
    # Priced within the last fortnight: look elsewhere.
    lead = (first - today).days
    log = _log({lead: 100}, today=today)
    assert sampling.promising_dates(CFG, log, today, season, {}, 1) == [date(2027, 3, 2)]


def test_exploring_takes_months_in_turn() -> None:
    index = {(TODAY + timedelta(days=n)).isoformat(): 1.0 for n in range(1, 160)}
    season = SeasonModel(level={}, index=index)
    months = {
        sampling.promising_dates(CFG, HotelLog(), TODAY + timedelta(days=n), season, {}, 1)[0].month
        for n in range(12)
        if (TODAY + timedelta(days=n)).toordinal() % 2
    }
    assert len(months) >= 4


def test_nothing_to_explore_without_a_guide() -> None:
    assert sampling.promising_dates(CFG, HotelLog(), TODAY, FLAT, {}, 3) == []


def test_other_lengths_once_a_week_on_the_cheapest_date() -> None:
    log = _log({10: 100, 20: 90})
    lengths = [
        j
        for n in range(7)
        for j in sampling.plan_hotel(CFG, "g1-d7", log, TODAY + timedelta(days=n), FLAT, {})
        if j.why == "length"
    ]
    assert sorted(j.nights for j in lengths) == [2, 7]
    assert {j.check_in for j in lengths} == {TODAY + timedelta(days=20)}


def test_daily_load_per_hotel_is_small() -> None:
    """After the first fill, about four and a half requests per hotel and day."""
    total = 0
    season = SeasonModel(
        level={}, index={(TODAY + timedelta(days=n)).isoformat(): 1.0 for n in range(500)}
    )
    logs = {f"g1-d{n}": HotelLog() for n in range(12)}
    for day in range(60):
        today = TODAY + timedelta(days=day)
        for key, log in logs.items():
            jobs = sampling.plan_hotel(CFG, key, log, today, season, {})
            assert len({(j.check_in, j.nights) for j in jobs}) == len(jobs)
            for j in jobs:
                if j.nights == CFG.nights:
                    log.stays.setdefault(j.check_in.isoformat(), []).append(
                        Check(f"{today}T04:00:00+00:00", {"A": 100.0, "B": 100.0}, j.why)
                    )
            if day >= 32:
                total += len(jobs)
    assert total / 28 / len(logs) == pytest.approx(4.4, abs=0.5)
