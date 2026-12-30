from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest

from finder_fakes import CONFIG
from hotelwatch.config import FinderError, load_finder_config, read_finder_config

ROOT = Path(__file__).parent.parent


def test_the_real_finder_json_is_valid() -> None:
    cfg = read_finder_config(ROOT / "finder.json")
    assert len(cfg.locations) >= 13
    assert cfg.location("da-nang").location_keys == ("g298085", "g298082")
    assert cfg.location("london").hotels < cfg.location("bangkok").hotels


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
        {"locations": [{**CONFIG["locations"][0], "hotels": 0}]},
        {"stretch_nightly_inr": 10000},
        {"reserved_stretch_hotels": 9},
        {"horizon_days": 400},
        {"other_nights": [4]},
        {"nights": 0},
        {"types": "Hotel"},
        {"explore_dates": -1},
        {"nights": "four"},
    ],
)
def test_bad_values_are_rejected(bad) -> None:
    with pytest.raises(FinderError):
        load_finder_config({**CONFIG, **bad})
