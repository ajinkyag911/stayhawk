"""Which hotels are followed in a place: the ones people actually stay in.

TripAdvisor lists up to thousands of hotels for a place, but a few hold most of the reviews. Taking
the most-reviewed ones until they hold 80% of all reviews came to 64 hotels in Munnar and 513 in
Paris, 209 on average over ten places (30 Dec 2026). Those that clear the rating bar are followed.

The lists are read again every four weeks. Hotels that have joined the 80% are added, and so are a
few whose reviews are growing fast, so a good new hotel doesn't have to wait years for its turn.
Nothing is taken off for getting dearer: it is only checked less often (``sampling.py``).

Twelve hotels a place form the **comparison group**. They are priced for the same stays every
fortnight, whatever else is going on, because only the same stay at two times shows a trend.
"""

from __future__ import annotations

import logging
from collections.abc import Collection, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from hotelwatch import xotelo
from hotelwatch.config import FinderConfig, Location
from hotelwatch.http import FetchJson, HttpError, fetch_json

log = logging.getLogger(__name__)

MAX_PAGES = 10  # of 100 hotels, most popular first; the rest have next to no reviews
MAX_RISERS = 10
RISING = 0.15  # more reviews than 30 days before
MIN_RISE_DAYS = 14  # between two lists, before their review counts say anything


def _hotel_from_listing(item: dict[str, Any]) -> dict[str, Any] | None:
    key = str(item.get("key") or "")
    if not xotelo.KEY_RE.match(key):
        return None
    summary = item.get("review_summary") or {}
    geo = item.get("geo") or {}
    try:
        rating, reviews = float(summary["rating"]), int(summary["count"])
    except (KeyError, TypeError, ValueError):
        # Not the same as having no reviews: a hotel we follow keeps the details it had.
        return None
    return {
        "key": key,
        "name": str(item.get("name") or "").strip(),
        "type": str(item.get("accommodation_type") or ""),
        "rating": rating,
        "reviews": reviews,
        "url": str(item.get("url") or ""),
        "image": item.get("image") or None,
        "lat": geo.get("latitude"),
        "lng": geo.get("longitude"),
    }


def list_hotels(
    loc: Location, fetch: FetchJson = fetch_json, pacer: xotelo.Pacer | None = None
) -> dict[str, dict[str, Any]]:
    """The place's hotels by key, most reviewed first."""
    seen: dict[str, dict[str, Any]] = {}
    for location_key in loc.location_keys:
        pages = xotelo.listings(fetch, location_key, "popularity", pacer)
        for _, items in zip(range(MAX_PAGES), pages, strict=False):
            for item in items:
                hotel = _hotel_from_listing(item)
                if hotel:
                    seen.setdefault(hotel["key"], hotel)
    ranked = sorted(seen.values(), key=lambda h: (-h["reviews"], h["name"]))
    return {h["key"]: h for h in ranked}


def is_good(cfg: FinderConfig, h: Mapping[str, Any]) -> bool:
    """Whether a hotel clears the bar for being followed and shown."""
    return (
        h["rating"] >= cfg.min_rating
        and h["reviews"] >= cfg.min_reviews
        and h["type"].casefold() not in cfg.skip_types
    )


def popular(cfg: FinderConfig, listed: Mapping[str, dict[str, Any]]) -> list[str]:
    """The most-reviewed hotels that together hold ``review_share`` of the place's reviews. Which of
    them are good enough is a separate question, or a place full of poor hotels would be filled up
    with ever less known ones."""
    enough = cfg.review_share * sum(h["reviews"] for h in listed.values())
    out, held = [], 0
    for key, h in listed.items():
        if held >= enough:
            break
        out.append(key)
        held += h["reviews"]
    return out


def rising(
    cfg: FinderConfig,
    listed: Mapping[str, dict[str, Any]],
    before: Mapping[str, int],
    days: int,
    known: Collection[str],
) -> list[str]:
    """Good hotels outside ``known`` whose reviews grew fastest since the list of ``days`` ago. One
    that wasn't on it waits for the next list. It may not be new at all: of the last hundred hotels
    a list has room for, 43 in Bali and 73 in Paris had over 200 reviews (30 Dec 2026), so well
    known hotels drop off its end and come back."""
    if days < MIN_RISE_DAYS:
        return []
    growth = {
        key: (h["reviews"] / max(before[key], 1) - 1) * 30 / days
        for key, h in listed.items()
        if key in before and key not in known and is_good(cfg, h)
    }
    fastest = sorted(growth, key=lambda k: (-growth[k], k))
    return [k for k in fastest if growth[k] >= RISING]


