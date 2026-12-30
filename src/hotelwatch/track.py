"""Adding a hotel to the watchlist from a "Track:" issue opened on the page."""

from __future__ import annotations

import json
import re
import urllib.parse
from datetime import date
from pathlib import Path
from typing import Any

from hotelwatch.config import FinderConfig, FinderError, Location
from hotelwatch.xotelo import KEY_RE

_JSON_BLOCK_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


class TrackError(ValueError):
    pass


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.casefold()).strip("-")
    return s[:40].rstrip("-") or "hotel"


def parse_track_request(event: dict[str, Any], cfg: FinderConfig) -> dict[str, Any]:
    issue = event.get("issue") or {}
    owner = ((event.get("repository") or {}).get("owner") or {}).get("login")
    author = (issue.get("user") or {}).get("login")
    if not owner or author != owner:
        raise TrackError("only the repository owner can add hotels")
    if not str(issue.get("title") or "").startswith("Track:"):
        raise TrackError("issue title must start with 'Track:'")
    m = _JSON_BLOCK_RE.search(str(issue.get("body") or ""))
    if not m:
        raise TrackError("no ```json block in the issue body")
    try:
        req = json.loads(m.group(1))
    except json.JSONDecodeError as exc:
        raise TrackError(f"the json block is not valid JSON: {exc}") from exc
    key = str(req.get("key") or "")
    if not KEY_RE.match(key):
        raise TrackError(f"bad hotel key {key!r}")
    url = str(req.get("url") or "")
    host = urllib.parse.urlsplit(url).hostname or ""
    if urllib.parse.urlsplit(url).scheme != "https" or not (
        host == "tripadvisor.com" or host.endswith(".tripadvisor.com")
    ):
        raise TrackError("url must be an https TripAdvisor link")
    name = re.sub(r"\s+", " ", str(req.get("name") or "")).strip()[:120]
    if not name:
        raise TrackError("name is required")
    try:
        loc = cfg.location(str(req.get("location") or ""))
    except FinderError as exc:
        raise TrackError(str(exc)) from exc
    # The rates call uses the key from the URL, so make sure the hotel id in both agree.
    if key.split("-")[1] not in url:
        raise TrackError("key and url point at different hotels")
    return {"key": key, "url": url, "name": name, "location": loc}


def add_tracked_hotel(
    watchlist_path: Path, req: dict[str, Any], cfg: FinderConfig, today: date
) -> tuple[bool, str]:
    """Append a xotelo scan for the hotel. Returns (added, scan id)."""
    loc: Location = req["location"]
    scan_id = f"{loc.id}-{_slug(req['name'])}-{cfg.nights}n"
    wl = json.loads(watchlist_path.read_text())
    scans = wl.setdefault("scans", [])
    hotel_id = req["key"].split("-")[1]
    for s in scans:
        if s.get("id") == scan_id or (
            s.get("provider") == "xotelo" and hotel_id in s.get("url", "")
        ):
            return False, s.get("id", scan_id)
    # The xotelo provider reads the g…-d… pair from the URL; any geo id works for rates.
    url = req["url"]
    scans.append(
        {
            "id": scan_id,
            "name": f"{req['name']} · cheapest room on Booking.com, Agoda, Trip.com",
            "url": url,
            "provider": "xotelo",
            "room": "Cheapest room",
            "nights": cfg.nights,
            "from": cfg.first_day(today).isoformat(),
            "to": cfg.last_day(today).isoformat(),
            "adults": cfg.adults,
            "country": loc.country_code,
        }
    )
    watchlist_path.write_text(json.dumps(wl, indent=2, ensure_ascii=False) + "\n")
    return True, scan_id
