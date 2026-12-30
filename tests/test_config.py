from __future__ import annotations

import dataclasses
import json
from datetime import date
from pathlib import Path

import pytest

from finder_fakes import CONFIG
from hotelwatch.config import FinderConfig, FinderError, load_finder_config, read_finder_config

ROOT = Path(__file__).parent.parent


def test_the_real_finder_json_is_valid() -> None:
    raw = json.loads((ROOT / "finder.json").read_text())
    cfg = read_finder_config(ROOT / "finder.json")
    assert len(cfg.locations) == 29
    assert cfg.location("da-nang").location_keys == ("g298085", "g298082")
    assert (cfg.min_rating, cfg.min_reviews, cfg.requests_per_day) == (4.0, 200, 2000)
    assert "hostel" in cfg.skip_types
    # A setting the code doesn't know would be ignored without a word.
    known = {f.name for f in dataclasses.fields(FinderConfig)}
    assert raw.keys() <= known
    assert all(
        loc.keys() <= {"id", "name", "country", "country_code", "location_key"}
        for loc in raw["locations"]
    )


def test_some_places_get_their_share_of_the_requests() -> None:
    cfg = read_finder_config(ROOT / "finder.json")
    one = cfg.only(["munnar"])
    assert [loc.id for loc in one.locations] == ["munnar"]
    assert one.requests_per_day == 69 and one.audits_per_day == 3
    assert cfg.only(["goa", "bali", "goa"]).requests_per_day == 138
    assert cfg.only([loc.id for loc in cfg.locations]) == cfg
    with pytest.raises(FinderError, match="unknown location"):
        cfg.only(["goa", "atlantis"])


def test_window_follows_today() -> None:
    cfg = load_finder_config(CONFIG)
    assert cfg.first_day(date(2026, 12, 31)) == date(2027, 1, 1)
    assert cfg.last_day(date(2026, 12, 31)) == date(2027, 4, 30)


def test_countries() -> None:
    cfg = load_finder_config(CONFIG)
    assert cfg.location("langkawi").country_code == "MY"
    with pytest.raises(FinderError, match="unknown location"):
        cfg.location("bali")
    place = {"id": "x", "name": "X", "country": "Freedonia", "location_key": "g1"}
    with pytest.raises(FinderError, match="country_code"):
        load_finder_config({**CONFIG, "locations": [place]})
    cfg = load_finder_config({**CONFIG, "locations": [{**place, "country_code": "fd"}]})
    assert cfg.location("x").country_code == "FD"


@pytest.mark.parametrize(
    "bad",
    [
        {"locations": []},
        {"locations": [*CONFIG["locations"], CONFIG["locations"][0]]},
        {"locations": [{**CONFIG["locations"][0], "location_key": "goa"}]},
        {"horizon_days": 400},
        {"other_nights": [4]},
        {"other_nights": [0]},
        {"nights": 0},
        {"skip_types": "Hostel"},
        {"review_share": 0},
        {"review_share": 1.2},
        {"requests_per_day": 0},
        {"weekly_max_nightly_inr": 0},
        {"panel_hotels": -1},
        {"audits_per_day": -1},
        {"nights": "four"},
    ],
)
def test_bad_values_are_rejected(bad) -> None:
    with pytest.raises(FinderError):
        load_finder_config({**CONFIG, **bad})
