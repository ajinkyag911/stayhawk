from __future__ import annotations

import copy
from collections import Counter
from dataclasses import replace
from datetime import date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest

from finder_fakes import CONFIG, FakeXotelo, listing
from hotelwatch import collect, xotelo
from hotelwatch.collect import Stored
from hotelwatch.config import FinderConfig, load_finder_config
from hotelwatch.http import HttpError
from hotelwatch.observations import read_archive
from hotelwatch.pricelog import Check, HotelLog, load_log
from hotelwatch.sampling import Place

CFG = load_finder_config(CONFIG)
GOA = CFG.only(["goa"])
DAY = date(2027, 1, 1)


def _day(n: int) -> date:
    return DAY + timedelta(days=n)


def _run(
    cfg: FinderConfig, stored: dict[str, Stored], fake: FakeXotelo, monkeypatch, n: int = 0, **kw
) -> dict[str, dict[str, Any]]:
    today = _day(n)
    monkeypatch.setattr(collect, "now_iso", lambda: f"{today}T04:00:00+00:00")
    kw = {"workers": 1, **kw}
    return collect.fetch_all(
        cfg, stored, today=today, fetch=fake, spacing=0, sleep=lambda s: None, **kw
    )


def _none(cfg: FinderConfig = CFG) -> dict[str, Stored]:
    return {loc.id: Stored() for loc in cfg.locations}


def _catalog(numbers, fetched: date = DAY, area: str = "g297604", **kw: Any) -> dict[str, Any]:
    keys = [f"{area}-d{n}" for n in numbers]
    hotels = [
        {"key": k, "name": k, "type": "Hotel", "rating": 4.5, "reviews": 900, "url": "",
         "image": None, "lat": 0, "lng": 0, "since": "2026-12-01"}
        for k in keys
    ]  # fmt: skip
    stamp = f"{fetched}T04:00:00+00:00"
    return {"fetched_at": stamp, "hotels": hotels, "listed": dict.fromkeys(keys, 900), **kw}


def _goa(numbers=range(1, 9), **kw: Any) -> dict[str, Stored]:
    return {"goa": Stored(_catalog(numbers), **kw)}


def _whys(run: dict[str, Any]) -> Counter[str]:
    return Counter(o["why"] for o in run["observations"])


# -- one day ---------------------------------------------------------------------------------------


def test_fetch_prices_whole_stays_in_rupees(monkeypatch) -> None:
    fake = FakeXotelo({1: 5000})
    run = _run(GOA, _goa([1]), fake, monkeypatch)["goa"]
    obs = run["observations"][0]
    assert obs["key"] == "g297604-d1" and obs["nights"] == 4
    assert obs["p"] == 20000 and obs["sites"] == {"Agoda.com": 20000, "Booking.com": 20400}
    assert "taxes" not in obs
    q = fake.rate_calls()[0]
    assert q["currency"] == "INR"
    nights = date.fromisoformat(q["chk_out"]) - date.fromisoformat(q["chk_in"])
    assert nights == timedelta(days=4)


def test_every_request_counts_towards_the_day(monkeypatch) -> None:
    listings = {
        "g297604": [listing(n, 4.5, 900) for n in range(1, 251)],
        "g298283": [listing(n, 4.5, 900, area="g298283") for n in range(300, 330)],
    }
    fake = FakeXotelo(dict.fromkeys(range(1, 330), 5000), listings, fail_on={1, 301})
    runs = _run(CFG, _none(), fake, monkeypatch, workers=4)
    assert set(runs) == {"goa", "langkawi"}
    assert sum(r["requests"] for r in runs.values()) == len(fake.calls) == CFG.requests_per_day
    assert sum(e == "list" for e, _ in fake.calls) == 4
    asked = Counter(q["hotel_key"].split("-")[0] for q in fake.rate_calls())
    assert runs["goa"]["requests"] == asked["g297604"] + 3
    assert runs["langkawi"]["requests"] == asked["g298283"] + 1
    assert runs["goa"]["failures"] == runs["langkawi"]["failures"] == 1
    # Both places' hotels had an equal chance: Langkawi's 24 followed ones are all done.
    assert len({q["hotel_key"] for q in fake.rate_calls()} & set(_keys(runs["langkawi"]))) == 24


