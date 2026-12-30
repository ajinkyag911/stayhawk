from __future__ import annotations

import json
import shutil
from datetime import date, timedelta
from pathlib import Path

import pytest

from finder_fakes import CONFIG, FakeXotelo, listing
from hotelwatch import catalog, collect, site
from hotelwatch.config import load_finder_config
from hotelwatch.observations import write_run
from hotelwatch.pricelog import Check, load_log

CFG = load_finder_config({**CONFIG, "hotels_per_location": 16})
START = date(2027, 1, 1)


def _price(base: float):
    """Prices with a dear first fortnight and a weekly wobble."""

    def nightly(check_in: date, nights: int) -> float:
        season = 1.6 if check_in < date(2027, 1, 15) else 1.0
        return base * season * (1 + 0.02 * (check_in.toordinal() % 7)) * (0.9 if nights == 7 else 1)

    return nightly


def _run_days(tmp_path: Path, monkeypatch, days: int, change=None) -> dict:
    prices = {n: _price(4000 + 500 * n) for n in range(1, 17)}
    listings = [listing(n, 4.8 - n * 0.01, 1000 * n) for n in range(1, 17)]
    cat = None
    for n in range(days):
        today = START + timedelta(days=n)
        monkeypatch.setattr(collect, "now_iso", lambda t=today: f"{t}T04:00:00+00:00")
        logs = load_log(tmp_path, "goa", today=today, nights=4, adults=2)
        if change and n == days - 1:
            prices = {**prices, **change}
        fake = FakeXotelo(prices, listings)
        kw = {"fetch": fake, "today": today, "logs": logs, "spacing": 0, "sleep": lambda s: None}
        cat = cat or catalog.build_catalog(CFG, CFG.location("goa"), **kw)
        collect.merge_run(tmp_path, collect.fetch_location(CFG, CFG.location("goa"), cat, **kw))
    out = tmp_path / "out"
    site.write_site(CFG, tmp_path, out, START + timedelta(days=days - 1))
    return json.loads((out / "finder.json").read_text())


@pytest.fixture(scope="module")
def built(tmp_path_factory) -> tuple[dict, dict]:
    tmp = tmp_path_factory.mktemp("site")
    with pytest.MonkeyPatch.context() as mp:
        index = _run_days(tmp, mp, 10)
    return index, json.loads((tmp / "out/places/goa.json").read_text())


def test_index_contract(built) -> None:
    index, _ = built
    goa, langkawi = index["places"]
    assert goa["hotels"] == goa["priced"] == 16 and goa["updated"].startswith("2027-01-10")
    assert langkawi["hotels"] == 0 and langkawi["usual"] is None and langkawi["months"] == {}
    assert "drops" not in goa
    assert goa["week"]["pct"] == 0.0
    # 10% off, and the cheapest check-in is a little below the usual price of the nights after it.
    assert 0.86 < goa["lengths"]["7"] < 0.9
    h = index["hotels"][0]
    assert h["area"] == "Calangute Goa" and h["loc"] == "goa"
    assert set(h["best"]) == {
        "d", "p", "site", "seen", "usual", "lo", "hi", "under", "fall", "label", "trust",
    }  # fmt: skip
    assert h["best"]["d"] >= "2027-01-15"  # never in the dear fortnight
    assert [x["score"] for x in index["hotels"]] == sorted(
        (x["score"] for x in index["hotels"]), reverse=True
    )
    assert index["from"] == "2027-01-11" and index["to"] == "2027-05-10"
    assert index["waiting"]["ready"] is False


def test_months_mix_seen_prices_and_estimates(built) -> None:
    index, _ = built
    months = index["hotels"][0]["months"]
    seen = [v for v in months.values() if v[2]]
    assert len(seen) >= 4 and all(v[1] for v in seen)
    assert all(v[1] is None for v in months.values() if not v[2])


