from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from finder_fakes import CONFIG, FakeXotelo
from hotelwatch import cli, clock
from hotelwatch.models import Reading
from hotelwatch.providers.base import ProviderError


class FakeProvider:
    name = "swiftbook"

    def __init__(self, price: float | None = 40036.0, fail: bool = False) -> None:
        self.price = price
        self.fail = fail
        self.calls = 0

    def fetch(self, target) -> Reading:
        self.calls += 1
        if self.fail:
            raise ProviderError("boom")
        return Reading(
            target_id=target.id,
            observed_at=Reading.now(),
            currency="INR",
            available=True,
            price=self.price,
            price_after_tax=self.price * 1.18,
            plan_name="Plan",
            plan_rate_id="1",
            promo=None,
        )

    @classmethod
    def matches_url(cls, url: str) -> bool:
        return True


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    watchlist = {
        "targets": [
            {
                "id": "palm",
                "name": "Palm",
                "url": "https://www.swiftbook.io/inst/#home?propertyId=x==&JDRN=Y",
                "provider": "swiftbook",
                "room": "Room",
                "check_in": "2027-01-29",
                "check_out": "2027-02-02",
                "alert_below": 36000,
            }
        ],
        "scans": [
            {
                "id": "palm-scan",
                "name": "Palm scan",
                "url": "https://www.swiftbook.io/inst/#home?propertyId=x==&JDRN=Y",
                "provider": "swiftbook",
                "room": "Room",
                "nights": 4,
                "from": "2026-12-01",
                "to": "2026-12-03",
            }
        ],
    }
    (tmp_path / "watchlist.json").write_text(json.dumps(watchlist))
    return tmp_path


def _argv(ws: Path, *extra: str) -> list[str]:
    return [
        "--watchlist", str(ws / "watchlist.json"),
        "--history", str(ws / "data/history.jsonl"),
        "--scans", str(ws / "data/scans.jsonl"),
        "--site", str(ws / "docs/data/history.json"),
        *extra,
    ]  # fmt: skip


def test_validate_ok(workspace: Path, capsys) -> None:
    assert cli.main(_argv(workspace, "validate")) == 0
    out = capsys.readouterr().out
    assert "1 target(s), 1 scan(s) valid" in out
    assert "3 dates" in out


def test_validate_bad_json(workspace: Path) -> None:
    (workspace / "watchlist.json").write_text("{nope")
    assert cli.main(_argv(workspace, "validate")) == 2


def test_run_writes_history_site_and_alerts(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(price=35000.0))
    monkeypatch.setattr(cli, "send_ntfy", lambda alerts: False)
    alerts = workspace / "data/alerts.json"
    rc = cli.main(_argv(workspace, "run", "--alerts", str(alerts)))
    assert rc == 0
    assert (workspace / "data/history.jsonl").read_text().count("\n") == 1
    data = json.loads((workspace / "docs/data/history.json").read_text())
    assert data["targets"][0]["stats"]["current"] == 35000.0
    assert data["targets"][0]["stats"]["below_alert"] is True
    assert data["scans"][0]["latest"] is None
    assert [a["kind"] for a in json.loads(alerts.read_text())] == ["threshold"]


def test_run_clears_stale_alerts_file(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(price=40036.0))
    alerts = workspace / "data/alerts.json"
    alerts.parent.mkdir()
    alerts.write_text("[]")
    cli.main(_argv(workspace, "run", "--alerts", str(alerts)))
    assert not alerts.exists()


def test_run_dry_run_writes_nothing(workspace: Path, monkeypatch, capsys) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider())
    rc = cli.main(_argv(workspace, "run", "--dry-run"))
    assert rc == 0
    assert not (workspace / "data/history.jsonl").exists()
    assert '"price": 40036.0' in capsys.readouterr().out


def test_run_reports_provider_failure(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(fail=True))
    rc = cli.main(_argv(workspace, "run"))
    assert rc == 1
    assert not (workspace / "data/history.jsonl").exists()
    # The site file is still rebuilt so the page never goes stale on a transient failure.
    assert (workspace / "docs/data/history.json").exists()


