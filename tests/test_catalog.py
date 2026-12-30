from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any

from finder_fakes import CONFIG, FakeXotelo, listing
from hotelwatch import catalog
from hotelwatch.config import FinderConfig, load_finder_config
from hotelwatch.pricelog import Check, HotelLog

TODAY = date(2026, 11, 14)


def _cfg(**kw: Any) -> FinderConfig:
    return load_finder_config({**CONFIG, "max_stretch_hotels": 3, **kw})


def _build(cfg: FinderConfig, fake: FakeXotelo, today: date = TODAY, **kw: Any) -> dict[str, Any]:
    return catalog.build_catalog(
        cfg, cfg.location("goa"), fetch=fake, today=today, spacing=0, sleep=lambda s: None, **kw
    )


def _ranked(prices: list[float | None]) -> FakeXotelo:
    """Hotels 100, 101, … with these nightly prices, best rated first."""
    return FakeXotelo(
        {100 + i: p for i, p in enumerate(prices)},
        [listing(100 + i, 4.9 - i * 0.01, 1000) for i in range(len(prices))],
    )


def _numbers(cat: dict[str, Any]) -> set[int]:
    return {int(h["key"].split("-d")[1]) for h in cat["hotels"]}


def _log(nightly: float | None, n: int = 10, today: date = TODAY) -> HotelLog:
    seen = f"{today}T00:00:00+00:00"
    sites = {"A": nightly * 4, "B": nightly * 4} if nightly else {}
    return HotelLog(
        stays={(today + timedelta(days=9 + i)).isoformat(): [Check(seen, sites)] for i in range(n)}
    )


def test_quality_bar_and_bayesian_rank() -> None:
    fake = FakeXotelo(
        {1: 10000, 2: 9000, 3: 6000, 7: 9000},
        [
            listing(1, 4.6, 3000),
            listing(2, 5.0, 210),
            listing(3, 4.4, 900, "Resort"),
            listing(4, 4.8, 50),  # too few reviews
            listing(5, 4.9, 800, "Hostel"),  # wrong type
            listing(6, 4.1, 5000),  # rating too low
            listing(7, 4.5, 400),
        ],
    )
    cat = _build(_cfg(), fake)
    assert {q["sort"] for e, q in fake.calls if e == "list"} == {"best_value", "popularity"}
    # 4.6 with 3000 reviews beats 5.0 with 210 once the prior pulls the small sample toward 4.0.
    assert [h["name"] for h in cat["hotels"]] == ["Hotel 1", "Hotel 2", "Hotel 7", "Hotel 3"]
    assert cat["hotels"][0]["labels"] == ["Beachfront"]


def test_several_areas_make_one_place() -> None:
    raw = {**CONFIG["locations"][0], "location_key": ["g1", "g2"]}
    cfg = _cfg(locations=[raw])
    fake = FakeXotelo({1: 5000})
    _build(cfg, fake)
    assert {q["location_key"] for e, q in fake.calls if e == "list"} == {"g1", "g2"}


def test_prices_outside_the_budget_are_left_out() -> None:
    prices = [25000, 30000, 16000, 17000, 18000, 19000, None, 1500, 1800, 5000, 6000, 7000, 8000]
    cat = _build(_cfg(hotels_per_location=10), _ranked(prices))
    nightly = sorted(h["estimate_nightly"] for h in cat["hotels"])
    assert nightly == [5000, 6000, 7000, 8000, 16000, 17000, 18000]  # stretch capped at three


def test_cheap_hotels_are_not_crowded_out() -> None:
    # Best rated first: ten at the top of the budget, then three cheap and three mid-priced.
    prices = [14000] * 10 + [3000, 3500, 4000] + [7000, 7500, 8000]
    cat = _build(_cfg(hotels_per_location=8), _ranked(prices))
    nightly = [h["estimate_nightly"] for h in cat["hotels"]]
    assert sum(n <= 5250 for n in nightly) == 2 and sum(5250 < n <= 9150 for n in nightly) == 2
    assert len(nightly) == 8


def test_reserved_slots_for_stretch_picks() -> None:
    prices = [16000, 17000, 18000, 5000, 6000, 7000, 8000, 9000]
    cat = _build(_cfg(hotels_per_location=4, reserved_stretch_hotels=2), _ranked(prices))
    assert sorted(h["band"] for h in cat["hotels"]) == ["in_budget"] * 2 + ["stretch"] * 2


def test_probing_stops_once_the_list_is_full_and_varied() -> None:
    fake = _ranked([3000, 7000, 12000] * 30)
    _build(_cfg(hotels_per_location=6), fake)
    assert len(fake.rate_calls()) == catalog.PROBE_BATCH
    fake = _ranked([12000] * 90)  # never varied: gives up at the limit
    _build(_cfg(hotels_per_location=6, max_probes_per_run=40), fake)
    assert len(fake.rate_calls()) == 40