def test_place_file_has_every_fresh_date(built) -> None:
    index, goa = built
    key = index["hotels"][0]["key"]
    stays = goa["hotels"][key]["stays"]
    assert len(stays) >= 15 and [s["d"] for s in stays] == sorted(s["d"] for s in stays)
    assert all(s["sites"] and s["site"] == "Agoda.com" and s["ok"] for s in stays)
    assert any("moves" in s for s in stays)
    assert goa["levels"]["2027-01-12"] > 1.4
    low, high = goa["range"]
    assert low < 0 < high
    levels = index["places"][0]["levels"]
    assert levels["from"] == min(goa["levels"])
    assert levels["v"][0] == round(goa["levels"][levels["from"]], 2)
    assert index["places"][1]["levels"] is None


def test_a_deal_is_below_the_hotels_usual_range(built) -> None:
    index, _ = built
    for h in index["hotels"]:
        if h["best"]["label"] in ("great", "good"):
            assert h["best"]["p"] < h["best"]["lo"]


def test_a_cut_shows_as_a_deal_and_a_drop(tmp_path: Path, monkeypatch) -> None:
    def cut(check_in: date, nights: int) -> float:
        return _price(4500)(check_in, nights) * (0.6 if check_in.month == 2 else 1)

    index = _run_days(tmp_path, monkeypatch, 10, change={1: cut})
    top = index["hotels"][0]
    assert top["name"] == "Hotel 1" and top["best"]["label"] == "great"
    assert top["best"]["under"] >= 30 and top["best"]["d"].startswith("2027-02")
    assert index["drops"][0]["key"] == top["key"] and index["drops"][0]["pct"] >= 35


def test_low_confidence_gets_no_label_and_a_capped_score() -> None:
    today = date(2027, 1, 10)
    fresh = "2027-01-10T04:00:00+00:00"
    assert site.confidence(Check(fresh, {"A": 100}), 5, today) == "low"
    assert site.confidence(Check(fresh, {"A": 100, "B": 101}), 5, today) == "medium"
    assert site.confidence(Check(fresh, {"A": 100, "B": 101, "C": 108}), 2, today) == "high"
    assert site.confidence(Check(fresh, {"A": 100, "B": 101, "C": 108}), 0, today) == "medium"
    # A listing far below the rest is a mistake, not a third site that agrees.
    assert site.confidence(Check(fresh, {"A": 100, "B": 101, "C": 40}), 5, today) == "medium"
    old = Check("2027-01-01T04:00:00+00:00", {"A": 100, "B": 101, "C": 102})
    assert site.confidence(old, 5, today) == "low"
    best = {"under": 60, "fall": None, "trust": "low", "label": None}
    h = {"best": best, "value": 40, "rating": 5.0}
    assert site._score(h) == site.LOW_CONFIDENCE_CAP
    best.update(trust="medium", label="great")
    assert site._score(h) == 100
    best["label"] = "typical"  # inside the hotel's normal range, so mostly not a deal
    assert site._score(h) < 70
    assert site._score({**h, "best": None}) == 0


def test_a_price_only_a_few_sites_have_is_no_deal() -> None:
    best = {"under": 46, "fall": None, "trust": "medium", "label": "great"}
    h = {"best": best, "value": None, "rating": 4.0}
    assert site._score(h) == 60
    best.update(few=(3, 9), label=None)
    assert site._score(h) == 0


def test_a_low_price_on_a_thin_date_is_no_deal() -> None:
    best = {"under": 46, "fall": 30, "trust": "medium", "label": "great"}
    h = {"best": best, "value": 0, "rating": 4.5}
    assert site._score(h) > 50
    best.update(thin=1, label=None)
    assert site._score(h) < 20


