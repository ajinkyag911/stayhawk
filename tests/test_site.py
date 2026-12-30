from __future__ import annotations

import json
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from hotelwatch import site
from hotelwatch.collect import catalog_path, write_json
from hotelwatch.config import load_finder_config
from hotelwatch.observations import write_run
from hotelwatch.pricelog import Check, HotelLog
from hotelwatch.pricing import PriceModel, SeasonModel

CFG = load_finder_config(
    {
        "min_rating": 4.0,
        "min_reviews": 200,
        "other_nights": [2, 7],
        "shown_rechecks": 3,
        "locations": [
            {"id": "goa", "name": "Goa", "country": "India", "location_key": "g297604"},
            {"id": "langkawi", "name": "Langkawi", "country": "Malaysia", "location_key": "g2"},
        ],
    }
)
TODAY = date(2027, 1, 10)
Price = Callable[[date, int], float]


def _day(ahead: int) -> str:
    return (TODAY + timedelta(days=ahead)).isoformat()


def _price(base: float) -> Price:
    """A night's price, with a dear first fortnight and a weekly wobble."""

    def nightly(check_in: date, nights: int) -> float:
        season = 1.6 if check_in < date(2027, 1, 15) else 1.0
        return base * season * (1 + 0.02 * (check_in.toordinal() % 7)) * (0.9 if nights == 7 else 1)

    return nightly


def _key(n: int) -> str:
    return f"g297604-d{n}"


def _hotel(n: int, **about: Any) -> dict[str, Any]:
    return {
        "key": _key(n), "name": f"Hotel {n}", "type": "Hotel", "rating": 4.8 - n * 0.01,
        "reviews": 1000 * n, "image": f"https://img/{n}.jpg", "lat": 15.0, "lng": 74.0,
        "url": f"https://www.tripadvisor.com/Hotel_Review-g3-d{n}-Reviews-Hotel_{n}-Calangute.html",
        **about,
    }  # fmt: skip


def _check(n: int, ahead: int, nightly: float, ago: int = 0, **kw: Any) -> dict[str, Any]:
    """An archive row: hotel ``n``, a check-in so many days ahead, checked so many days ago."""
    total = round(nightly * kw.get("nights", 4))
    return {
        "key": _key(n), "check_in": _day(ahead), "nights": 4, "adults": 2, "why": "scan",
        "sites": {"Agoda.com": total, "Booking.com": round(total * 1.02)},
        "seen": f"{TODAY - timedelta(days=ago)}T04:21:33+00:00", **kw,
    }  # fmt: skip


def _usual_checks(n: int, price: Price) -> list[dict[str, Any]]:
    """Every fifth check-in, seen a fortnight apart, the last time within a week."""
    rows = []
    for i in range(25):
        ahead = 3 + 5 * i + n % 5
        for ago in (14 + i % 7, i % 7):
            for nights in (4, 2, 7) if i == 6 and ago < 14 else (4,):
                rate = price(TODAY + timedelta(days=ahead), nights)
                why = "sweep" if nights == 4 else "length"
                rows.append(_check(n, ahead, rate, ago, nights=nights, why=why))
    return rows


def _build(
    folder: Path, more: list[dict[str, Any]] = (), hotels: list[dict[str, Any]] = (),
    prices: dict[int, Price] | None = None,
) -> dict[str, Any]:  # fmt: skip
    """Sixteen ordinary hotels in Goa, with ``more`` checks and ``hotels``. ``prices`` replaces what
    a hotel charges, or leaves it out with None."""
    usual = {n: _price(4000 + 500 * n) for n in range(1, 17)} | (prices or {})
    rows = [r for n, price in usual.items() if price for r in _usual_checks(n, price)]
    write_run(folder, "goa", "2027-01-10T04:00:00+00:00", [*rows, *more])
    listed = [*(_hotel(n) for n in range(1, 17)), *hotels]
    write_json(catalog_path(folder, "goa"), {"location": "goa", "hotels": listed})
    shown = site.write_site(CFG, folder, folder / "out", TODAY)
    (folder / "shown.json").write_text(json.dumps(shown))
    return json.loads((folder / "out/finder.json").read_text())


ROW = ("key", "name", "rating", "reviews", "usual", "dates", "spread", "score", "peers", "best",
       "months")  # fmt: skip
BEST = ("d", "p", "site", "seen", "usual", "label", "trust", "fall", "few", "thin")


