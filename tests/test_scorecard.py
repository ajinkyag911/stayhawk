from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from hotelwatch import cli, clock, scorecard
from hotelwatch.collect import catalog_path, write_json
from hotelwatch.config import load_finder_config
from hotelwatch.observations import write_run

TODAY = date(2027, 2, 20)
RAW = {
    "weekly_max_nightly_inr": 20000,
    "locations": [
        {"id": "goa", "name": "Goa", "country": "India", "location_key": "g1"},
        {"id": "krabi", "name": "Krabi", "country": "Thailand", "location_key": "g2"},
        {"id": "rome", "name": "Rome", "country": "Italy", "location_key": "g3"},
    ],
}
CFG = load_finder_config(RAW)


def _row(place: str, n: int, ahead: int, ago: int, nightly: float | None, **kw: Any) -> dict:
    total = nightly and nightly * 4
    return {
        "key": f"{place}-{n}", "nights": 4, "adults": 2, "why": "scan",
        "check_in": (TODAY + timedelta(days=ahead)).isoformat(),
        "seen": f"{TODAY - timedelta(days=ago)}T04:00:00+00:00",
        "sites": {"A": total, "B": total} if total else {}, **kw,
    }  # fmt: skip


def _place(folder: Path, place: str, *, hotels: int = 10, more: list[dict] = ()) -> None:
    """Hotels at 3,000 a night and up, with eight prices each from the last month."""
    rows = [
        _row(place, n, ahead=5 + (n * 3 + i * 11) % 90, ago=20 + i, nightly=3000 + 500 * n)
        for n in range(hotels)
        for i in range(8)
    ]
    write_run(folder, place, "2027-02-20T04:00:00+00:00", [*rows, *more])
    keys = [f"{place}-{n}" for n in range(hotels)]
    write_json(catalog_path(folder, place), {"hotels": [{"key": k} for k in keys]})


def _audits(place: str, off: float, hotels: int = 10, ago: int = 2) -> list[dict]:
    """Forty random checks that found ``off`` times the usual price."""
    return [
        _row(place, n % hotels, 10 + n, ago, (3000 + 500 * (n % hotels)) * off, why="audit")
        for n in range(40)
    ]


def test_a_good_scan_passes(tmp_path: Path) -> None:
    _place(tmp_path, "goa", more=_audits("goa", 1.25))
    _place(tmp_path, "krabi", more=_audits("krabi", 1.1))
    _place(tmp_path, "rome", more=_audits("rome", 1.0))
    card = scorecard.measure(CFG, tmp_path, TODAY)
    assert card["hotels"] == 30 and card["places"] == 3
    assert card["asked"] == {
        "figure": 1.0, "of": 30, "mark": 0.95, "at_least": True, "result": "pass",
    }  # fmt: skip
    assert card["checked"]["figure"] == 1.0
    # An estimate of 100 for a price of 125 is 20% off.
    assert card["error"]["figure"] == pytest.approx(0.0909, abs=0.001)
    assert card["error"]["of"] == 120 and card["error"]["result"] == "pass"
    regions = {r: (x["figure"], x["result"]) for r, x in card["error_by_region"].items()}
    assert regions["India"] == (pytest.approx(0.2), "fail")
    assert regions["Asia"] == (pytest.approx(0.0909, abs=0.001), "pass")
    assert regions["Europe"] == (pytest.approx(0, abs=0.001), "pass")
    assert card["empty"]["figure"] == 0 and card["empty"]["of"] == 120
    text = scorecard.text(card)
    assert "20 Feb 2027: 30 hotels in 3 places" in text
    assert "All four marks are reached. Our estimates are over the mark in India." in text


def test_too_few_checks_and_empty_replies_fail(tmp_path: Path) -> None:
    _place(tmp_path, "goa")
    keys = [f"goa-{n}" for n in range(14)]  # four more, one of them never asked
    write_json(catalog_path(tmp_path, "goa"), {"hotels": [{"key": k} for k in keys]})
    more = [
        *(_row("goa", 10, ahead, 3, 5000) for ahead in (10, 20)),
        *(_row("goa", 11, ahead, 3, 60000) for ahead in (10, 20)),  # above the price range
        *(_row("goa", 12, ahead, 3, None) for ahead in (10, 20)),
    ]
    write_run(tmp_path, "goa", "2027-02-20T09:00:00+00:00", more)
    card = scorecard.measure(CFG, tmp_path, TODAY)
    assert (card["asked"]["figure"], card["asked"]["result"]) == (13 / 14, "fail")
    assert (card["checked"]["figure"], card["checked"]["of"]) == (10 / 11, 11)
    assert (card["empty"]["figure"], card["empty"]["result"]) == (2 / 6, "fail")
    assert card["error"]["result"] == "not enough data"
    assert "Not good enough yet: hotels asked, empty replies." in scorecard.text(card)


def test_an_estimate_only_knows_what_came_before(tmp_path: Path) -> None:
    """Neither the audits nor anything seen on their day or later may help the estimate."""
    late = [_row("goa", n, 10 + i, 2, 9000) for n in range(10) for i in range(40)]
    _place(tmp_path, "goa", more=_audits("goa", 1.25) + _audits("goa", 1.25, ago=9) + late)
    card = scorecard.measure(CFG, tmp_path, TODAY)
    assert card["error"]["figure"] == pytest.approx(0.2) and card["error"]["of"] == 80


def test_prices_without_an_estimate_are_counted(tmp_path: Path) -> None:
    new = [_row("goa", 50 + n, 10 + n, 2, 5000, why="audit") for n in range(3)]
    _place(tmp_path, "goa", more=_audits("goa", 1.0) + new)
    old = [_row("goa", n, 40, 14, 5000, why="audit") for n in range(5)]  # too long ago
    write_run(tmp_path, "goa", "2027-02-20T09:00:00+00:00", old)
    card = scorecard.measure(CFG, tmp_path, TODAY)
    assert (card["error"]["of"], card["error"]["without_estimate"]) == (40, 3)
    assert "3 random checks had a price but no estimate." in scorecard.text(card)


def test_find_check_prints_the_card(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.setattr(clock, "today", lambda: TODAY)
    config = tmp_path / "finder.json"
    write_json(config, RAW)
    args = ["--finder-config", str(config), "--finder-dir", str(tmp_path), "find", "check"]
    assert cli.main(args) == 0
    out = capsys.readouterr().out
    assert "Hotels asked at least once" in out and "Too early to say" in out