def _keys(run: dict[str, Any]) -> list[str]:
    return [h["key"] for h in run["catalog"]["hotels"]]


def test_two_weeks_on_a_budget(tmp_path: Path, monkeypatch) -> None:
    """The whole loop day by day, filing each run: 450 hotels, 100 requests a day."""
    places = [
        {"id": f"p{i}", "name": f"P{i}", "country": "India", "location_key": f"g{i}"}
        for i in (1, 2, 3)
    ]
    cfg = load_finder_config({**CONFIG, "locations": places, "review_share": 1})
    sizes = {1: 250, 2: 140, 3: 60}
    listings = {
        f"g{i}": [listing(1000 * i + n, 4.5, 5000 - n, area=f"g{i}") for n in range(size)]
        for i, size in sizes.items()
    }
    season = {1: 1.0, 2: 1.4, 3: 0.8}

    def price(n: int):
        return lambda d, nights: 3000 * (1 + n % 7) * season[d.month % 3 + 1]

    nightly = {1000 * i + n: price(n) for i, size in sizes.items() for n in range(size)}
    everyone = {h["key"] for hotels in listings.values() for h in hotels}
    asked: set[str] = set()
    groups: list[set[str]] = []
    swept: dict[tuple[str, str], list[int]] = {}
    for n in range(33):
        fake = FakeXotelo(nightly, listings)
        stored = collect.read_stored(cfg, tmp_path, _day(n))
        runs = _run(cfg, stored, fake, monkeypatch, n, workers=3)
        assert len(fake.calls) <= cfg.requests_per_day
        assert len(fake.calls) == cfg.requests_per_day or n == 0
        for r in runs.values():
            collect.merge_run(tmp_path, r)
            stays = [(o["key"], o["d"], o["nights"]) for o in r["observations"]]
            assert len(set(stays)) == len(stays)
            for o in r["observations"]:
                if o["why"] == "sweep":
                    swept.setdefault((o["key"], o["d"]), []).append(n)
                if n < 14:
                    asked.add(o["key"])
        groups.append(set().union(*(collect._panel(r["catalog"]) for r in runs.values())))
    assert asked == everyone
    # The comparison group: complete once there are prices to choose by, and then fixed.
    assert len(groups[1]) == 3 * cfg.panel_hotels
    assert all(g == groups[1] for g in groups[1:])
    assert {key for key, _ in swept} == groups[1]
    # Its stays are priced again every fortnight, after one check out of turn at most.
    repeats = 0
    for (_, stay), days in swept.items():
        in_turn = [n for n in days if (date.fromisoformat(stay) - _day(n)).days % 14 == 0]
        assert len(days) - len(in_turn) <= 1
        assert all(b - a == 14 for a, b in pairwise(in_turn))
        repeats += len(in_turn) - 1
    stays = {s for s in swept if s[1] > _day(60).isoformat()}
    assert len(stays) >= 9 * 8  # nine hotels, months ahead
    assert repeats >= len(stays)