def _rows(index: dict[str, Any], place: str = "goa") -> dict[int, dict[str, Any]]:
    """The place's rows by hotel number, with names put back."""
    out = {}
    for values in index["hotels"][place]:
        h = dict(zip(ROW, values, strict=True))
        if h["best"]:
            h["best"] = dict(zip(BEST, h["best"], strict=False))
        out[int(h["key"].split("-d")[1])] = h
    return out


@pytest.fixture(scope="module")
def built(tmp_path_factory) -> tuple[dict, Path]:
    folder = tmp_path_factory.mktemp("site")
    return _build(folder), folder


def test_index_contract(built) -> None:
    index, _ = built
    assert index["format"] == 2 and index["bar"] == {"rating": 4.0, "reviews": 200}
    assert index["from"] == "2027-01-11" and index["to"] == "2027-05-10"
    assert index["checks"] == 16 * 50 and index["waiting"]["ready"] is False
    goa, langkawi = index["places"]
    assert goa["hotels"] == goa["priced"] == 16 and goa["updated"] == "2027-01-10T04:21:33+00:00"
    assert goa["since"] == "2027-01-10"  # the first file
    assert goa["recent"]["pct"] == 0.0 and goa["recent"]["days"] == 14 and "week" not in goa
    assert "drops" not in goa and goa["range"][0] < 0 < goa["range"][1]
    # 10% off, and the cheapest check-in is a little below the usual price of the nights after it.
    assert 0.86 < goa["lengths"]["7"] < 0.95
    assert langkawi["hotels"] == langkawi["priced"] == 0 and langkawi["usual"] is None
    assert langkawi["months"] == {} and langkawi["since"] is None and langkawi["range"] == [0, 0]
    assert index["hotels"]["langkawi"] == []


def test_hotel_rows(built) -> None:
    index, _ = built
    rows = index["hotels"]["goa"]
    assert all(len(r) == len(ROW) for r in rows)
    assert [r[7] for r in rows] == sorted((r[7] for r in rows), reverse=True)
    h = _rows(index)[4]
    assert (h["name"], h["rating"], h["reviews"], h["dates"]) == ("Hotel 4", 4.76, 4000, 25)
    assert h["usual"] == pytest.approx(6300, rel=0.05) and h["usual"] % 10 == 0
    assert 0 < h["spread"] < 0.1 and h["peers"] > h["usual"]
    best = h["best"]
    assert best["d"] >= "2027-01-15"  # never in the dear fortnight
    assert best["site"] == "Agoda.com" and best["label"] == "typical" and best["trust"] == "medium"
    assert best["seen"].endswith("T04:21Z") and len(best["seen"]) == 17
    assert list(best)[-1] == "trust"  # nothing more to say, so the rest is cut off


def test_months_have_only_prices_that_were_seen(built) -> None:
    index, folder = built
    for h in _rows(index).values():
        days = [m[0] for m in h["months"]]
        assert days == sorted(days) and len({d[:7] for d in days}) == len(days) >= 4
        assert [h["best"]["d"], h["best"]["p"]] in h["months"]
        stays = json.loads((folder / "out/places/goa.json").read_text())["hotels"][h["key"]][
            "stays"
        ]
        cheapest = min(s["p"] for s in stays if s["d"][:7] == days[1][:7])
        assert h["months"][1][1] == cheapest


def test_details_are_apart(built) -> None:
    index, folder = built
    details = json.loads((folder / "out/details.json").read_text())
    assert details["generated_at"] == index["generated_at"]
    assert details["hotels"].keys() == {r[0] for r in index["hotels"]["goa"]}
    kind, url, image, lat, lng, since = details["hotels"][_key(3)]
    assert kind == "Hotel" and "-d3-" in url and image == "https://img/3.jpg"
    assert (lat, lng, since) == (15.0, 74.0, "2026-12-21")  # the first check


def test_place_file_has_every_fresh_date(built) -> None:
    index, folder = built
    goa = json.loads((folder / "out/places/goa.json").read_text())
    hotel = goa["hotels"][_key(5)]
    stays = hotel["stays"]
    assert len(stays) == hotel["dates"] == 25
    assert [s["d"] for s in stays] == sorted(s["d"] for s in stays)
    assert all(s["sites"] and s["site"] == "Agoda.com" and s["ok"] for s in stays)
    assert any("moves" in s for s in stays)
    assert goa["levels"]["2027-01-13"] > 1.4 and goa["range"] == index["places"][0]["range"]
    levels = index["places"][0]["levels"]
    assert levels["from"] == min(goa["levels"])
    assert levels["v"][0] == round(goa["levels"][levels["from"]], 2)
    assert index["places"][1]["levels"] is None


