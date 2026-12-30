"""The hand-kept reference figures must cover every place we follow, or the planner drops it."""

import json
from datetime import date
from pathlib import Path

from hotelwatch.config import read_finder_config

ROOT = Path(__file__).parent.parent
COSTS = json.loads((ROOT / "src/hotelwatch/reference/trip-costs.json").read_text())
EVENTS = json.loads((ROOT / "src/hotelwatch/reference/events.json").read_text())
CONFIG = read_finder_config(ROOT / "finder.json")


def test_every_place_has_costs_and_a_visa_rule() -> None:
    for loc in CONFIG.locations:
        costs = COSTS["places"][loc.id]
        assert loc.country_code in COSTS["visas"], loc.id
        assert 0 < costs["daily"][0] < costs["daily"][1]
        assert 0.5 < costs.get("fare_factor", 1) < 1.5
        assert len(costs["climate"]) == 12
        for high, low, wet in costs["climate"]:
            assert low < high and 0 <= wet <= 31


def test_every_european_country_gets_the_summer_fares() -> None:
    plan = (ROOT / "web/src/lib/plan.ts").read_text()
    line = next(x for x in plan.splitlines() if "EUROPE =" in x)
    for loc in CONFIG.locations:
        airport = COSTS["places"][loc.id]["airport"]
        european = airport["lat"] > 35 and airport["lng"] < 40
        assert (f'"{loc.country_code}"' in line) == european, loc.id


def test_origins_are_distinct_indian_airports() -> None:
    origins = COSTS["origins"]
    assert len({o["id"] for o in origins}) == len(origins) == 7
    assert all(8 < o["lat"] < 35 and 68 < o["lng"] < 98 for o in origins)


def test_events_name_places_we_follow() -> None:
    countries = {loc.country_code for loc in CONFIG.locations}
    places = {loc.id for loc in CONFIG.locations}
    for e in EVENTS:
        assert date.fromisoformat(e["start"]) <= date.fromisoformat(e["end"]), e["name"]
        assert set(e["countries"]) <= countries and set(e["places"]) <= places, e["name"]
        assert e["countries"] or e["places"], e["name"]


def test_prices_reach_a_year_ahead() -> None:
    assert CONFIG.far_days == 365  # the planner offers the next twelve months