def test_a_second_run_that_day_goes_on_with_other_stays(tmp_path: Path, monkeypatch) -> None:
    listings = [listing(n, 4.5, 900) for n in range(1, 301)]
    fake = FakeXotelo(dict.fromkeys(range(1, 301), 5000), listings)
    runs = []
    for hour in (4, 9):
        fake.calls.clear()
        stored = collect.read_stored(GOA, tmp_path, DAY)
        run = _run(GOA, stored, fake, monkeypatch)["goa"]
        run["run_at"] = f"{DAY}T{hour:02d}:00:00+00:00"
        collect.merge_run(tmp_path, run)
        runs.append(run)
    first, second = ({(o["key"], o["d"], o["nights"]) for o in r["observations"]} for r in runs)
    assert first.isdisjoint(second)
    assert first and second
    # The scan goes on with hotels nobody has asked about yet.
    scanned = {o["key"] for o in runs[1]["observations"] if o["why"] == "scan"}
    assert len(scanned) > 40 and scanned.isdisjoint(k for k, *_ in first)
    assert runs[0]["requests"] == runs[1]["requests"] == GOA.requests_per_day
    assert not [e for e, _ in fake.calls if e == "list"]
    assert len(list(read_archive(tmp_path, "goa"))) == len(first) + len(second)


def test_hints_guide_the_choice_and_are_kept(tmp_path: Path, monkeypatch) -> None:
    cheap = [f"2027-02-{d:02d}" for d in range(8, 13)]
    hints = {
        "cheap_price_days": cheap,
        "high_price_days": [f"2027-02-{d:02d}" for d in range(1, 8)],
    }
    fake = FakeXotelo(dict.fromkeys(range(1, 41), 5000), hints=hints)
    cfg = load_finder_config({**CONFIG, "requests_per_day": 200}).only(["goa"])
    stored = _goa(range(1, 41))
    read: set[str] = set()
    for n in range(12):
        run = _run(cfg, stored, fake, monkeypatch, n)["goa"]
        assert len(run["hints"]) <= 8  # 7.5% of 100 requests
        read |= set(run["hints"])
        collect.merge_run(tmp_path, run)
        stored = collect.read_stored(cfg, tmp_path, _day(n + 1))
    kept = collect.read_json(collect.hints_path(tmp_path, "goa"))
    assert read and set(kept) == read
    assert all(xotelo.unpack_hints(h)["2027-02-08"] == 0 for h in kept.values())
    assert [e for e, _ in fake.calls].count("heatmap") >= len(read)
    scans = Counter(
        r["check_in"] for r in read_archive(tmp_path, "goa") if r["why"] == "scan"
    )  # fmt: skip
    assert scans["2027-02-08"] + scans["2027-02-09"] > scans["2027-02-02"] + scans["2027-02-03"]
    # Without the labels the prices still come in, and a hotel no longer followed loses its own.
    fake = FakeXotelo(dict.fromkeys(range(1, 41), 5000))
    stored["goa"].catalog = _catalog(range(1, 21))
    run = _run(cfg, stored, fake, monkeypatch, 12)["goa"]
    assert run["observations"] and run["hints"] == {}
    collect.merge_run(tmp_path, run)
    assert set(collect.read_json(collect.hints_path(tmp_path, "goa"))) == read & set(_keys(run))


# -- when things go wrong --------------------------------------------------------------------------


def test_a_run_stops_when_the_source_is_down_or_time_is_up(monkeypatch) -> None:
    full = _run(GOA, _goa(), FakeXotelo(dict.fromkeys(range(1, 9), 5000)), monkeypatch)["goa"]
    assert full["skipped"] == full["failures"] == 0
    monkeypatch.setattr(collect, "GIVE_UP_AFTER", 5)
    fake = FakeXotelo({}, fail_on=set(range(1, 9)))
    down = _run(GOA, _goa(), fake, monkeypatch)["goa"]
    assert down["requests"] == down["failures"] == len(fake.calls) == 5 < full["requests"]
    assert down["skipped"] == full["requests"] - 5
    late = _run(GOA, _goa(), FakeXotelo({}), monkeypatch, deadline=0.0)["goa"]
    assert late["requests"] == 0 and late["observations"] == []
    assert late["skipped"] == full["requests"]