def test_scan_writes_results_and_site(workspace: Path, monkeypatch) -> None:
    provider = FakeProvider(price=50000.0)
    monkeypatch.setattr(cli, "get_provider", lambda name: provider)
    rc = cli.main(_argv(workspace, "scan"))
    assert rc == 0
    assert provider.calls == 3
    rows = (workspace / "data/scans.jsonl").read_text().strip().splitlines()
    assert len(rows) == 1
    data = json.loads((workspace / "docs/data/history.json").read_text())
    block = data["scans"][0]
    assert len(block["latest"]["points"]) == 3
    assert block["history"][0]["min"] == 50000.0


def test_scan_only_filter_and_unknown_id(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider())
    assert cli.main(_argv(workspace, "scan", "--only", "nope")) == 2
    assert cli.main(_argv(workspace, "scan", "--only", "palm-scan", "--dry-run")) == 0
    assert not (workspace / "data/scans.jsonl").exists()


def test_scan_with_no_data_fails(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(fail=True))
    assert cli.main(_argv(workspace, "scan")) == 1


def test_build_writes_site_from_stored_data(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(price=35000.0))
    monkeypatch.setattr(cli, "send_ntfy", lambda alerts: False)
    assert cli.main(_argv(workspace, "run", "--alerts", str(workspace / "a.json"))) == 0
    site = workspace / "docs/data/history.json"
    site.unlink()
    assert cli.main(_argv(workspace, "build")) == 0
    data = json.loads(site.read_text())
    assert data["targets"][0]["stats"]["current"] == 35000.0


def test_show_without_history(workspace: Path, capsys) -> None:
    assert cli.main(_argv(workspace, "show")) == 0
    out = capsys.readouterr().out
    assert "no readings yet" in out
    assert "no results yet" in out


class BlockedFake(FakeProvider):
    def fetch(self, target) -> Reading:
        from hotelwatch.http import BlockedError

        self.calls += 1
        raise BlockedError("HTTP 403 (bot check) from u")


def test_run_blocked_does_not_fail_the_job(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: BlockedFake())
    assert cli.main(_argv(workspace, "run")) == 0


def test_scan_blocked_out_keeps_previous_results(workspace: Path, monkeypatch) -> None:
    monkeypatch.setattr(cli, "get_provider", lambda name: FakeProvider(price=50000.0))
    assert cli.main(_argv(workspace, "scan")) == 0
    monkeypatch.setattr(cli, "get_provider", lambda name: BlockedFake())
    assert cli.main(_argv(workspace, "scan")) == 0
    rows = (workspace / "data/scans.jsonl").read_text().strip().splitlines()
    assert len(rows) == 1  # the blocked run was not stored


def test_past_stays_and_dates_are_not_requested(workspace: Path, monkeypatch) -> None:
    provider = FakeProvider(price=50000.0)
    monkeypatch.setattr(cli, "get_provider", lambda name: provider)
    monkeypatch.setattr(clock, "today", lambda: date(2026, 12, 3))
    assert cli.main(_argv(workspace, "scan")) == 0
    assert provider.calls == 1  # only 3 Dec is still ahead in the 1-3 Dec window

    provider.calls = 0
    monkeypatch.setattr(clock, "today", lambda: date(2027, 2, 3))
    assert cli.main(_argv(workspace, "scan")) == 0  # a finished window is not a failure
    assert cli.main(_argv(workspace, "run")) == 0  # nor is a stay that has begun
    assert provider.calls == 0


def test_one_crashing_target_does_not_lose_the_others(workspace: Path, monkeypatch) -> None:
    wl = json.loads((workspace / "watchlist.json").read_text())
    wl["targets"].append({**wl["targets"][0], "id": "second", "provider": "other"})
    (workspace / "watchlist.json").write_text(json.dumps(wl))

    class Crashing(FakeProvider):
        def fetch(self, target) -> Reading:
            raise KeyError("RoomId")

    fakes = {"swiftbook": Crashing(), "other": FakeProvider(price=50000.0)}
    monkeypatch.setattr(cli, "get_provider", fakes.__getitem__)
    assert cli.main(_argv(workspace, "run")) == 1
    rows = (workspace / "data/history.jsonl").read_text().splitlines()
    assert [json.loads(r)["target_id"] for r in rows] == ["second"]


