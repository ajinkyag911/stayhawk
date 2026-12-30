from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from finder_fakes import CONFIG, FakeXotelo, listing
from hotelwatch import catalog
from hotelwatch.config import FinderConfig, load_finder_config
from hotelwatch.http import HttpError

NOW = datetime(2026, 12, 30, 4, 13, tzinfo=UTC)


def _cfg(**kw: Any) -> FinderConfig:
    return load_finder_config({**CONFIG, **kw})


def _build(cfg: FinderConfig, listings: list, days: int = 0, **kw: Any) -> dict[str, Any]:
    now = NOW + timedelta(days=days)
    return catalog.build_catalog(
        cfg, cfg.location("goa"), FakeXotelo({}, listings=listings), now=now, **kw
    )


def _numbers(cat: dict[str, Any], flag: str = "key") -> set[int]:
    return {int(h["key"].split("-d")[1]) for h in cat["hotels"] if h.get(flag)}


def test_the_most_reviewed_good_hotels_are_followed() -> None:
    listings = [
        listing(1, 4.6, 3000),
        listing(2, 4.0, 2000),
        listing(3, 3.9, 2500),  # rated too low, but its reviews count towards the 80%
        listing(4, 4.9, 1500, "Hostel"),
        listing(5, 5.0, 900),
        listing(6, 4.8, 300),  # the others hold 80% of the reviews without it
        *(listing(n, 4.9, 100) for n in range(10, 15)),
    ]
    cat = _build(_cfg(), listings)
    assert [h["name"] for h in cat["hotels"]] == ["Hotel 1", "Hotel 2"]
    assert cat["hotels"][0]["since"] == "2026-12-30"
    assert cat["listed"]["g297604-d6"] == 300 and len(cat["listed"]) == len(listings)
    assert cat["share"] == round(5000 / 10700, 3)
    more = _build(_cfg(review_share=0.95), listings)
    assert _numbers(more) == {1, 2, 5, 6}


def test_small_places_keep_to_the_review_bar() -> None:
    cat = _build(_cfg(review_share=1), [listing(1, 4.5, 250), listing(2, 4.9, 199)])
    assert _numbers(cat) == {1}


def test_several_areas_make_one_place() -> None:
    raw = {**CONFIG["locations"][0], "location_key": ["g1", "g2"]}
    cfg = _cfg(locations=[raw])
    fake = FakeXotelo({}, {"g1": [listing(1, 4.5, 900)], "g2": [listing(2, 4.5, 800)]})
    cat = catalog.build_catalog(cfg, cfg.location("goa"), fake, now=NOW)
    assert _numbers(cat) == {1, 2}
    assert {q["sort"] for _, q in fake.calls} == {"popularity"}


def test_only_the_first_pages_are_read() -> None:
    fake = FakeXotelo({}, [listing(n, 4.5, 3000 - n) for n in range(1, 1500)])
    cat = catalog.build_catalog(_cfg(), _cfg().location("goa"), fake, now=NOW)
    assert len(fake.calls) == catalog.MAX_PAGES
    assert len(cat["listed"]) == 1000


def test_followed_hotels_stay_with_fresh_details() -> None:
    first = _build(_cfg(), [listing(1, 4.6, 3000), listing(2, 4.5, 2000), listing(3, 4.5, 1900)])
    assert _numbers(first) == {1, 2, 3}
    first["hotels"][0]["panel"] = True
    listings = [
        listing(1, 4.7, 3100),
        listing(3, 3.9, 1000),  # no longer good enough
        listing(4, 4.5, 20000),  # now holds most reviews on its own
    ]
    second = _build(_cfg(), listings, days=28, previous=first)
    assert _numbers(second) == {1, 2, 4}  # 2 is not listed any more but may still have prices
    one = next(h for h in second["hotels"] if h["key"] == "g297604-d1")
    assert (one["reviews"], one["rating"], one["panel"]) == (3100, 4.7, True)
    assert one["since"] == "2026-12-30"
    assert [h["since"] for h in second["hotels"] if h["key"].endswith("d4")] == ["2027-01-27"]


def test_a_catalog_in_the_old_format_is_taken_over() -> None:
    old = {
        "fetched_at": "2026-12-28T13:00:32+00:00",
        "hotels": [
            {"key": "g297604-d9", "name": "Old", "type": "Hotel", "rating": 4.5, "reviews": 700,
             "url": "u", "image": None, "lat": 1.0, "lng": 2.0, "band": "in_budget",
             "estimate_nightly": 9000, "since": "2026-11-20"},
        ],
    }  # fmt: skip
    cat = _build(_cfg(), [listing(1, 4.6, 9000)], previous=old)
    assert _numbers(cat) == {1, 9}
    kept = next(h for h in cat["hotels"] if h["key"].endswith("d9"))
    assert kept["since"] == "2026-11-20" and "band" not in kept and "estimate_nightly" not in kept


