from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

import pytest

from finder_fakes import CONFIG, FakeXotelo
from hotelwatch import collect, xotelo
from hotelwatch.config import load_finder_config
from hotelwatch.http import HttpError
from hotelwatch.observations import read_archive
from hotelwatch.pricelog import load_log

CFG = load_finder_config(CONFIG)
GOA = CFG.location("goa")
CATALOG = {"hotels": [{"key": "g297604-d1"}, {"key": "g297604-d2"}]}


def _run(today: date, fake: FakeXotelo, monkeypatch, catalog=CATALOG, **kw):
    monkeypatch.setattr(collect, "now_iso", lambda: f"{today}T04:00:00+00:00")
    return collect.fetch_location(
        CFG, GOA, catalog, today=today, fetch=fake, spacing=0, sleep=lambda s: None, **kw
    )


def test_fetch_prices_whole_stays_in_rupees(monkeypatch) -> None:
    fake = FakeXotelo({1: 5000, 2: 8000}, fail_on={2})
    run = _run(date(2027, 1, 1), fake, monkeypatch)
    assert run["failures"] == run["requests"] / 2
    obs = run["observations"][0]
    assert obs["key"] == "g297604-d1" and obs["nights"] == 4
    assert obs["p"] == 20000 and obs["sites"] == {"Agoda.com": 20000, "Booking.com": 20400}
    assert "taxes" not in obs
    q = fake.rate_calls()[0]
    assert q["currency"] == "INR"
    nights = date.fromisoformat(q["chk_out"]) - date.fromisoformat(q["chk_in"])
    assert nights == timedelta(days=4)


def test_a_run_is_archived_and_read_back(tmp_path: Path, monkeypatch) -> None:
    day = date(2027, 1, 1)
    logs: dict = {}
    for n in range(9):
        today = day + timedelta(days=n)
        logs = load_log(tmp_path, "goa", today=today, nights=4, adults=2)
        run = _run(today, FakeXotelo({1: 5000, 2: None}), monkeypatch, logs=logs)
        assert collect.merge_run(tmp_path, run) == run["requests"]
    rows = list(read_archive(tmp_path, "goa"))
    assert {r["why"] for r in rows} == {"sweep", "recheck", "length"}  # nothing to explore by
    logs = load_log(tmp_path, "goa", today=day + timedelta(days=9), nights=4, adults=2)
    assert {n for _, n in logs["g297604-d1"].lengths} == {2, 7}
    assert all(not c.sites for s in logs["g297604-d2"].stays.values() for c in s)
    # Another party size or stay length never mixes with these prices.
    assert load_log(tmp_path, "goa", today=day, nights=4, adults=3) == {}


def test_hints_guide_exploring_and_are_kept(tmp_path: Path, monkeypatch) -> None:
    today = date(2027, 1, 1)
    hints = {
        "cheap_price_days": [f"2027-02-{d:02d}" for d in range(8, 13)],
        "average_price_days": [],
        "high_price_days": [f"2027-02-{d:02d}" for d in range(1, 8)],
    }
    run = _run(today, FakeXotelo({1: 5000, 2: 5000}, hints=hints), monkeypatch)
    explored = {o["d"] for o in run["observations"] if o["why"] == "explore"}
    assert explored <= {"2027-02-08", "2027-02-09"} or not explored
    collect.merge_run(tmp_path, run)
    stored = collect.read_json(collect.hints_path(tmp_path, "goa"))
    assert set(stored) == {"g297604-d1", "g297604-d2"}
    assert xotelo.unpack_hints(stored["g297604-d1"])["2027-02-08"] == 0
    # A failed refresh keeps the old hints; a hotel no longer followed loses them.
    fake = FakeXotelo({1: 5000})
    later = collect.fetch_location(
        CFG, GOA, {"hotels": CATALOG["hotels"][:1]}, today=today + timedelta(days=1), hints=stored,
        fetch=fake, spacing=0, sleep=lambda s: None,
    )  # fmt: skip
    collect.merge_run(tmp_path, {**later, "run_at": "2027-01-02T04:00:00+00:00"})
    assert set(collect.read_json(collect.hints_path(tmp_path, "goa"))) == {"g297604-d1"}


