from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

import pytest

from hotelwatch import waiting
from hotelwatch.observations import write_run
from hotelwatch.pricelog import Check, HotelLog

SINCE = date(2026, 11, 14)


def _check(day: date, price: float | None, why: str = "sweep") -> Check:
    return Check(f"{day}T04:00:00+00:00", {"A": price, "B": price * 1.01} if price else {}, why)


def _archive(windows: int, after: float | None, hotels: int = 120) -> dict[str, HotelLog]:
    """Each window has a stay that sat at 100, goes to 120 as it starts, then to ``after``."""
    stays = {}
    for w in range(1, windows + 1):
        start = SINCE + timedelta(days=21 * w)
        earlier = [
            _check(start - timedelta(days=n), p) for n, p in ((19, 100), (14, 100), (7, 100))
        ]
        stays[(start + timedelta(days=40)).isoformat()] = [
            *earlier, _check(start, 120), _check(start + timedelta(days=14), after),
        ]  # fmt: skip
    return {f"h{i}": HotelLog(stays=dict(stays)) for i in range(hotels)}


def _run(folder: Path, logs: dict[str, HotelLog], today: date) -> dict:
    write_run(folder, "goa", f"{SINCE}T04:00:00+00:00", [{"key": "a", "check_in": "", "seen": ""}])
    waiting.update(folder, lambda: logs, today)
    return waiting.summary(folder)


def _end(windows: int) -> date:
    return SINCE + timedelta(days=21 * windows + waiting.SETTLE_DAYS)


def test_advice_stays_off_until_proven(tmp_path: Path) -> None:
    few = _run(tmp_path / "few", _archive(3, 100), _end(3))
    assert few["windows"] == 3 and not few["ready"] and few["saved_pct"] == 16.7
    assert few["ready_on"] == "2027-06-15" == _end(10).isoformat()
    good = _run(tmp_path / "good", _archive(12, 100), _end(12))
    assert good["ready"] and good["windows_won"] == good["windows_with_signal"] == 11
    assert good["hotels"] == 120
    assert not _run(tmp_path / "small", _archive(12, 100, 50), _end(12))["ready"]
    assert not _run(tmp_path / "worse", _archive(12, 125), _end(12))["ready"]
    sold_out = _run(tmp_path / "gone", _archive(12, None), _end(12))
    assert sold_out["saved_pct"] == -25.0 and not sold_out["ready"]


def test_a_window_is_scored_once_and_kept(tmp_path: Path) -> None:
    """Later runs only load recent months, so an old result must not be worked out again."""
    logs = _archive(12, 100)
    assert _run(tmp_path, logs, _end(4))["windows"] == 4
    kept = json.loads(waiting.waiting_path(tmp_path).read_text())["windows"]

    def unwanted() -> dict[str, HotelLog]:
        raise AssertionError("nothing has ended, so nothing needs loading")

    assert waiting.update(tmp_path, unwanted, _end(5) - timedelta(days=1)) == 0
    # From here on the archive's first months are out of reach, as they are in a real run.
    recent = {
        k: HotelLog(stays={d: c for d, c in log.stays.items() if d >= "2027-04-01"})
        for k, log in logs.items()
    }
    for w in range(5, 12):
        assert waiting.update(tmp_path, lambda: recent, _end(w)) == 1
    now = json.loads(waiting.waiting_path(tmp_path).read_text())
    assert now["windows"][:4] == kept and len(now["windows"]) == 11
    assert waiting.summary(tmp_path)["since"] == SINCE.isoformat()


def test_a_price_we_set_aside_is_not_sold_out() -> None:
    start = SINCE + timedelta(days=21)
    logs = _archive(1, None, hotels=1)
    assert waiting.score_window(logs, start)["saved"] == -waiting.SOLD_OUT_LOSS
    for checks in logs["h0"].stays.values():
        checks[-1] = Check(checks[-1].seen, {}, dummies={"A": 200000, "B": 200000})
    assert waiting.score_window(logs, start)["stays"] == 0


def test_stays_checked_every_fortnight_are_scored() -> None:
    start = SINCE + timedelta(days=21)
    for late in (0, 13):  # the last check before a window can be almost a fortnight old
        turns = [(-42, 100), (-28, 100), (-14, 100), (0, 120), (14, 90)]
        checks = [_check(start + timedelta(days=n - late), p) for n, p in turns]
        logs = {"h": HotelLog(stays={(start + timedelta(days=60)).isoformat(): checks})}
        assert waiting.score_window(logs, start)["saved"] == 0.25
    checks.pop(3)  # nothing for a month before
    assert waiting.score_window(logs, start)["stays"] == 0


def test_a_stay_picked_for_being_cheap_does_not_count() -> None:
    """It goes back to normal, which is no price to wait on."""
    start = SINCE + timedelta(days=21)
    logs = _archive(1, 100, hotels=1)
    assert waiting.score_window(logs, start)["stays"] == 1
    for checks in logs["h0"].stays.values():
        checks[:3] = [Check(c.seen, c.sites, "recheck") for c in checks[:3]]
    assert waiting.score_window(logs, start)["stays"] == 0


def test_nothing_on_file(tmp_path: Path) -> None:
    assert waiting.update(tmp_path, dict, SINCE) == 0
    assert waiting.summary(tmp_path) == {
        "since": None, "windows": 0, "needed": 10, "ready_on": None, "ready": False, "stays": 0,
        "hotels": 0, "windows_with_signal": 0, "windows_won": 0, "saved_pct": None,
    }  # fmt: skip


@pytest.mark.parametrize(("days", "windows"), [(23, 0), (24, 1), (44, 1), (45, 2)])
def test_a_window_counts_a_few_days_after_it_ends(tmp_path: Path, days: int, windows: int) -> None:
    assert _run(tmp_path, {}, SINCE + timedelta(days=days))["windows"] == windows