def test_followed_hotels_stay_for_a_year() -> None:
    cfg = _cfg(hotels_per_location=3)
    first = _build(cfg, _ranked([5000, 6000, 7000, 8000]))
    assert _numbers(first) == {100, 101, 102}
    # Months later one has become far too dear and two have left the listing altogether.
    later = FakeXotelo({103: 8000}, [listing(100, 4.7, 1500), listing(103, 4.8, 900)])
    logs = {"g297604-d100": _log(40000, today=date(2027, 5, 1))}
    second = _build(cfg, later, date(2027, 5, 1), previous=first, logs=logs)
    assert _numbers(second) == {100, 101, 102}
    by_key = {h["key"]: h for h in second["hotels"]}
    assert by_key["g297604-d100"]["band"] == "too_pricey"
    assert by_key["g297604-d100"]["reviews"] == 1500  # details refreshed
    # After a year the list is open again.
    third = _build(cfg, later, date(2027, 11, 20), previous=second)
    assert _numbers(third) == {100, 103}


def test_a_hotel_that_never_has_a_price_makes_room() -> None:
    cfg = _cfg(hotels_per_location=2)
    first = _build(cfg, _ranked([5000, 6000, 7000]))
    logs = {"g297604-d100": _log(None)}
    second = _build(cfg, _ranked([5000, 6000, 7000]), previous=first, logs=logs)
    assert _numbers(second) == {101, 102}
    assert next(h for h in second["hotels"] if h["key"].endswith("101"))["since"] == "2026-11-14"


def test_a_full_list_is_not_probed_for_variety() -> None:
    cfg = _cfg(hotels_per_location=2)
    first = _build(cfg, _ranked([5000, 5100]))
    again = _ranked([5000, 5100, 9000, 14000])
    assert _numbers(_build(cfg, again, previous=first)) == {100, 101}
    assert again.rate_calls() == []


def test_running_out_of_time_leaves_the_list_unfinished() -> None:
    cfg = _cfg(hotels_per_location=2)
    now = datetime.now(UTC)
    cut = _build(cfg, _ranked([5000, 6000]), deadline=0.0)
    assert cut["hotels"] == [] and cut["unfinished"]
    some = _build(cfg, _ranked([5000]), previous=None)
    assert not catalog.catalog_is_fresh({**some, "unfinished": True}, 7, now)
    done = _build(cfg, _ranked([5000, 6000]), previous=cut)
    assert _numbers(done) == {100, 101} and "unfinished" not in done
    assert catalog.catalog_is_fresh(done, 7, now)


def test_an_empty_listing_keeps_the_hotels() -> None:
    cfg = _cfg(hotels_per_location=2)
    first = _build(cfg, _ranked([5000, 6000]))
    again = _build(cfg, FakeXotelo({}, [listing(1, 1.0, 1)]), previous=first)
    assert _numbers(again) == {100, 101}


def test_recent_probes_are_reused() -> None:
    cfg = _cfg(hotels_per_location=2)
    first = _build(cfg, _ranked([25000, 5000, 6000, None]))
    assert {c["name"] for c in first["candidates"]} == {f"Hotel {n}" for n in range(100, 104)}
    first["hotels"] = []
    fake = _ranked([25000, 5000, 6000, None])
    _build(cfg, fake, previous=first)
    assert {q["hotel_key"] for q in fake.rate_calls()} == {"g297604-d103"}  # had no price
    for c in first["candidates"]:
        c["probed_at"] = (datetime.now(UTC) - timedelta(days=31)).isoformat()
    fake = _ranked([25000, 5000, 6000, None])
    _build(cfg, fake, previous=first)
    assert len({q["hotel_key"] for q in fake.rate_calls()}) == 4


def test_probe_dates_are_midweek() -> None:
    assert catalog.probe_dates(_cfg(), TODAY) == [date(2026, 12, 8), date(2027, 1, 5)]
    short = _cfg(horizon_days=10)
    assert catalog.probe_dates(short, TODAY) == [date(2026, 12, 5)]


def test_freshness() -> None:
    now = datetime(2026, 12, 10, tzinfo=UTC)
    cat = {"hotels": [1], "fetched_at": "2026-12-05T00:00:00+00:00"}
    assert catalog.catalog_is_fresh(cat, 7, now)
    assert not catalog.catalog_is_fresh(cat, 3, now)
    assert not catalog.catalog_is_fresh({"hotels": [], "fetched_at": cat["fetched_at"]}, 7, now)
    assert not catalog.catalog_is_fresh(None, 7, now)