def test_hints_pack_and_unpack() -> None:
    today = date(2027, 1, 1)
    levels = {"2027-01-01": 0, "2027-01-02": 2, "2027-01-04": 1}
    packed = xotelo.pack_hints(levels, today)
    assert packed["levels"] == "02-1"
    assert xotelo.unpack_hints(packed) == levels
    assert xotelo.unpack_hints(xotelo.pack_hints({}, today)) == {}
    assert xotelo.unpack_hints(None) == {}


@pytest.mark.parametrize("reply", [None, [], {"error": {"message": "nope"}}, {"error": "nope"}])
def test_odd_replies_are_errors(reply) -> None:
    with pytest.raises(HttpError):
        xotelo.prices(lambda url: reply, "g1-d1", date(2027, 1, 1), 4, 2)


def test_odd_rates_are_ignored_and_taxes_kept() -> None:
    rates = [
        {"name": "A", "rate": 100, "tax": 12.5},
        {"name": "B", "rate": "abc"},
        {"name": "C", "rate": -5},
        {"name": "D", "rate": float("inf")},
        "junk",
        {"code": "E", "rate": "90"},
    ]
    found = xotelo.prices(
        lambda url: {"result": {"rates": rates}}, "g1-d1", date(2027, 1, 1), 4, 2
    )  # fmt: skip
    assert found.totals == {"E": 360, "A": 400}
    assert found.taxes == {"A": 50}


def test_pacer_spaces_calls() -> None:
    slept: list[float] = []
    pacer = xotelo.Pacer(1.0, sleep=slept.append)
    for _ in range(3):
        pacer.wait()
    assert len(slept) == 2 and slept[1] > slept[0]


def test_a_run_stops_when_the_source_is_down_or_time_is_up(monkeypatch) -> None:
    today = date(2027, 1, 1)
    full = _run(today, FakeXotelo({1: 5000, 2: 8000}), monkeypatch)
    monkeypatch.setattr(collect, "GIVE_UP_AFTER", 5)
    down = _run(today, FakeXotelo({1: 5000, 2: 8000}, fail_on={1, 2}), monkeypatch, workers=1)
    assert down["requests"] == down["failures"] == 5 < full["requests"]
    late = _run(today, FakeXotelo({1: 5000, 2: 8000}), monkeypatch, deadline=0.0)
    assert late["requests"] == 0 and late["observations"] == []
    assert late["skipped"] == full["requests"]


def test_a_few_broken_hotels_do_not_stop_the_others(monkeypatch) -> None:
    hotels = {"hotels": [{"key": f"g297604-d{n}"} for n in range(1, 9)]}
    fake = FakeXotelo({n: 5000 for n in range(1, 9)}, fail_on={1, 2})
    run = _run(date(2027, 1, 1), fake, monkeypatch, hotels, workers=1)
    assert run["skipped"] == 0
    assert {o["key"][-1] for o in run["observations"]} == set("345678")


def test_an_old_run_filed_late_keeps_newer_hotels_and_hints(tmp_path: Path) -> None:
    def run(day: str, key: str, levels: str) -> dict:
        return {
            "location": "goa", "run_at": f"{day}T04:00:00+00:00", "adults": 2, "observations": [],
            "catalog": {"fetched_at": f"{day}T04:00:00", "hotels": [{"key": "a"}, {"key": key}]},
            "hints": {"a": {"seen": day, "from": day, "levels": levels}},
        }  # fmt: skip

    collect.merge_run(tmp_path, run("2027-01-09", "new", "012"))
    collect.merge_run(tmp_path, run("2027-01-02", "old", "222"))
    catalog = collect.read_json(collect.catalog_path(tmp_path, "goa"))
    assert [h["key"] for h in catalog["hotels"]] == ["a", "new"]
    assert collect.read_json(collect.hints_path(tmp_path, "goa"))["a"]["levels"] == "012"