def test_scan_results_are_saved_one_scan_at_a_time(workspace: Path, monkeypatch) -> None:
    wl = json.loads((workspace / "watchlist.json").read_text())
    wl["scans"].append({**wl["scans"][0], "id": "slow", "provider": "other"})
    (workspace / "watchlist.json").write_text(json.dumps(wl))

    class Killed(FakeProvider):
        def fetch(self, target) -> Reading:
            raise KeyboardInterrupt  # the job ran out of time

    fakes = {"swiftbook": FakeProvider(price=50000.0), "other": Killed()}
    monkeypatch.setattr(cli, "get_provider", fakes.__getitem__)
    with pytest.raises(KeyboardInterrupt):
        cli.main(_argv(workspace, "scan"))
    rows = (workspace / "data/scans.jsonl").read_text().splitlines()
    assert [json.loads(r)["scan_id"] for r in rows] == ["palm-scan"]


def test_run_saves_each_reading_as_it_arrives(workspace: Path, monkeypatch) -> None:
    wl = json.loads((workspace / "watchlist.json").read_text())
    wl["targets"].append({**wl["targets"][0], "id": "second"})
    (workspace / "watchlist.json").write_text(json.dumps(wl))

    class CutShort(FakeProvider):
        calls = 0

        def fetch(self, target):
            CutShort.calls += 1
            if CutShort.calls == 2:
                raise KeyboardInterrupt  # what a job hitting its time limit looks like
            return super().fetch(target)

    monkeypatch.setattr(cli, "get_provider", lambda name: CutShort(price=35000.0))
    alerts = workspace / "data/alerts.json"
    with pytest.raises(KeyboardInterrupt):
        cli.main(_argv(workspace, "run", "--alerts", str(alerts)))
    assert (workspace / "data/history.jsonl").read_text().count("\n") == 1
    assert json.loads(alerts.read_text())[0]["kind"] == "threshold"


def test_find_fetch_merge_and_build(tmp_path: Path, monkeypatch) -> None:
    raw = json.loads((Path(__file__).parent.parent / "watchlist.example.json").read_text())
    (tmp_path / "watchlist.json").write_text(json.dumps({**raw, "targets": []}))
    (tmp_path / "finder.json").write_text(json.dumps(CONFIG))
    fake = FakeXotelo({n: 4000 + 1000 * n for n in range(1, 7)})
    monkeypatch.setattr(cli, "fetch_json", fake)
    obs = tmp_path / "obs-goa.json"
    fetch = ["find", "fetch", "--location", "goa", "--out", str(obs), "--spacing", "0"]
    assert cli.main(_argv(tmp_path, *fetch)) == 0
    run = json.loads(obs.read_text())
    assert run["observations"] and len(run["catalog"]["hotels"]) == 4
    strange = tmp_path / "obs-atlantis.json"
    strange.write_text(json.dumps({**run, "location": "atlantis"}))
    broken = tmp_path / "obs-broken.json"
    broken.write_text("{")
    merge = ["find", "merge", str(strange), str(broken), str(obs)]
    assert cli.main(_argv(tmp_path, *merge)) == 0
    index = json.loads((tmp_path / "docs/data/finder.json").read_text())
    assert len(index["hotels"]) == 4
    place = tmp_path / "docs/data/places/goa.json"
    place.unlink()
    assert cli.main(_argv(tmp_path, "build")) == 0
    assert place.exists() and (tmp_path / "docs/data/history.json").exists()
    # The next day follows the same hotels without listing the place again.
    fake.calls.clear()
    assert cli.main(_argv(tmp_path, *fetch)) == 0
    assert not [e for e, _ in fake.calls if e == "list"]
    assert cli.main(_argv(tmp_path, "find", "merge", str(strange))) == 1
    fetch[3] = "bali"
    assert cli.main(_argv(tmp_path, *fetch)) == 2


def test_find_fetch_fails_when_every_request_does(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "finder.json").write_text(json.dumps(CONFIG))
    monkeypatch.setattr(cli, "fetch_json", FakeXotelo({1: 5000}))
    obs = tmp_path / "obs.json"
    fetch = ["find", "fetch", "--location", "goa", "--out", str(obs), "--spacing", "0"]
    assert cli.main(_argv(tmp_path, *fetch)) == 0
    cli.main(_argv(tmp_path, "find", "merge", str(obs)))
    monkeypatch.setattr(cli, "fetch_json", FakeXotelo({1: 5000}, fail_on={1}))
    assert cli.main(_argv(tmp_path, *fetch)) == 1
    assert cli.main(_argv(tmp_path, *fetch, "--max-minutes", "0")) == 1  # no time, no prices
