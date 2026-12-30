from __future__ import annotations

import json
from pathlib import Path

import pytest

from finder_fakes import CONFIG
from hotelwatch import cli, track
from hotelwatch.config import load_finder_config


def _event(body: str, author: str = "ajinkyag911", title: str = "Track: Hotel 1") -> dict:
    return {
        "issue": {"title": title, "body": body, "user": {"login": author}, "number": 7},
        "repository": {"owner": {"login": "ajinkyag911"}},
    }


REQ = {
    "key": "g297604-d1",
    "name": "Hotel 1",
    "url": "https://www.tripadvisor.com/Hotel_Review-g306996-d1-Reviews-Hotel_1.html",
    "location": "goa",
}


def test_track_request_validation() -> None:
    cfg = load_finder_config(CONFIG)
    body = f"Please track\n```json\n{json.dumps(REQ)}\n```\n"
    req = track.parse_track_request(_event(body), cfg)
    assert req["key"] == "g297604-d1" and req["location"].id == "goa"
    bad = [
        (_event(body, author="someone-else"), "owner"),
        (_event(body, title="Hello"), "Track:"),
        (_event("no block"), "json block"),
        (_event(body.replace("g297604-d1", "x; rm -rf /")), "bad hotel key"),
        (
            _event(body.replace("https://www.tripadvisor.com", "https://evil.example")),
            "TripAdvisor",
        ),
        (_event(body.replace('"goa"', '"bali"')), "unknown location"),
    ]
    for event, match in bad:
        with pytest.raises(track.TrackError, match=match):
            track.parse_track_request(event, cfg)


def test_track_cli_adds_once(tmp_path: Path) -> None:
    (tmp_path / "finder.json").write_text(json.dumps(CONFIG))
    wl = {
        "targets": [],
        "scans": [
            {
                "id": "x",
                "name": "x",
                "url": "u",
                "provider": "swiftbook",
                "room": "r",
                "nights": 1,
                "from": "2027-01-01",
                "to": "2027-01-02",
            }
        ],
    }
    (tmp_path / "watchlist.json").write_text(json.dumps(wl))
    event = tmp_path / "event.json"
    event.write_text(json.dumps(_event(f"```json\n{json.dumps(REQ)}\n```")))
    argv = [
        "--watchlist",
        str(tmp_path / "watchlist.json"),
        "track",
        "--event",
        str(event),
        "--message-out",
        str(tmp_path / "reply.md"),
        "--result-out",
        str(tmp_path / "result.json"),
    ]
    assert cli.main(argv) == 0
    scans = json.loads((tmp_path / "watchlist.json").read_text())["scans"]
    assert scans[-1]["id"] == "goa-hotel-1-4n" and scans[-1]["provider"] == "xotelo"
    assert scans[-1]["country"] == "IN" and scans[-1]["from"] == "2026-11-16"
    assert json.loads((tmp_path / "result.json").read_text()) == {"ok": True, "added": True}
    assert "Now tracking" in (tmp_path / "reply.md").read_text()
    assert cli.main(argv) == 0
    assert len(json.loads((tmp_path / "watchlist.json").read_text())["scans"]) == 2
    assert json.loads((tmp_path / "result.json").read_text())["added"] is False