def test_a_few_broken_hotels_do_not_stop_the_others(monkeypatch) -> None:
    fake = FakeXotelo(dict.fromkeys(range(1, 9), 5000), fail_on={1, 2})
    run = _run(GOA, _goa(), fake, monkeypatch)["goa"]
    assert run["skipped"] == 0 and run["failures"] >= 2
    assert {o["key"][-1] for o in run["observations"]} == set("345678")


def test_hotels_that_only_give_errors_wait_longer_each_time(monkeypatch) -> None:
    def asked(n: int) -> set[str]:
        fake = FakeXotelo({1: 5000, 2: 5000}, {}, fail_on={2})
        run = _run(only_scans, stored, fake, monkeypatch, n)["goa"]
        stored["goa"].catalog = run["catalog"]
        return {q["hotel_key"][-1] for q in fake.rate_calls()}

    only_scans = replace(GOA, audits_per_day=0, panel_hotels=0)
    stored = _goa([1, 2])
    days = [n for n in range(12) if "2" in asked(n)]
    assert days == [0, 2, 6]  # then 8 days later
    errors = {h["key"][-1]: h.get("errors") for h in stored["goa"].catalog["hotels"]}
    assert errors == {"1": None, "2": {"n": 3, "on": _day(6).isoformat()}}
    # An answer clears it.
    _run(GOA, stored, FakeXotelo({1: 5000, 2: 5000}, {}), monkeypatch, 20)
    assert not any("errors" in h for h in stored["goa"].catalog["hotels"])


def test_a_dead_source_is_not_held_against_the_hotels(monkeypatch) -> None:
    fake = FakeXotelo({}, {}, fail_on=set(range(1, 60)))
    run = _run(GOA, _goa(range(1, 60)), fake, monkeypatch)["goa"]
    assert run["skipped"] and not any("errors" in h for h in run["catalog"]["hotels"])


def test_one_odd_reply_costs_one_price(monkeypatch) -> None:
    """Whatever it breaks: the places share one run, so nothing may end it."""

    def explode(d: date, nights: int) -> float:
        raise KeyError("rate")

    fake = FakeXotelo({**dict.fromkeys(range(1, 9), 5000), 4: explode})
    run = _run(GOA, _goa(), fake, monkeypatch)["goa"]
    assert run["failures"] >= 1 and {o["key"][-1] for o in run["observations"]} == set("1235678")


def test_a_list_that_fails_falls_back_to_the_stored_one(monkeypatch) -> None:
    prices = dict.fromkeys(range(1, 40), 5000)
    listings = {"g298283": [listing(30, 4.5, 900, area="g298283")]}
    old = _catalog([1, 2])
    del old["listed"]  # the old format, due to be read again
    stored = {"goa": Stored(old), "langkawi": Stored()}
    fake = FakeXotelo(prices, listings, down={"g297604"})
    runs = _run(CFG, stored, fake, monkeypatch)
    assert set(_keys(runs["goa"])) == {"g297604-d1", "g297604-d2"}
    assert runs["goa"]["observations"] and runs["goa"]["failures"] == 1
    assert "listed" not in runs["goa"]["catalog"]  # so it is read tomorrow
    assert _keys(runs["langkawi"]) == ["g298283-d30"] and runs["langkawi"]["observations"]
    # A place that never had a list is left out, the others are priced.
    fake = FakeXotelo(prices, listings, down={"g298283"})
    assert set(_run(CFG, stored, fake, monkeypatch)) == {"goa"}


def test_an_empty_list_reply_keeps_the_stored_hotels(monkeypatch) -> None:
    stored = {"goa": Stored(_catalog([1, 2], fetched=_day(-40)))}
    run = _run(GOA, stored, FakeXotelo({1: 5000}, {"g297604": []}), monkeypatch)["goa"]
    assert run["catalog"]["fetched_at"][:10] == _day(-40).isoformat()
    assert run["catalog"]["listed"] and run["observations"]


# -- hotel lists -----------------------------------------------------------------------------------