def build_catalog(
    cfg: FinderConfig,
    loc: Location,
    fetch: FetchJson = fetch_json,
    *,
    previous: dict[str, Any] | None = None,
    now: datetime | None = None,
    pacer: xotelo.Pacer | None = None,
) -> dict[str, Any]:
    """The hotels to follow, most reviewed first."""
    now = (now or datetime.now(UTC)).replace(microsecond=0)
    previous = previous or {}
    listed = list_hotels(loc, fetch, pacer)
    if not listed:  # an odd reply; the list we have is better than none
        raise HttpError(f"{loc.id}: the source listed no hotels")
    old = {h["key"]: h for h in previous.get("hotels") or []}
    group = [k for k in popular(cfg, listed) if is_good(cfg, listed[k])]

    # Hotels already followed stay, with fresh details, unless they no longer clear the bar. That
    # goes for the comparison group too: the page promises that all hotels clear it.
    kept = {}
    for key, h in old.items():
        details = listed.get(key) or {k: h.get(k) for k in _hotel_fields}
        if is_good(cfg, details):
            kept[key] = {**details, **{k: h[k] for k in _our_fields if k in h}}
    sound = [key for key, h in old.items() if is_good(cfg, h)]
    lost = sum(key not in kept for key in sound)
    if lost > len(sound) / 2:
        # Ratings don't collapse overnight. Taking such a list over would empty the place.
        raise ValueError(f"{lost} of {len(sound)} hotels fell below the bar at once")
    for key in group:
        kept.setdefault(key, dict(listed[key])).pop("riser", None)  # no longer an outsider

    age = (now - _fetched(previous)).days if previous.get("fetched_at") else 0
    free = MAX_RISERS - sum(1 for h in kept.values() if h.get("riser"))
    risers = rising(cfg, listed, previous.get("listed") or {}, age, kept)[: max(free, 0)]
    for key in risers:
        kept[key] = {**listed[key], "riser": True}
    for h in kept.values():
        h.setdefault("since", now.date().isoformat())

    hotels = sorted(kept.values(), key=lambda h: (-h["reviews"], h["name"]))
    total = sum(h["reviews"] for h in listed.values())
    share = sum(listed[k]["reviews"] for k in kept if k in listed) / total if total else 0.0
    log.info(
        "%s: %d listed, following %d (%d new, %d rising), %.0f%% of reviews",
        loc.id, len(listed), len(hotels), len(kept.keys() - old.keys()), len(risers), share * 100,
    )  # fmt: skip
    return {
        "location": loc.id,
        "fetched_at": now.isoformat(),
        "share": round(share, 3),
        "hotels": hotels,
        # Every review count, to see next time which hotels are growing.
        "listed": {k: h["reviews"] for k, h in sorted(listed.items())},
    }


_hotel_fields = ("key", "name", "type", "rating", "reviews", "url", "image", "lat", "lng")
_our_fields = ("panel", "since", "riser", "errors")


def _fetched(catalog: Mapping[str, Any]) -> datetime:
    return datetime.fromisoformat(catalog["fetched_at"])


def is_fresh(catalog: dict[str, Any] | None, max_age_days: int, now: datetime) -> bool:
    if not catalog or not catalog.get("hotels") or not catalog.get("listed"):
        return False
    try:
        return now - _fetched(catalog) < timedelta(days=max_age_days)
    except (KeyError, ValueError):
        return False


def fill_panel(
    cfg: FinderConfig,
    catalog: dict[str, Any],
    nightly: Mapping[str, float],
    checks: Mapping[str, int],
    closed: Collection[str] = (),
) -> None:
    """Top up the comparison group, in place, from hotels that have a price.

    The free places are spread from cheap to dear: hotels in reach of most budgets are lined up by
    price, cut into as many equal parts as there are places, and each part gives the one checked
    most often so far, whose history goes back furthest. A hotel leaves only when it stops giving
    prices or no longer clears the bar. One that gets dearer stays, or a rising market would look
    flat."""
    hotels = catalog["hotels"]
    for h in hotels:
        if h.get("panel") and h["key"] in closed:
            log.info("%s leaves the comparison group, it no longer has prices", h["name"])
            del h["panel"]
    need = cfg.panel_hotels - sum(1 for h in hotels if h.get("panel"))
    pool = sorted(
        (
            h
            for h in hotels
            if not h.get("panel")
            and h["key"] not in closed
            and nightly.get(h["key"], cfg.weekly_max_nightly_inr + 1) <= cfg.weekly_max_nightly_inr
        ),
        key=lambda h: (nightly[h["key"]], h["key"]),
    )
    need = min(need, len(pool))
    for i in range(max(need, 0)):
        part = pool[len(pool) * i // need : len(pool) * (i + 1) // need]
        best = max(part, key=lambda h: (checks.get(h["key"], 0), h["reviews"], h["key"]))
        best["panel"] = True