def test_the_best_stays_are_left_for_the_next_run(built) -> None:
    index, folder = built
    shown = json.loads((folder / "shown.json").read_text())
    assert shown["at"] == index["generated_at"] and shown["stays"]["langkawi"] == []
    top = index["hotels"]["goa"][: CFG.shown_rechecks]
    assert shown["stays"]["goa"] == [[r[0], r[9][0]] for r in top] and len(top) == 3


def test_a_cut_shows_as_a_deal_and_a_drop(tmp_path: Path) -> None:
    cut = _price(4500)(TODAY + timedelta(days=39), 4) * 0.6
    index = _build(tmp_path, [_check(1, 39, cut, seen="2027-01-10T09:00:00+00:00")])
    top = _rows(index)[1]
    assert index["hotels"]["goa"][0][0] == top["key"] and top["best"]["label"] == "great"
    assert top["best"]["d"] == _day(39) and top["best"]["p"] < 0.7 * top["best"]["usual"]
    assert index["drops"][0]["key"] == top["key"] and index["drops"][0]["pct"] >= 35


@pytest.mark.parametrize(
    ("dates", "off", "label"), [(8, 0.6, "great"), (7, 0.6, None), (8, 0.73, "good"),
                                (8, 0.78, "typical")],
)  # fmt: skip
def test_a_deal_needs_eight_dates_and_a_quarter_off(tmp_path, dates, off, label) -> None:
    ahead = [10 + 9 * n for n in range(1, dates)]
    rows = [_check(1, a, _price(5000)(TODAY + timedelta(days=a), 4)) for a in ahead]
    rows.append(_check(1, 100, _price(5000)(TODAY + timedelta(days=100), 4) * off))
    h = _rows(_build(tmp_path, rows, prices={1: None}))[1]
    assert h["dates"] == dates and h["best"]["d"] == _day(100) and h["best"]["label"] == label


def test_a_fall_alone_is_no_deal(tmp_path: Path) -> None:
    """Down by a third on earlier checks, but those were dear: it is 15% under the usual price."""
    ahead = [10 + 9 * n for n in range(1, 10)]
    rows = [_check(1, a, _price(5000)(TODAY + timedelta(days=a), 4)) for a in ahead]
    usual = _price(5000)(TODAY + timedelta(days=100), 4)
    rows += [_check(1, 100, usual * 1.27, ago=n) for n in (3, 5, 7)]
    rows.append(_check(1, 100, usual * 0.85))
    best = _rows(_build(tmp_path, rows, prices={1: None}))[1]["best"]
    assert best["d"] == _day(100) and best["fall"] > 25 and best["label"] == "typical"


@pytest.mark.parametrize(("hotels", "label"), [(5, "great"), (4, None)])
def test_a_low_price_where_few_hotels_were_checked_gets_no_label(hotels: int, label) -> None:
    day = _day(40)
    checks = [Check(f"{TODAY}T04:00:00+00:00", {"Agoda.com": 60, "Booking.com": 61})]
    season = SeasonModel({"h": 100.0}, {day: 1.0}, {day: frozenset(map(str, range(hotels)))})
    model = PriceModel(season, {"h": 0.1}, -1.5, 1.5, {"h": 20})
    best = site._best(CFG, "h", HotelLog({day: checks}), {day: checks[0]}, model, TODAY)
    assert best["under"] == 40 and best["label"] == label and best["thin"] == int(label is None)


def test_a_lone_price_stands_in_for_a_month_without_a_better_one(tmp_path: Path) -> None:
    lone = {"Agoda.com": 9000}
    apart = {"Agoda.com": 9000, "Booking.com": 20000, "Trip.com": 30000}
    rows = [
        _check(1, 40, 5000), _check(1, 41, 0, sites=lone),
        _check(2, 40, 0, sites=lone), _check(2, 100, 0, sites=apart),
    ]  # fmt: skip
    found = _rows(_build(tmp_path, rows, prices={1: None, 2: None}))
    assert found[1]["months"] == [[_day(40), 20000]]
    assert found[2]["months"] == [[_day(40), 9000, [1, 1]], [_day(100), 20000, [1, 3]]]