def _many(ages: list[int | None]) -> tuple[FinderConfig, dict[str, Stored]]:
    places = [
        {"id": f"p{i:02d}", "name": "P", "country": "India", "location_key": f"g{i}"}
        for i in range(len(ages))
    ]
    cfg = load_finder_config({**CONFIG, "locations": places, "requests_per_day": 2000})
    stored = {
        f"p{i:02d}": Stored(None if age is None else _catalog([1], fetched=_day(-age)))
        for i, age in enumerate(ages)
    }
    return cfg, stored


def _due(ages: list[int | None], n: int = 0, **kw: Any) -> list[str]:
    cfg, stored = _many(ages)
    now = datetime.fromisoformat(f"{_day(n)}T04:00:00+00:00")
    return [loc.id for loc in collect.lists_due(cfg, stored, now, **kw)]


def test_the_first_run_reads_all_lists_and_later_ones_a_few_a_day() -> None:
    assert len(_due([None] * 29)) == 29
    assert _due([0] * 29) == []
    assert _due([27] * 29) == []
    assert _due([28, 30, 29, 28, 35, 3]) == ["p04", "p01", "p02"]
    # A new place doesn't hold up the others, nor they it.
    assert _due([28, None, 30, 29, 31, 28]) == ["p01", "p04", "p02", "p03"]
    # Three were already read today, so a second run leaves the rest for tomorrow.
    assert _due([0, 0, 0, 40]) == []
    assert _due([0, 0, 40, 41]) == ["p03"]
    assert _due([5, 1, 40], refresh_all=True) == ["p02", "p00", "p01"]


def test_lists_that_age_together_drift_apart() -> None:
    cfg, stored = _many([0] * 29)
    read: dict[int, int] = {}
    for n in range(1, 90):
        now = datetime.fromisoformat(f"{_day(n)}T04:00:00+00:00")
        due = collect.lists_due(cfg, stored, now)
        for loc in due:
            stored[loc.id].catalog = _catalog([1], fetched=_day(n))
        read[n] = len(due)
        oldest = min(s.catalog["fetched_at"][:10] for s in stored.values())
        assert (_day(n) - date.fromisoformat(oldest)).days <= 28 + 10
    assert max(read.values()) == 3 and sum(read.values()) >= 58


def test_lists_take_half_of_a_small_budget_at_most() -> None:
    cfg, stored = _many([None] * 9)
    now = datetime.fromisoformat(f"{DAY}T04:00:00+00:00")
    assert len(collect.lists_due(cfg.only(["p01", "p02"]), stored, now)) == 2
    small = load_finder_config({**CONFIG, "requests_per_day": 50})
    assert len(collect.lists_due(small, _none(), now)) == 2
    smaller = load_finder_config({**CONFIG, "requests_per_day": 30})
    assert len(collect.lists_due(smaller, _none(), now)) == 1


def test_first_days_come_from_the_archive(tmp_path: Path, monkeypatch) -> None:
    row = {"location": "goa", "run_at": "2026-11-20T04:00:00+00:00", "adults": 2, "hints": {},
           "catalog": {}, "observations": [
               {"key": "g297604-d1", "d": "2027-03-01", "nights": 4, "p": 1, "sites": {"A": 1},
                "seen": "2026-11-20T04:00:00+00:00"}]}  # fmt: skip
    old = _catalog([1, 2])
    del old["listed"]
    for h in old["hotels"]:
        del h["since"]
    collect.merge_run(tmp_path, {**row, "catalog": old})
    stored = collect.read_stored(GOA, tmp_path, DAY)
    run = _run(GOA, stored, FakeXotelo({1: 5000, 2: 5000}), monkeypatch)["goa"]
    assert [h["since"] for h in run["catalog"]["hotels"]] == ["2026-11-20", "2027-01-01"]


# -- the comparison group --------------------------------------------------------------------------


