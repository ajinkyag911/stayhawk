from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from finder_fakes import CONFIG, FakeXotelo, listing
from hotelwatch import cli, clock, collect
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


def _finder(ws: Path, monkeypatch, fake: FakeXotelo) -> list[str]:
    """A finder folder and the fetch command for it."""
    (ws / "finder.json").write_text(json.dumps(CONFIG))
    monkeypatch.setattr(cli, "fetch_json", fake)
    return _argv(ws, "find", "fetch", "--out", str(ws / "obs"), "--spacing", "0")


def _places() -> dict[str, list]:
    return {
        "g297604": [listing(n, 4.6, 1000) for n in range(1, 7)],
        "g298283": [listing(n, 4.6, 1000, area="g298283") for n in range(11, 17)],
    }


def _runs(ws: Path) -> dict[str, dict]:
    return {p.stem: json.loads(p.read_text()) for p in sorted((ws / "obs").glob("*.json"))}


PRICES = {n: 4000 + 1000 * n for n in range(1, 20)}


def test_find_fetch_writes_a_file_for_each_place(tmp_path: Path, monkeypatch) -> None:
    fake = FakeXotelo(PRICES, _places())
    fetch = _finder(tmp_path, monkeypatch, fake)
    assert cli.main(fetch) == 0
    runs = _runs(tmp_path)
    assert set(runs) == {"goa", "langkawi"}
    assert all(r["observations"] and len(r["catalog"]["hotels"]) == 5 for r in runs.values())
    for run in runs.values():
        collect.merge_run(tmp_path / "data/finder", run)
    # The next day follows the same hotels without listing the places again, unless told to.
    monkeypatch.setattr(clock, "today", lambda: date(2026, 11, 16))
    fake.calls.clear()
    assert cli.main(fetch) == 0
    assert fake.rate_calls() and not [e for e, _ in fake.calls if e == "list"]
    fake.calls.clear()
    assert cli.main([*fetch, "--refresh-lists"]) == 0
    assert [e for e, _ in fake.calls].count("list") == 2


def test_find_fetch_for_some_places(tmp_path: Path, monkeypatch, capsys) -> None:
    listings = _places()
    listings["g297604"] = [listing(n, 4.6, 1000) for n in range(1, 200)]
    fake = FakeXotelo(dict.fromkeys(range(1, 200), 5000), listings)
    fetch = _finder(tmp_path, monkeypatch, fake)
    assert cli.main([*fetch, "--only", "goa"]) == 0
    assert set(_runs(tmp_path)) == {"goa"}
    assert len(fake.calls) == CONFIG["requests_per_day"] / 2  # one of two places
    assert cli.main([*fetch, "--only", "goa, langkawi"]) == 0
    assert set(_runs(tmp_path)) == {"goa", "langkawi"}
    assert cli.main([*fetch, "--only", "goa,atlantis"]) == 2
    # The daily job always passes the option, and leaves it empty for all places.
    fake.calls.clear()
    assert cli.main([*fetch, "--only", ""]) == 0
    assert set(_runs(tmp_path)) == {"goa", "langkawi"}
    assert CONFIG["requests_per_day"] / 2 < len(fake.calls) <= CONFIG["requests_per_day"]


def test_find_fetch_fails_only_when_it_got_nothing(tmp_path: Path, monkeypatch, capsys) -> None:
    fetch = _finder(tmp_path, monkeypatch, FakeXotelo(PRICES, _places()))
    assert cli.main([*fetch, "--max-minutes", "0"]) == 1  # no time, no lists and no prices
    assert cli.main(fetch) == 0
    for run in _runs(tmp_path).values():
        collect.merge_run(tmp_path / "data/finder", run)
    monkeypatch.setattr(clock, "today", lambda: date(2026, 11, 16))

    def again(**kw) -> int:
        monkeypatch.setattr(cli, "fetch_json", FakeXotelo(PRICES, _places(), **kw))
        return cli.main(fetch)

    assert again(down={"rates"}) == 1
    capsys.readouterr()
    assert again(fail_on=set(range(1, 6))) == 0  # one place has prices
    assert "deal finder: no prices for goa; will" in capsys.readouterr().out
    problems = (tmp_path / "obs/problems.txt").read_text()
    assert "no prices for goa" in problems and "requests failed" in problems
    assert again(down={"list", "heatmap"}) == 0
    assert not (tmp_path / "obs/problems.txt").exists()
    # One place that can't be listed doesn't fail the others.
    monkeypatch.setattr(cli, "fetch_json", FakeXotelo(PRICES, _places(), down={"g298283"}))
    capsys.readouterr()
    assert cli.main(["--finder-dir", str(tmp_path / "empty"), *fetch]) == 0
    assert "deal finder: no prices for langkawi; will" in capsys.readouterr().out