def test_hotels_with_fast_growing_reviews_join() -> None:
    big = listing(1, 4.6, 50000)
    first = _build(_cfg(), [big, listing(2, 4.8, 300), listing(3, 4.8, 300), listing(4, 4.8, 150)])
    assert _numbers(first) == {1}
    listings = [
        big,
        listing(2, 4.8, 400),  # a third more in four weeks
        listing(3, 4.8, 310),
        listing(4, 4.8, 199),  # growing, but not enough reviews yet
        listing(5, 4.8, 5000),  # not on the last list: nobody knows how fast it grows
    ]
    second = _build(_cfg(), listings, days=28, previous=first)
    assert _numbers(second) == {1, 2} and _numbers(second, "riser") == {2}
    third = _build(_cfg(), [*listings[:4], listing(5, 4.8, 7000)], days=56, previous=second)
    assert _numbers(third) == {1, 2, 5} and _numbers(third, "riser") == {2, 5}
    # Two lists a few days apart say nothing about growth.
    assert _numbers(_build(_cfg(), listings, days=5, previous=first)) == {1}


def test_a_place_takes_only_a_few_rising_hotels() -> None:
    big = listing(0, 4.6, 900000)
    before = [big, *(listing(n, 4.8, 300) for n in range(1, 31))]
    after = [big, *(listing(n, 4.8, 400 + n) for n in range(1, 31))]
    first = _build(_cfg(), before)
    second = _build(_cfg(), after, days=28, previous=first)
    assert _numbers(second, "riser") == set(range(21, 31))  # the ten that grew most
    later = [big, *(listing(n, 4.8, 800 + n) for n in range(1, 31))]
    assert _numbers(_build(_cfg(), later, days=56, previous=second), "riser") == set(range(21, 31))


def test_an_empty_listing_is_an_error_not_an_empty_place() -> None:
    fake = FakeXotelo({}, {"g297604": []})
    with pytest.raises(HttpError, match="no hotels"):
        catalog.build_catalog(_cfg(), _cfg().location("goa"), fake, now=NOW)


def test_a_reply_without_reviews_does_not_empty_the_place() -> None:
    cfg = _cfg()
    first = _build(cfg, [listing(n, 4.5, 900) for n in range(1, 7)])
    first["hotels"][0]["panel"] = True
    assert _numbers(first) == set(range(1, 6))  # which hold 80% of the reviews
    odd = [listing(n, 4.5, 900) for n in range(1, 7)]
    for item in odd[:5]:
        del item["review_summary"]
    second = _build(cfg, odd, days=30, previous=first)
    assert _numbers(second) == set(range(1, 7)) and len(_group(second)) == 1
    # Ratings that are there but have collapsed are not believed either.
    with pytest.raises(ValueError, match="3 of 5 hotels fell below"):
        _build(cfg, [listing(n, 1.0 if n < 4 else 4.5, 900) for n in range(1, 7)], previous=first)
    few = [listing(n, 1.0 if n < 3 else 4.5, 900) for n in range(1, 7)]
    assert _numbers(_build(cfg, few, days=30, previous=first)) == {3, 4, 5}
    # Raising the bar on purpose is something else.
    assert not _numbers(_build(_cfg(min_rating=4.8), odd[5:], days=30, previous=first))


def test_freshness() -> None:
    cat = {"hotels": [1], "listed": {"a": 1}, "fetched_at": "2026-12-05T00:00:00+00:00"}
    assert catalog.is_fresh(cat, 28, NOW)
    assert not catalog.is_fresh(cat, 25, NOW)
    assert not catalog.is_fresh({**cat, "hotels": []}, 28, NOW)
    assert not catalog.is_fresh({k: cat[k] for k in ("hotels", "fetched_at")}, 28, NOW)
    assert not catalog.is_fresh(None, 28, NOW)


def _followed(n: int) -> dict[str, Any]:
    return {"hotels": [{"key": f"h{i}", "name": f"H{i}", "reviews": 1000 - i} for i in range(n)]}


def _group(cat: dict[str, Any]) -> list[str]:
    return [h["key"] for h in cat["hotels"] if h.get("panel")]


def test_the_comparison_group_runs_from_cheap_to_dear() -> None:
    cat = _followed(12)
    nightly = {f"h{i}": 1000.0 * (i + 1) for i in range(10)} | {"h10": 40000.0}  # h11 has no price
    catalog.fill_panel(_cfg(), cat, nightly, {"h2": 5, "h4": 9, "h9": 1, "h10": 99})
    # One from each third by price: the most checked. The dear one is out of the running.
    assert _group(cat) == ["h2", "h4", "h9"]


def test_the_comparison_group_only_changes_when_prices_stop() -> None:
    cat = _followed(12)
    nightly = {f"h{i}": 1000.0 * (i + 1) for i in range(12)}
    catalog.fill_panel(_cfg(), cat, nightly, {})
    group = _group(cat)
    assert len(group) == 3
    dearer = {k: v * 9 for k, v in nightly.items()}
    catalog.fill_panel(_cfg(), cat, dearer, {"h11": 999})
    assert _group(cat) == group
    catalog.fill_panel(_cfg(), cat, nightly, {}, closed={group[0]})
    assert (
        len(_group(cat)) == 3 and group[0] not in _group(cat) and set(group[1:]) < set(_group(cat))
    )


def test_a_small_place_has_a_small_comparison_group() -> None:
    cat = _followed(2)
    catalog.fill_panel(_cfg(), cat, {}, {})
    assert _group(cat) == []
    catalog.fill_panel(_cfg(), cat, {"h0": 5000.0, "h1": 6000.0}, {})
    assert _group(cat) == ["h0", "h1"]