def test_a_closed_hotel_leaves_the_comparison_group(tmp_path: Path, monkeypatch) -> None:
    prices: dict[int, Any] = {n: 3000 + 500 * n for n in range(1, 9)}
    stored = _goa()
    for n in range(3):
        collect.merge_run(tmp_path, _run(GOA, stored, FakeXotelo(prices), monkeypatch, n)["goa"])
        stored = collect.read_stored(GOA, tmp_path, _day(n + 1))
    group = collect._panel(stored["goa"].catalog)
    assert len(group) == 3
    gone = min(group)
    prices[int(gone[-1])] = None
    left = None
    for n in range(3, 50):
        run = _run(GOA, stored, FakeXotelo(prices), monkeypatch, n)["goa"]
        collect.merge_run(tmp_path, run)
        stored = collect.read_stored(GOA, tmp_path, _day(n + 1))
        now = collect._panel(run["catalog"])
        assert len(now) == 3
        if left is None and gone not in now:
            left = n
            assert now > group - {gone}
            assert run["catalog"]["panel_at"][:10] == _day(n).isoformat()
        assert left is not None or now == group
    assert left is not None and 30 <= left <= 36  # a month after its last price


@pytest.mark.parametrize(("empty", "stays"), [(3, True), (4, False)])
def test_a_few_empty_replies_do_not_close_a_hotel(empty: int, stays: bool) -> None:
    catalog = _catalog(range(1, 6))
    catalog["hotels"][0]["panel"] = True
    key = catalog["hotels"][0]["key"]
    check = Check("2026-12-30T04:00:00+00:00", {})
    checks = {f"2027-03-{n + 1:02}": [check] for n in range(empty)}
    collect.update_panel(
        GOA, catalog, Place("goa", catalog["hotels"], {key: HotelLog(checks)}, DAY)
    )
    assert (key in collect._panel(catalog)) == stays


# -- filing ----------------------------------------------------------------------------------------


def _filed(day: str, keys: list[str], **kw: Any) -> dict[str, Any]:
    stamp = f"{day}T04:00:00+00:00"
    return {
        "location": "goa", "run_at": stamp, "adults": 2, "observations": [], "hints": {},
        "catalog": {"fetched_at": stamp, "hotels": [{"key": k} for k in keys]}, **kw,
    }  # fmt: skip


def test_an_old_run_filed_late_keeps_newer_hotels_and_hints(tmp_path: Path) -> None:
    def hints(day: str, levels: str) -> dict[str, Any]:
        return {"a": {"seen": day, "from": day, "levels": levels}}

    collect.merge_run(
        tmp_path, _filed("2027-01-09", ["a", "new"], hints=hints("2027-01-09", "012"))
    )
    collect.merge_run(
        tmp_path, _filed("2027-01-02", ["a", "old"], hints=hints("2027-01-02", "222"))
    )
    catalog = collect.read_json(collect.catalog_path(tmp_path, "goa"))
    assert [h["key"] for h in catalog["hotels"]] == ["a", "new"]
    assert collect.read_json(collect.hints_path(tmp_path, "goa"))["a"]["levels"] == "012"


def test_the_comparison_group_survives_filing(tmp_path: Path) -> None:
    def group() -> list[str]:
        catalog = collect.read_json(collect.catalog_path(tmp_path, "goa"))
        return [h["key"] for h in catalog["hotels"] if h.get("panel")]

    now = _filed("2027-01-09", ["a", "b", "c"])
    now["catalog"]["panel_at"] = "2027-01-12T04:00:00+00:00"
    now["catalog"]["hotels"][1]["panel"] = True
    collect.merge_run(tmp_path, now)
    # The same list, but from before the group last changed.
    before = copy.deepcopy(now)
    before["catalog"]["panel_at"] = "2027-01-10T04:00:00+00:00"
    before["catalog"]["hotels"][0]["panel"] = True
    collect.merge_run(tmp_path, before)
    assert group() == ["b"]
    # A newer list by a run that was started without the stored one.
    collect.merge_run(tmp_path, _filed("2027-02-09", ["c", "b", "d"]))
    assert group() == ["b"]