def test_a_cheap_few_get_no_label_but_keep_the_price(tmp_path: Path, monkeypatch) -> None:
    """The same cut on every site is a great deal; on two of six it is only a price to check."""
    _run_days(tmp_path / "base", monkeypatch, 10)
    log = load_log(tmp_path / "base", "goa", today=START, nights=4, adults=2)["g297604-d5"]
    day = next(d for d in sorted(log.stays) if d >= "2027-02-01")
    full = log.stays[day][-1].quote.total

    def cut(n_low: int) -> dict:
        sites = {s: full * (0.6 if i < n_low else 1.0) for i, s in enumerate("ABCDEF")}
        row = {
            "key": "g297604-d5", "check_in": day, "nights": 4, "adults": 2,
            "seen": "2027-01-10T09:00:00+00:00", "sites": sites,
        }  # fmt: skip
        archive = tmp_path / str(n_low)
        shutil.copytree(tmp_path / "base", archive)
        write_run(archive, "goa", row["seen"], [row])
        site.write_site(CFG, archive, archive / "out", date(2027, 1, 10))
        hotels = json.loads((archive / "out/finder.json").read_text())["hotels"]
        return next(h for h in hotels if h["key"] == "g297604-d5")

    all_low, few_low = cut(6), cut(2)
    assert all_low["best"]["d"] == few_low["best"]["d"] == day
    assert all_low["best"]["p"] == few_low["best"]["p"]
    assert all_low["best"]["label"] == "great" and "few" not in all_low["best"]
    assert few_low["best"]["label"] is None and few_low["best"]["few"] == [2, 6]
    assert few_low["months"]["2027-02"][3] == [2, 6] and len(all_low["months"]["2027-02"]) == 3
    assert few_low["score"] < all_low["score"] - 40


def test_price_history_compares_the_same_sites() -> None:
    def check(day: int, hour: int = 4, **sites: float) -> Check:
        return Check(f"2026-12-{day}T{hour:02}:00:00+00:00", sites)

    checks = [
        check(10, A=100, B=102),
        check(13, A=100, B=102, New=80, New2=81),  # cheaper sites appear: nobody cut a price
        check(16),  # nothing listed
        check(17, 4, A=1, B=1),
        check(17, 9, A=110, B=112),  # the last check of a day stands for it
        check(20, B=112, C=90),  # one site in common
    ]
    stay = site._stay("2027-02-03", checks[-1], checks)
    assert stay["moves"] == [("2026-12-13", 0.0), ("2026-12-17", 10.0), ("2026-12-20", None)]
    assert "moves" not in site._stay("2027-02-03", checks[0], checks[:1])


def test_price_history_shows_no_fall_that_no_site_made() -> None:
    """A Goa hotel, 16 Mar 2027: Vio.com went up to within 5% of the others, so the price two sites
    agree on went from 33,752 to 32,592 while nobody cut theirs."""
    rest = {"Booking.com": 33752, "Agoda.com": 33752, "Trip.com": 34188}
    checks = [
        Check("2026-12-10T04:00:00+00:00", {**rest, "Vio.com": 30000}),
        Check("2026-12-17T04:00:00+00:00", {**rest, "Vio.com": 32592}),
        Check("2026-12-24T04:00:00+00:00", {s: p * 0.9 for s, p in rest.items()}),
    ]
    assert [c.quote.total for c in checks[:2]] == [33752, 32592]
    moves = site._stay("2027-03-16", checks[-1], checks)["moves"]
    assert moves == [("2026-12-17", 0.0), ("2026-12-24", -10.0)]


def test_no_reliable_price_is_not_nothing_on_sale() -> None:
    check = Check("2026-12-29T04:00:00+00:00", {}, dummies={"A": 1467056})
    stay = site._stay("2027-04-20", check, [check])
    assert stay["p"] is None and stay["dummies"] == {"A": 1467056} and "moves" not in stay


def test_empty_data_still_builds(tmp_path: Path) -> None:
    site.write_site(CFG, tmp_path, tmp_path / "out", START)
    index = json.loads((tmp_path / "out/finder.json").read_text())
    assert index["hotels"] == [] and index["drops"] == [] and len(index["places"]) == 2


def test_files_of_removed_places_are_cleared(tmp_path: Path) -> None:
    old = tmp_path / "out/places/atlantis.json"
    old.parent.mkdir(parents=True)
    old.write_text("{}")
    site.write_site(CFG, tmp_path, tmp_path / "out", START)
    assert not old.exists() and (tmp_path / "out/places/goa.json").exists()


def test_area_comes_from_the_link() -> None:
    url = "https://www.tripadvisor.com/Hotel_Review-g298082-d1-Reviews-La_Siesta-Hoi_An_Quang_Nam.html"
    assert site.area_of(url) == "Hoi An Quang Nam"
    assert site.area_of("https://example.com") == ""
