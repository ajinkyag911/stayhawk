"""Choosing which hotels to follow in a place.

Candidates are TripAdvisor's listings (by best value and by popularity) that clear the rating and
review bar, ranked by a Bayesian rating so a 4.6 with 3,000 reviews beats a 5.0 with 12. They are
priced once, in that order, until the list is full, aiming for a spread from cheap to upmarket.

A hotel stays on the list for a year once picked, even if it leaves the budget. Otherwise a market
that gets dearer would quietly swap its hotels for cheaper ones and look flat.
"""

from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from statistics import median
from typing import Any

from hotelwatch import clock, xotelo
from hotelwatch.config import FinderConfig, Location
from hotelwatch.http import FetchJson, HttpError, fetch_json
from hotelwatch.pricelog import HotelLog

log = logging.getLogger(__name__)

PRIOR_RATING = 4.0
PRIOR_REVIEWS = 200
MAX_PAGES = 10
PROBE_BATCH = 15
# Where the budget band is split, as shares of its width, to spread hotels across prices.
TIERS = (0.25, 0.55)
MIN_CELLS_TO_JUDGE = 8  # checks without a single price before a hotel is taken as closed


def bayes_rating(rating: float, reviews: int) -> float:
    return (rating * reviews + PRIOR_RATING * PRIOR_REVIEWS) / (reviews + PRIOR_REVIEWS)


def _rank(h: dict[str, Any]) -> tuple[float, str]:
    return -bayes_rating(h["rating"], h["reviews"]), h["name"]


def _hotel_from_listing(item: dict[str, Any]) -> dict[str, Any] | None:
    key = str(item.get("key") or "")
    if not xotelo.KEY_RE.match(key):
        return None
    summary = item.get("review_summary") or {}
    geo = item.get("geo") or {}
    try:
        rating = float(summary.get("rating") or 0)
        reviews = int(summary.get("count") or 0)
    except (TypeError, ValueError):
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
        "labels": [str(x) for x in item.get("merchandising_labels") or []],
    }


