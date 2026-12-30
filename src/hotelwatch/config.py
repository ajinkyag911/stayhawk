"""finder.json: which places the deal finder covers and how hard it looks."""

from __future__ import annotations

import json
import re
from collections.abc import Collection
from dataclasses import dataclass, replace
from datetime import date, timedelta
from pathlib import Path
from typing import Any

GEO_RE = re.compile(r"^g\d+$")
# Guest country sent to booking engines. Other countries need "country_code" in finder.json.
COUNTRY_CODES = {
    "austria": "AT", "czechia": "CZ", "france": "FR", "germany": "DE", "greece": "GR",
    "india": "IN", "indonesia": "ID", "italy": "IT", "japan": "JP", "malaysia": "MY",
    "netherlands": "NL", "norway": "NO", "portugal": "PT", "singapore": "SG", "spain": "ES",
    "sri lanka": "LK", "sweden": "SE", "switzerland": "CH", "thailand": "TH",
    "united kingdom": "GB", "vietnam": "VN",
}  # fmt: skip


class FinderError(ValueError):
    """finder.json is malformed or a location is unknown."""


@dataclass(frozen=True)
class Location:
    id: str
    name: str
    country: str
    country_code: str
    location_keys: tuple[str, ...]  # TripAdvisor areas; Da Nang and Hoi An share one entry


@dataclass(frozen=True)
class FinderConfig:
    nights: int
    adults: int
    # What a hotel needs to be followed and shown (catalog.py).
    min_rating: float
    min_reviews: int
    skip_types: frozenset[str]  # in lower case
    review_share: float  # follow the most-reviewed hotels until they hold this share of reviews
    locations: tuple[Location, ...]
    # How far ahead to price: closely up to horizon_days, thinly from there to far_days.
    horizon_days: int = 120
    far_days: int = 365
    list_max_age_days: int = 28
    # How a day's requests are shared out (sampling.py).
    requests_per_day: int = 2000
    weekly_max_nightly_inr: float = 27000  # dearer hotels are checked every 45 days
    panel_hotels: int = 12  # per place, the comparison group
    shown_rechecks: int = 12  # per place, the best stays on the page
    audits_per_day: int = 100
    other_nights: tuple[int, ...] = ()  # stay lengths sampled weekly, to learn length discounts

    def first_day(self, today: date) -> date:
        return today + timedelta(days=1)

    def last_day(self, today: date) -> date:
        return today + timedelta(days=self.horizon_days)

    def location(self, loc_id: str) -> Location:
        for loc in self.locations:
            if loc.id == loc_id:
                return loc
        known = ", ".join(loc.id for loc in self.locations)
        raise FinderError(f"unknown location {loc_id!r}; known: {known}")

    def only(self, loc_ids: Collection[str]) -> FinderConfig:
        """The same for some of the places, with their share of the day's requests."""
        locations = tuple(self.location(i) for i in dict.fromkeys(loc_ids))
        share = len(locations) / len(self.locations)
        return replace(
            self,
            locations=locations,
            requests_per_day=max(1, round(self.requests_per_day * share)),
            audits_per_day=round(self.audits_per_day * share),
        )


def _country_code(loc: dict[str, Any]) -> str:
    code = str(loc.get("country_code") or COUNTRY_CODES.get(str(loc.get("country")).casefold(), ""))
    if not re.fullmatch(r"[A-Za-z]{2}", code):
        raise ValueError(f"location {loc.get('id')!r}: add a two-letter country_code")
    return code.upper()


def _location_keys(loc: dict[str, Any]) -> tuple[str, ...]:
    raw = loc["location_key"]
    keys = tuple(str(k) for k in (raw if isinstance(raw, list) else [raw]))
    if not keys or not all(GEO_RE.match(k) for k in keys):
        raise ValueError(f"location {loc.get('id')!r}: location_key must look like g297604")
    return keys


def _skip_types(raw: dict[str, Any]) -> frozenset[str]:
    types = raw.get("skip_types", [])
    if not isinstance(types, list):
        raise ValueError("skip_types must be a list of accommodation types")
    return frozenset(str(t).casefold() for t in types)


def load_finder_config(raw: dict[str, Any]) -> FinderConfig:
    try:
        locations = tuple(
            Location(
                id=str(loc["id"]),
                name=str(loc["name"]),
                country=str(loc.get("country", "")),
                country_code=_country_code(loc),
                location_keys=_location_keys(loc),
            )
            for loc in raw["locations"]
        )
        cfg = FinderConfig(
            nights=int(raw.get("nights", 4)),
            adults=int(raw.get("adults", 2)),
            min_rating=float(raw.get("min_rating", 4.0)),
            min_reviews=int(raw.get("min_reviews", 200)),
            skip_types=_skip_types(raw),
            review_share=float(raw.get("review_share", 0.8)),
            locations=locations,
            horizon_days=int(raw.get("horizon_days", 120)),
            far_days=int(raw.get("far_days", 365)),
            list_max_age_days=int(raw.get("list_max_age_days", 28)),
            requests_per_day=int(raw.get("requests_per_day", 2000)),
            weekly_max_nightly_inr=float(raw.get("weekly_max_nightly_inr", 27000)),
            panel_hotels=int(raw.get("panel_hotels", 12)),
            shown_rechecks=int(raw.get("shown_rechecks", 12)),
            audits_per_day=int(raw.get("audits_per_day", 100)),
            other_nights=tuple(int(n) for n in raw.get("other_nights", [])),
        )
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise FinderError(f"finder.json: {exc}") from exc
    if cfg.nights < 1 or cfg.adults < 1:
        raise FinderError("finder.json: nights and adults must be at least 1")
    if any(n < 1 or n == cfg.nights for n in cfg.other_nights):
        raise FinderError("finder.json: other_nights must be positive and differ from nights")
    if not 1 <= cfg.horizon_days <= cfg.far_days:
        raise FinderError("finder.json: need 1 <= horizon_days <= far_days")
    if not 0 < cfg.review_share <= 1:
        raise FinderError("finder.json: review_share must be above 0 and at most 1")
    if cfg.requests_per_day < 1 or cfg.weekly_max_nightly_inr <= 0:
        raise FinderError(
            "finder.json: requests_per_day and weekly_max_nightly_inr must be positive"
        )
    if min(cfg.panel_hotels, cfg.shown_rechecks, cfg.audits_per_day) < 0:
        raise FinderError(
            "finder.json: panel_hotels, shown_rechecks and audits_per_day can't be negative"
        )
    if not locations:
        raise FinderError("finder.json: at least one location is required")
    ids = [loc.id for loc in locations]
    if len(set(ids)) != len(ids):
        raise FinderError("finder.json: duplicate location ids")
    return cfg


def read_finder_config(path: Path) -> FinderConfig:
    try:
        return load_finder_config(json.loads(path.read_text()))
    except FileNotFoundError:
        raise FinderError(f"{path} not found") from None
    except json.JSONDecodeError as exc:
        raise FinderError(f"{path} is not valid JSON: {exc}") from exc