def test_one_price_is_enough_for_a_row(tmp_path: Path) -> None:
    index = _build(tmp_path, [_check(1, 40, 5000)], prices={1: None})
    h, known = _rows(index)[1], _rows(index)[2]
    assert h["dates"] == 1 and h["usual"] == pytest.approx(5000, rel=0.1)
    assert h["spread"] > known["spread"]  # one price says less, so its range is wider
    assert h["best"]["p"] == 20000 and h["best"]["label"] == "typical"
    assert h["months"] == [[_day(40), 20000]]


def test_a_stay_beyond_the_horizon_is_a_last_resort(tmp_path: Path) -> None:
    far = [_check(1, 150, 3000), _check(2, 150, 3000)]
    rows = _rows(_build(tmp_path, [*far, _check(1, 100, 5000)], prices={1: None, 2: None}))
    assert rows[1]["best"]["d"] == _day(100)
    assert rows[2]["best"]["d"] == _day(150)


def test_hotels_without_a_recent_price_get_no_row(tmp_path: Path) -> None:
    rows = [
        _check(1, 40, 5000, ago=61),
        _check(2, 40, 5000, sites={}),
        # A dear hotel is only asked every two months. Its stay has passed, its price level hasn't.
        _check(3, -5, 40000, ago=50),
    ]
    index = _build(tmp_path, rows, prices={1: None, 2: None, 3: None})
    found = _rows(index)
    assert 1 not in found and 2 not in found and found[3]["usual"] == 40000
    assert found[3]["best"] is None and found[3]["months"] == [] and found[3]["score"] == 0
    assert index["places"][0]["hotels"] == 16 and index["places"][0]["priced"] == 14
    details = json.loads((tmp_path / "out/details.json").read_text())["hotels"]
    place = json.loads((tmp_path / "out/places/goa.json").read_text())["hotels"]
    assert details.keys() == place.keys() == {h["key"] for h in found.values()}


def test_hotels_below_the_bar_are_not_shown(tmp_path: Path) -> None:
    """One can stay in the comparison group after its rating has slipped."""
    slipped = [_hotel(17, rating=3.9, panel=True), _hotel(18, reviews=150), _hotel(19)]
    drops = [_check(n, a, 3000, seen="2027-01-10T09:00:00+00:00") for n, a in ((17, 40), (19, 42))]
    prices = dict.fromkeys((17, 18, 19), _price(5000))
    index = _build(tmp_path, drops, slipped, prices)
    assert _rows(index).keys() == {*range(1, 17), 19}
    assert index["places"][0]["hotels"] == 19
    assert [d["key"] for d in index["drops"]] == [_key(19)]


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


def test_a_cheap_few_get_no_label_but_keep_the_price(tmp_path: Path) -> None:
    """The same cut on every site is a great deal; on two of six it is only a price to check."""
    full = round(_price(6500)(TODAY + timedelta(days=43), 4) * 4)

    def cut(n_low: int) -> dict[str, Any]:
        sites = {s: full * (0.6 if i < n_low else 1.0) for i, s in enumerate("ABCDEF")}
        row = _check(5, 43, 0, sites=sites, seen="2027-01-10T09:00:00+00:00")
        return _rows(_build(tmp_path / str(n_low), [row]))[5]

    all_low, few_low = cut(6), cut(2)
    assert all_low["best"]["d"] == few_low["best"]["d"] == _day(43)
    assert all_low["best"]["p"] == few_low["best"]["p"]
    assert all_low["best"]["label"] == "great" and "few" not in all_low["best"]
    assert few_low["best"]["label"] is None and few_low["best"]["few"] == [2, 6]
    assert "thin" not in few_low["best"]
    total = few_low["best"]["p"]
    assert [_day(43), total, [2, 6]] in few_low["months"] and [_day(43), total] in all_low["months"]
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
    shown = site.write_site(CFG, tmp_path, tmp_path / "out", TODAY)
    index = json.loads((tmp_path / "out/finder.json").read_text())
    assert index["hotels"] == {"goa": [], "langkawi": []} and index["drops"] == []
    assert len(index["places"]) == 2
    assert json.loads((tmp_path / "out/details.json").read_text())["hotels"] == {}
    assert shown["stays"] == {"goa": [], "langkawi": []}


def test_files_of_removed_places_are_cleared(tmp_path: Path) -> None:
    old = tmp_path / "out/places/atlantis.json"
    old.parent.mkdir(parents=True)
    old.write_text("{}")
    site.write_site(CFG, tmp_path, tmp_path / "out", TODAY)
    assert not old.exists() and (tmp_path / "out/places/goa.json").exists()