def test_hotel_lists_are_worth_filing_without_prices(tmp_path: Path, monkeypatch) -> None:
    listings = {"g297604": [listing(n, 4.6, 1000) for n in range(1, 200)]}
    fetch = _finder(tmp_path, monkeypatch, FakeXotelo({}, listings))
    assert cli.main(fetch) == 0 and _runs(tmp_path)["goa"]["catalog"]["listed"]
    assert "no prices at all" in (tmp_path / "obs/problems.txt").read_text()
    for run in _runs(tmp_path).values():
        collect.merge_run(tmp_path / "data/finder", run)
    monkeypatch.setattr(clock, "today", lambda: date(2026, 11, 16))
    assert cli.main(fetch) == 1  # the lists are known by now, so this run has nothing


@pytest.mark.parametrize(("skipped", "told"), [(1, False), (2, True)])
def test_a_run_cut_short_says_so(tmp_path, monkeypatch, skipped, told) -> None:
    run = {"observations": [{"p": 1}], "requests": 9, "failures": 0, "skipped": skipped,
           "listed": False}  # fmt: skip
    monkeypatch.setattr(collect, "fetch_all", lambda *a, **kw: {"goa": run, "langkawi": run})
    fetch = _finder(tmp_path, monkeypatch, FakeXotelo({}))
    assert cli.main(fetch) == 0
    note = tmp_path / "obs/problems.txt"
    assert note.exists() == told and (not told or "skipped" in note.read_text())


def test_one_broken_file_costs_one_place(tmp_path: Path, monkeypatch) -> None:
    fetch = _finder(tmp_path, monkeypatch, FakeXotelo(PRICES, _places()))
    folder = tmp_path / "data/finder"
    merge = [*fetch[: fetch.index("fetch")], "merge"]
    assert cli.main(fetch) == 0
    assert cli.main([*merge, *map(str, (tmp_path / "obs").glob("*.json"))]) == 0
    (folder / "catalog-goa.json").write_text('{"hotels": [')
    (folder / "hints-langkawi.json").write_text("{")
    (folder / "shown.json").write_text("")
    for path in (tmp_path / "obs").iterdir():
        path.unlink()
    monkeypatch.setattr(clock, "today", lambda: date(2026, 11, 16))
    assert cli.main(fetch) == 0
    assert _runs(tmp_path).keys() == {"langkawi"}
    assert "no prices for goa" in (tmp_path / "obs/problems.txt").read_text()
    assert cli.main([*merge, str(tmp_path / "obs/langkawi.json")]) == 0
    # It is left for someone to look at, not replaced by an empty one.
    assert (folder / "catalog-goa.json").read_text() == '{"hotels": ['
    assert json.loads((folder / "shown.json").read_text())["stays"]["langkawi"]


def test_validate_shows_the_finder_settings(workspace: Path, capsys) -> None:
    (workspace / "finder.json").write_text(json.dumps(CONFIG))
    assert cli.main(_argv(workspace, "validate")) == 0
    out = capsys.readouterr().out
    assert "2 places · 100 requests a day" in out and "rated 4.0 or better by 200" in out
    (workspace / "finder.json").write_text(json.dumps({**CONFIG, "requests_per_day": 0}))
    assert cli.main(_argv(workspace, "validate")) == 2


def test_find_fetch_merge_and_build(tmp_path: Path, monkeypatch) -> None:
    raw = json.loads((Path(__file__).parent.parent / "watchlist.example.json").read_text())
    (tmp_path / "watchlist.json").write_text(json.dumps({**raw, "targets": []}))
    monkeypatch.setattr(collect, "now_iso", lambda: f"{clock.today()}T04:00:00+00:00")
    fetch = _finder(tmp_path, monkeypatch, FakeXotelo(PRICES, _places()))
    assert cli.main(fetch) == 0
    obs = [tmp_path / "obs/goa.json", tmp_path / "obs/langkawi.json"]
    strange = tmp_path / "atlantis.json"
    strange.write_text(json.dumps({**json.loads(obs[0].read_text()), "location": "atlantis"}))
    broken = tmp_path / "broken.json"
    broken.write_text("{")
    merge = ["find", "merge", str(strange), str(broken), *map(str, obs)]
    assert cli.main(_argv(tmp_path, *merge)) == 0
    assert (tmp_path / "docs/data/finder.json").exists()
    place = tmp_path / "docs/data/places/goa.json"
    place.unlink()
    assert cli.main(_argv(tmp_path, "build")) == 0
    assert place.exists() and (tmp_path / "docs/data/history.json").exists()
    assert cli.main(_argv(tmp_path, "find", "check")) == 0
    # What is now on the page is checked again the next day.
    shown = json.loads((tmp_path / "data/finder/shown.json").read_text())["stays"]
    monkeypatch.setattr(clock, "today", lambda: date(2026, 11, 16))
    assert cli.main(fetch) == 0
    for loc_id, stays in shown.items():
        checked = {(o["key"], o["d"]) for o in _runs(tmp_path)[loc_id]["observations"]}
        assert {(key, day) for key, day in stays} <= checked
    assert cli.main(_argv(tmp_path, "find", "merge", str(strange))) == 1