def test_filing_changes_no_file_when_nothing_changed(tmp_path: Path, monkeypatch) -> None:
    fake = FakeXotelo({n: 3000 + 500 * n for n in range(1, 9)})
    stored = _goa()
    texts = []
    for n in range(5):
        collect.merge_run(tmp_path, _run(GOA, stored, fake, monkeypatch, n)["goa"])
        stored = collect.read_stored(GOA, tmp_path, _day(n + 1))
        texts.append(collect.catalog_path(tmp_path, "goa").read_text())
    assert texts[1] == texts[2] == texts[3] == texts[4]
    # One line a hotel for the review counts, so a new list shows as a small change.
    assert ' "g297604-d1": 900,\n' in texts[-1]


def test_a_run_is_archived_and_read_back(tmp_path: Path, monkeypatch) -> None:
    stored = _goa()
    fake = FakeXotelo({**dict.fromkeys(range(1, 9), 5000), 2: None}, hints={})
    for n in range(16):
        run = _run(GOA, stored, fake, monkeypatch, n)["goa"]
        assert collect.merge_run(tmp_path, run) == run["requests"] - len(run["hints"])
        shown = {"stays": {"goa": [["g297604-d3", "2027-02-20"]], "gone": [["x", "2027-02-20"]]}}
        collect.write_json(collect.shown_path(tmp_path), shown)
        stored = collect.read_stored(GOA, tmp_path, _day(n + 1))
    rows = list(read_archive(tmp_path, "goa"))
    assert {r["why"] for r in rows} == {"sweep", "scan", "recheck", "audit", "length"}
    rechecks = [r for r in rows if r["why"] == "recheck"]
    assert 13 <= len(rechecks) <= 15 and {r["key"] for r in rechecks} == {"g297604-d3"}
    logs = load_log(tmp_path, "goa", today=_day(16), nights=4, adults=2)
    assert {n for log in logs.values() for _, n in log.lengths} == {2, 7}
    assert all(not c.sites for s in logs["g297604-d2"].stays.values() for c in s)
    # Another party size never mixes with these prices.
    assert load_log(tmp_path, "goa", today=DAY, nights=4, adults=3) == {}


# -- the source's replies --------------------------------------------------------------------------


def test_hints_pack_and_unpack() -> None:
    levels = {"2027-01-01": 0, "2027-01-02": 2, "2027-01-04": 1}
    packed = xotelo.pack_hints(levels, DAY)
    assert packed["levels"] == "02-1"
    assert xotelo.unpack_hints(packed) == levels
    assert xotelo.unpack_hints(xotelo.pack_hints({}, DAY)) == {}
    assert xotelo.unpack_hints(None) == {}


@pytest.mark.parametrize("reply", [None, [], {"error": {"message": "nope"}}, {"error": "nope"}])
def test_odd_replies_are_errors(reply) -> None:
    with pytest.raises(HttpError):
        xotelo.prices(lambda url: reply, "g1-d1", DAY, 4, 2)


def test_odd_rates_are_ignored_and_taxes_kept() -> None:
    rates = [
        {"name": "A", "rate": 100, "tax": 12.5},
        {"name": "B", "rate": "abc"},
        {"name": "C", "rate": -5},
        {"name": "D", "rate": float("inf")},
        "junk",
        {"code": "E", "rate": "90"},
    ]
    found = xotelo.prices(lambda url: {"result": {"rates": rates}}, "g1-d1", DAY, 4, 2)
    assert found.totals == {"E": 360, "A": 400}
    assert found.taxes == {"A": 50}


def test_pacer_spaces_calls() -> None:
    slept: list[float] = []
    pacer = xotelo.Pacer(1.0, sleep=slept.append)
    for _ in range(3):
        pacer.wait()
    assert len(slept) == 2 and slept[1] > slept[0]
