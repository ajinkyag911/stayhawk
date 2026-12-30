"""finder.json: which places the deal finder covers and how hard it looks."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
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
    hotels: int


@dataclass(frozen=True)
class FinderConfig:
    nights: int
    adults: int
    min_rating: float
    min_reviews: int
    types: tuple[str, ...]
    min_nightly_inr: float
    max_nightly_inr: float
    stretch_nightly_inr: float
    locations: tuple[Location, ...]
    # How far ahead to price: closely up to horizon_days, thinly from there to far_days.
    horizon_days: int = 120
    far_days: int = 300
    candidates_per_location: int = 150
    max_stretch_hotels: int = 8
    # Slots held back for stretch-band hotels, so a strong ₹15-20k deal can surface even where
    # in-budget hotels alone would fill the list.
    reserved_stretch_hotels: int = 0
    # A hotel stays on the list this long once picked, so trends compare the same hotels.
    panel_days: int = 365
    catalog_max_age_days: int = 7
    probe_max_age_days: int = 30
    max_probes_per_run: int = 60
    # Per hotel and day, on top of the fixed schedule (sampling.py).
    recheck_dates: int = 1
    explore_dates: int = 1
    other_nights: tuple[int, ...] = ()  # stay lengths sampled weekly, to learn length discounts

    def first_day(self, today: date) -> date:
        return today + timedelta(days=1)

    def last_day(self, today: date) -> date:
        return today + timedelta(days=self.horizon_days)

    def band(self, nightly: float | None) -> str | None:
        """Where a nightly price sits against the budget: too_cheap, in_budget, stretch,
        too_pricey, or None when unknown."""
        if nightly is None:
            return None
        if nightly < self.min_nightly_inr:
            return "too_cheap"
        if nightly <= self.max_nightly_inr:
            return "in_budget"
        if nightly <= self.stretch_nightly_inr:
            return "stretch"
        return "too_pricey"

    def location(self, loc_id: str) -> Location:
        for loc in self.locations:
            if loc.id == loc_id:
                return loc
        known = ", ".join(loc.id for loc in self.locations)
        raise FinderError(f"unknown location {loc_id!r}; known: {known}")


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


def _types(raw: dict[str, Any]) -> tuple[str, ...]:
    types = raw.get("types", ["Hotel", "Resort"])
    if not isinstance(types, list) or not types:
        raise ValueError("types must be a list of accommodation types")
    return tuple(str(t) for t in types)


def load_finder_config(raw: dict[str, Any]) -> FinderConfig:
    try:
        default_hotels = int(raw.get("hotels_per_location", 30))
        locations = tuple(
            Location(
                id=str(loc["id"]),
                name=str(loc["name"]),
                country=str(loc.get("country", "")),
                country_code=_country_code(loc),
                location_keys=_location_keys(loc),
                hotels=int(loc.get("hotels", default_hotels)),
            )
            for loc in raw["locations"]
        )
        cfg = FinderConfig(
            nights=int(raw.get("nights", 4)),
            adults=int(raw.get("adults", 2)),
            min_rating=float(raw.get("min_rating", 4.3)),
            min_reviews=int(raw.get("min_reviews", 200)),
            types=_types(raw),
            min_nightly_inr=float(raw.get("min_nightly_inr", 2000)),
            max_nightly_inr=float(raw.get("max_nightly_inr", 15000)),
            stretch_nightly_inr=float(raw.get("stretch_nightly_inr", 20000)),
            locations=locations,
            horizon_days=int(raw.get("horizon_days", 120)),
            far_days=int(raw.get("far_days", 300)),
            candidates_per_location=int(raw.get("candidates_per_location", 150)),
            max_stretch_hotels=int(raw.get("max_stretch_hotels", 8)),
            reserved_stretch_hotels=int(raw.get("reserved_stretch_hotels", 0)),
            panel_days=int(raw.get("panel_days", 365)),
            catalog_max_age_days=int(raw.get("catalog_max_age_days", 7)),
            probe_max_age_days=int(raw.get("probe_max_age_days", 30)),
            max_probes_per_run=int(raw.get("max_probes_per_run", 60)),
            recheck_dates=int(raw.get("recheck_dates", 1)),
            explore_dates=int(raw.get("explore_dates", 1)),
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
    if not 0 <= cfg.min_nightly_inr < cfg.max_nightly_inr <= cfg.stretch_nightly_inr:
        raise FinderError(
            "finder.json: need 0 <= min_nightly_inr < max_nightly_inr <= stretch_nightly_inr"
        )
    if not 0 <= cfg.reserved_stretch_hotels <= cfg.max_stretch_hotels:
        raise FinderError(
            "finder.json: reserved_stretch_hotels must be between 0 and max_stretch_hotels"
        )
    if cfg.candidates_per_location < 1 or cfg.max_probes_per_run < 0:
        raise FinderError("finder.json: candidates_per_location must be positive")
    if cfg.recheck_dates < 0 or cfg.explore_dates < 0:
        raise FinderError("finder.json: recheck_dates and explore_dates can't be negative")
    if not locations:
        raise FinderError("finder.json: at least one location is required")
    if any(loc.hotels < 1 for loc in locations):
        raise FinderError("finder.json: every location needs at least one hotel")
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