def list_candidates(
    cfg: FinderConfig,
    loc: Location,
    fetch: FetchJson = fetch_json,
    sorts: tuple[str, ...] = ("best_value", "popularity"),
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Hotels clearing the quality bar, best first, and every listing seen by key."""
    seen: dict[str, dict[str, Any]] = {}
    types = {t.casefold() for t in cfg.types}

    def passing() -> list[dict[str, Any]]:
        return [
            h
            for h in seen.values()
            if h["rating"] >= cfg.min_rating
            and h["reviews"] >= cfg.min_reviews
            and h["type"].casefold() in types
        ]

    # Two orderings reach different hotels: "best_value" favours deals, "popularity" the
    # well-reviewed places small islands like Langkawi need to fill a shortlist.
    for location_key in loc.location_keys:
        for sort in sorts:
            pages = xotelo.listings(fetch, location_key, sort)
            for _, items in zip(range(MAX_PAGES), pages, strict=False):
                for item in items:
                    hotel = _hotel_from_listing(item)
                    if hotel:
                        seen.setdefault(hotel["key"], hotel)
                if len(passing()) >= cfg.candidates_per_location * 2:
                    break  # enough to choose from; the second ordering still adds variety
    return sorted(passing(), key=_rank)[: cfg.candidates_per_location], seen


def probe_dates(cfg: FinderConfig, today: date) -> list[date]:
    """A representative mid-week check-in three or more weeks out, plus a fallback a month later
    for hotels with nothing on the first date."""
    start = today + timedelta(days=21)
    first = start + timedelta(days=(1 - start.weekday()) % 7)  # Tuesday
    return [d for d in (first, first + timedelta(days=28)) if d <= cfg.last_day(today)] or [start]


def usual_nightly(cfg: FinderConfig, hotel_log: HotelLog | None, today: date) -> float | None:
    """The hotel's median nightly price over fresh checks, once there are three."""
    if hotel_log is None:
        return None
    quotes = [c.quote for c in hotel_log.fresh(today, cfg.horizon_days).values()]
    totals = [q.total for q in quotes if q]
    return round(median(totals) / cfg.nights) if len(totals) >= 3 else None


def _never_priced(hotel_log: HotelLog | None) -> bool:
    checks = [c for stay in hotel_log.stays.values() for c in stay] if hotel_log else []
    return len(checks) >= MIN_CELLS_TO_JUDGE and not any(c.sites for c in checks)


def _tier(cfg: FinderConfig, nightly: float) -> int:
    share = (nightly - cfg.min_nightly_inr) / (cfg.max_nightly_inr - cfg.min_nightly_inr)
    return sum(share > edge for edge in TIERS)


def _shortlist(
    cfg: FinderConfig, panel: list[dict[str, Any]], pool: list[dict[str, Any]], limit: int
) -> list[dict[str, Any]]:
    """Fill the free places from ``pool``, which is ranked best first."""
    free = limit - len(panel)
    if free <= 0:
        return []
    in_budget = [h for h in pool if h["band"] == "in_budget"]
    stretch = [h for h in pool if h["band"] == "stretch"]
    panel_stretch = sum(1 for h in panel if h["band"] == "stretch")
    reserved = min(max(cfg.reserved_stretch_hotels - panel_stretch, 0), len(stretch), free)

    chosen: list[dict[str, Any]] = []
    # Each price tier first gets up to a quarter of the list, so cheap hotels aren't crowded out
    # by better-rated expensive ones; the rest goes to the best-rated of whatever is left.
    for tier in range(len(TIERS) + 1):
        mine, have = (
            [h for h in hotels if _tier(cfg, h["estimate_nightly"]) == tier]
            for hotels in (in_budget, [h for h in panel if h["band"] == "in_budget"])
        )
        chosen += mine[: max(limit // 4 - len(have), 0)]
    chosen = sorted(chosen, key=_rank)[: free - reserved]
    chosen += [h for h in in_budget if h not in chosen][: free - reserved - len(chosen)]
    room = min(cfg.max_stretch_hotels - panel_stretch, free - len(chosen))
    return chosen + stretch[: max(room, 0)]


def _full(
    cfg: FinderConfig, panel: list[dict[str, Any]], pool: list[dict[str, Any]], limit: int
) -> bool:
    """Whether the list is as good as more probing could make it."""
    if len(panel) >= limit:
        return True
    chosen = panel + _shortlist(cfg, panel, pool, limit)
    if len(chosen) < limit:
        return False
    tiers = {
        _tier(cfg, h["estimate_nightly"])
        for h in chosen
        if h["band"] == "in_budget" and h.get("estimate_nightly")
    }
    return len(tiers) == len(TIERS) + 1


def build_catalog(
    cfg: FinderConfig,
    loc: Location,
    fetch: FetchJson = fetch_json,
    *,
    previous: dict[str, Any] | None = None,
    logs: dict[str, HotelLog] | None = None,
    today: date | None = None,
    max_hotels: int | None = None,
    workers: int = 2,
    spacing: float = 0.5,
    sleep=time.sleep,
    deadline: float | None = None,
) -> dict[str, Any]:
    """Choose the hotels to follow. Stops trying new ones at ``deadline`` (``time.monotonic``); the
    list is then marked unfinished, so the next run carries on."""
    today = today or clock.today()
    now = datetime.now(UTC).replace(microsecond=0)
    limit = max_hotels or loc.hotels
    logs = logs or {}
    candidates, listed = list_candidates(cfg, loc, fetch)

    def estimate(h: dict[str, Any]) -> None:
        observed = usual_nightly(cfg, logs.get(h["key"]), today)
        if observed is not None:
            h["estimate_nightly"], h["estimate_source"] = observed, "observed"
        elif h.get("probe_nightly") is not None:
            h["estimate_nightly"], h["estimate_source"] = h["probe_nightly"], "probe"
        h["band"] = cfg.band(h.get("estimate_nightly"))

    # Hotels already followed stay, with fresh listing details.
    panel = []
    for old in (previous or {}).get("hotels") or []:
        since = old.get("since") or (previous or {}).get("fetched_at", now.isoformat())[:10]
        if (today - date.fromisoformat(since)).days >= cfg.panel_days:
            continue
        if _never_priced(logs.get(old["key"])):
            log.info("%s: dropping %s, it never returns a price", loc.id, old["name"])
            continue
        h = {**old, **listed.get(old["key"], {}), "since": since}
        estimate(h)
        panel.append(h)
    panel = panel[:limit]
    followed = {h["key"] for h in panel}

    # Recent probes are reused. A hotel that had no price last time is worth asking again.
    for old in (previous or {}).get("candidates") or []:
        try:
            age = now - datetime.fromisoformat(old["probed_at"])
        except (KeyError, TypeError, ValueError):
            continue
        if old.get("probe_nightly") is not None and age < timedelta(days=cfg.probe_max_age_days):
            for h in candidates:
                if h["key"] == old["key"]:
                    h["probe_nightly"], h["probed_at"] = old["probe_nightly"], old["probed_at"]
    pool = [
        h for h in candidates if h["key"] not in followed and not _never_priced(logs.get(h["key"]))
    ]
    for h in pool:
        estimate(h)

    pacer = xotelo.Pacer(spacing, sleep)
    dates = probe_dates(cfg, today)

    def out_of_time() -> bool:
        return deadline is not None and time.monotonic() > deadline

    def probe(h: dict[str, Any]) -> None:
        if out_of_time():
            return
        h["probe_nightly"] = None
        for d in dates:
            try:
                sites = xotelo.prices(fetch, h["key"], d, cfg.nights, cfg.adults, pacer).totals
            except (HttpError, OSError, ValueError) as exc:
                log.warning("%s probe %s %s: %s", loc.id, h["key"], d, exc)
                continue
            if sites:
                h["probe_nightly"] = round(min(sites.values()) / cfg.nights)
                break
        h["probed_at"] = now.isoformat()
        estimate(h)

    unknown = [h for h in pool if h["band"] is None][: cfg.max_probes_per_run]
    probed = 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as threads:
        while probed < len(unknown) and not _full(cfg, panel, pool, limit) and not out_of_time():
            batch = unknown[probed : probed + PROBE_BATCH]
            list(threads.map(probe, batch))
            probed += len(batch)

    unfinished = out_of_time() and not _full(cfg, panel, pool, limit)
    chosen = _shortlist(cfg, panel, pool, limit)
    for h in chosen:
        h["since"] = today.isoformat()
    hotels = sorted(panel + chosen, key=_rank)
    bands = [h["band"] for h in hotels]
    log.info(
        "%s: %d listed, %d candidates, %d probed; keeping %d (%d already followed, %d stretch)",
        loc.id, len(listed), len(candidates), probed, len(hotels), len(panel),
        bands.count("stretch"),
    )  # fmt: skip
    return {
        "location": loc.id,
        "fetched_at": now.isoformat(),
        **({"unfinished": True} if unfinished else {}),
        "stats": {"listed": len(listed), "candidates": len(candidates), "probed": probed},
        "hotels": hotels,
        # Only what the next refresh needs, to keep the file small.
        "candidates": [
            {k: h[k] for k in ("key", "name", "probe_nightly", "probed_at")}
            for h in candidates
            if h.get("probed_at")
        ],
    }


def catalog_is_fresh(catalog: dict[str, Any] | None, max_age_days: int, now: datetime) -> bool:
    if not catalog or not catalog.get("hotels") or catalog.get("unfinished"):
        return False
    try:
        fetched = datetime.fromisoformat(catalog["fetched_at"])
    except (KeyError, ValueError):
        return False
    return now - fetched < timedelta(days=max_age_days)
