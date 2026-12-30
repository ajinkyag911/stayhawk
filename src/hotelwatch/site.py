"""The deal finder's page data, worked out afresh from the archive on every run.

* ``docs/data/finder.json``: every place and hotel in brief, enough for the lists, the trip planner
  and the trends page. It is loaded before anything shows, so with thousands of hotels each one is a
  short list (``_row``), and what the page can work out itself is left out.
* ``docs/data/details.json``: what is only for show, such as pictures and links, loaded after that.
* ``docs/data/places/<id>.json``: one place in full, with every date and travel site, loaded when
  someone opens it.

A hotel's cheapest date is judged on three separate questions, shown separately on the page:

* **Is this price low for these dates?** Against what the hotel normally charges then
  (``pricing.py``), or against earlier checks of the same stay if that says more.
* **Is it a good-value hotel?** Its season-adjusted price against similar hotels nearby.
* **How sure are we?** From how many sites agree, how fresh the price is, and how often the stay has
  been checked. Low confidence caps the score; it never adds to it.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from statistics import median
from typing import Any

from hotelwatch import clock, trends, waiting
from hotelwatch.catalog import is_good
from hotelwatch.collect import catalog_path, now_iso, read_guide, read_json, write_json
from hotelwatch.config import FinderConfig, Location
from hotelwatch.observations import first_day
from hotelwatch.pricelog import Check, HotelLog, load_log, recent_prices
from hotelwatch.pricing import PriceModel, few_sites, fit_prices, like_for_like, owner

REFERENCE = Path(__file__).parent / "reference"

FORMAT = 2  # of finder.json; the page still reads the first one
GREAT_PCT = 30  # below the usual price for the dates
GOOD_PCT = 25  # the usual price is itself about 15% off when only a few dates are behind it
DEAL_MIN_DATES = 8  # priced dates behind the usual price
UNPROVEN_PCT = 15  # the most a low price without a deal label counts for in the score
DEAL_MAX_AGE = 7  # days; an older price gets no deal label
CLOSE_SITES = 0.10
MIN_EARLIER_CHECKS = 3  # of the same stay, before a fall against them counts
PEER_RATING = 0.25
PEER_CLASS = 2.0  # peers cost between half and double
MIN_PEERS = 3
LOW_CONFIDENCE_CAP = 50
MAX_DROPS = 60


def _pct_below(price: float | None, base: float | None) -> float | None:
    return round((1 - price / base) * 100, 1) if price and base else None


def _tens(price: float) -> int:
    """Usual prices are estimates, 15% off at best, and in tens they take a third less room."""
    return int(round(price, -1))


def _clamp(x: float) -> float:
    return max(0.0, min(1.0, x))


def confidence(check: Check, earlier: int, today: date) -> str:
    quote = check.quote
    if not quote or not quote.confirmed or check.age(today) > DEAL_MAX_AGE:
        return "low"
    # Far lower listings are outliers too, not agreement.
    near = {owner(s) for s, p in check.sites.items() if abs(p / quote.total - 1) <= CLOSE_SITES}
    if len(near) >= 3 and check.age(today) <= 2 and earlier >= 2:
        return "high"
    return "medium"


def _fall(checks: list[Check]) -> float | None:
    """How far the latest price sits under earlier checks of the same stay, in percent."""
    ratios = [r for c in checks[:-1] if (r := like_for_like(checks[-1].sites, c.sites))]
    if len(ratios) < MIN_EARLIER_CHECKS:
        return None
    return round((1 - median(ratios)) * 100, 1)


def _best(
    cfg: FinderConfig, key: str, log: HotelLog, fresh: Mapping[str, Check], model: PriceModel,
    today: date,
) -> dict[str, Any] | None:  # fmt: skip
    """The hotel's cheapest stay inside the horizon, or beyond it when it has none there. Prices a
    second site backs come first, then recent ones; a lone or old listing is the last resort."""
    end = cfg.last_day(today).isoformat()
    options = [
        ((d > end, not q.confirmed, c.age(today) > DEAL_MAX_AGE, q.total, d), d, c, q)
        for d, c in fresh.items()
        if (q := c.quote)
    ]
    if not options:
        return None
    _, day, check, quote = min(options, key=lambda o: o[0])
    usual = model.usual(key, day)
    earlier = log.stays[day]
    under = _pct_below(quote.total, usual.expected if usual else None)
    fall = _fall(earlier)
    trust = confidence(check, len(earlier) - 1, today)
    few = few_sites(check.sites, quote)
    thin = usual is not None and model.season.is_thin(day)
    deal = max(under or 0.0, fall or 0.0)
    label = None
    if trust != "low" and usual and not few and not thin:
        # A deal has to be below the range the hotel normally moves in, not just below its middle.
        low = quote.total < usual.low and (under or 0.0) >= GOOD_PCT
        label = (
            None if low and model.dates[key] < DEAL_MIN_DATES  # too early to call it either way
            else "great" if low and deal >= GREAT_PCT
            else "good" if low
            else "high" if quote.total > usual.high
            else "typical"
        )  # fmt: skip
    return {
        "d": day,
        "p": quote.total,
        "site": quote.site,
        "seen": check.seen,
        "usual": _tens(usual.expected) if usual else None,
        "under": under,
        "label": label,
        "trust": trust,
        "fall": fall,
        "few": few,
        "thin": int(thin),
    }


def _months(fresh: Mapping[str, Check]) -> list[list[Any]]:
    """The cheapest stay seen in each month, as ``[check-in, total]``, and how many sites had the
    price when only a few did (``few_sites``). A price no second site backs stands in only for a
    month without a better one: many small hotels are on a single site."""
    cheapest: dict[str, tuple[bool, float, str, Check]] = {}
    for d, check in sorted(fresh.items()):
        if quote := check.quote:
            found = not quote.confirmed, quote.total, d, check
            if d[:7] not in cheapest or found[:2] < cheapest[d[:7]][:2]:
                cheapest[d[:7]] = found
    out = []
    for lone, total, d, check in cheapest.values():
        few = (
            (1, len({owner(s) for s in check.sites}))
            if lone
            else few_sites(check.sites, check.quote)
        )
        out.append([d, total, few] if few else [d, total])
    return out


def _add_peers(hotels: list[dict[str, Any]]) -> None:
    """Compare with hotels of a similar rating in the same price class. Without the class limit a
    ₹3k guesthouse looks "70% off" next to ₹40k resorts, which is a cheaper hotel, not a deal."""
    for h in hotels:
        mine = h["usual"]
        peers = [
            p["usual"]
            for p in hotels
            if p is not h
            and mine
            and p["usual"]
            and abs(p["rating"] - h["rating"]) <= PEER_RATING
            and mine / PEER_CLASS <= p["usual"] <= mine * PEER_CLASS
        ]
        h["peers"] = round(median(peers)) if len(peers) >= MIN_PEERS else None
        h["value"] = _pct_below(mine, h["peers"])


def _score(h: Mapping[str, Any]) -> int:
    """0-100, for ordering. Mostly the deal, then the hotel's value, then its rating."""
    best = h["best"]
    if not best:
        return 0
    deal = max(best["under"] or 0.0, best["fall"] or 0.0)
    if best.get("few") or best.get("thin"):
        deal = 0.0
    elif best["label"] not in ("great", "good"):
        deal = min(deal, UNPROVEN_PCT)
    score = (
        60 * _clamp(deal / 35)
        + 25 * _clamp((h["value"] or 0.0) / 30)
        + 15 * _clamp((h["rating"] - 4.0) / 0.9)
    )
    return round(min(score, LOW_CONFIDENCE_CAP) if best["trust"] == "low" else score)


def _moves(checks: list[Check]) -> list[tuple[str, float | None]]:
    """How a stay's price moved from each day it was checked to the next, in percent, on the sites
    listed both times: more sites from one check to the next lower the best price without any of
    them cutting it. None when too few sites are in common to say."""
    out = []
    for before, now in pairwise({c.day: c for c in checks if c.quote}.values()):
        change = like_for_like(now.sites, before.sites)
        if change:
            # One site's rise can bring it near another and so lower the price two sites agree on.
            # A move is never more than some site made.
            made = [now.sites[s] / before.sites[s] for s in now.sites.keys() & before.sites.keys()]
            change = min(max(change, min(made)), max(made))
        out.append((now.seen[:10], round((change - 1) * 100, 1) if change else None))
    return out


def _stay(day: str, check: Check, checks: list[Check]) -> dict[str, Any]:
    quote = check.quote
    out: dict[str, Any] = {
        "d": day,
        "p": quote.total if quote else None,
        "sites": dict(check.sites),
        "seen": check.seen,
    }
    if check.dummies:
        out["dummies"] = dict(check.dummies)
    if quote:
        out["site"] = quote.site
        out["ok"] = int(quote.confirmed)
        change = like_for_like(check.sites, checks[-2].sites) if len(checks) > 1 else None
        if change:
            out["chg"] = round((change - 1) * 100, 1)
        few = few_sites(check.sites, quote)
        if few:
            out["few"] = few
        moves = _moves(checks)
        if moves:
            out["moves"] = moves
    return out


def _level_list(levels: Mapping[str, float]) -> dict[str, Any] | None:
    """Daily price levels as a first date and a list, which is far smaller than a dict of dates.
    The planner uses it to price the nights beyond the stay that was checked."""
    if not levels:
        return None
    first, last = (date.fromisoformat(f(levels)) for f in (min, max))
    days = [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]
    return {
        "from": days[0],
        "v": [round(levels[d], 2) if d in levels else None for d in days],
    }


def _row(h: Mapping[str, Any]) -> list[Any]:
    """A hotel as finder.json has it. The names would take more room than the values."""
    best = h["best"]
    if best:
        best = [
            best["d"], best["p"], best["site"], _minute(best["seen"]), best["usual"],
            best["label"], best["trust"],
            best["fall"] if (best["fall"] or 0) > 0 else None,  # a rise is nothing to show
            best["few"], best["thin"],
        ]  # fmt: skip
        while not best[-1]:
            best.pop()
    return [
        h["key"], h["name"], h["rating"], h["reviews"], h["usual"], h["dates"], h["spread"],
        h["score"], h["peers"], best, h["months"],
    ]  # fmt: skip


def _minute(seen: str) -> str:
    return datetime.fromisoformat(seen).astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ")


@dataclass(frozen=True)
class PlacePage:
    brief: dict[str, Any]
    rows: list[list[Any]]
    details: dict[str, list[Any]]
    full: dict[str, Any]
    shown: list[list[str]]  # [hotel, check-in] of the best stays
    moves: trends.Moves
    checks: int


def _place(
    cfg: FinderConfig,
    loc: Location,
    catalog: dict[str, Any] | None,
    logs: dict[str, HotelLog],
    since: date | None,
    events: list[dict[str, Any]],
    today: date,
) -> PlacePage:
    moves = trends.lead_moves(logs)
    checks = sum(len(stay) for log in logs.values() for stay in log.stays.values())
    followed = (catalog or {}).get("hotels") or []
    logs = {h["key"]: logs.get(h["key"]) or HotelLog() for h in followed}
    prices = recent_prices(logs, today)
    model = fit_prices(prices, today=today)
    levels = trends.by_day(model, today, cfg.far_days)

    hotels, details, stays = [], {}, {}
    for h in followed:
        key, log = h["key"], logs[h["key"]]
        # A hotel in the comparison group may have slipped below the bar since it was chosen.
        if not prices[key] or not is_good(cfg, h):
            continue
        fresh = log.fresh(today, cfg.horizon_days)
        level = model.season.level.get(key)
        dates = model.dates.get(key) or len(prices[key])
        spread = model.spread.get(key)
        hotels.append(
            {
                "key": key,
                "name": h["name"],
                "rating": h["rating"],
                "reviews": h["reviews"],
                "usual": _tens((level or median(prices[key].values())) / cfg.nights),
                "dates": dates,
                "spread": round(spread, 3) if spread else None,
                "best": _best(cfg, key, log, fresh, model, today),
                "months": _months(fresh),
            }
        )
        first = min(c.seen[:10] for s in log.stays.values() for c in s)
        details[key] = [
            h["type"], h["url"], h.get("image"), h.get("lat"), h.get("lng"),
            min(first, h.get("since") or first),
        ]  # fmt: skip
        stays[key] = {
            "level": round(level) if level else None,
            "spread": round(spread, 4) if spread else None,
            "dates": dates,
            "stays": [_stay(d, c, log.stays[d]) for d, c in fresh.items()],
        }
    _add_peers(hotels)
    for h in hotels:
        h["score"] = _score(h)
    hotels.sort(key=lambda h: (-h["score"], h["best"] is None, h["name"]))

    updated = max(
        (c.seen for log in logs.values() for s in log.stays.values() for c in s[-1:]), default=None
    )
    typical = trends.typical_nightly(model, cfg.nights)
    lengths = trends.length_factors(logs, model, levels, cfg.nights)
    drops = trends.find_drops(logs, model, today, cfg.horizon_days)
    ends = [round(model.low, 4), round(model.high, 4)]
    brief = {
        "id": loc.id,
        "name": loc.name,
        "country": loc.country,
        "code": loc.country_code,
        "hotels": len(followed),
        "priced": len(hotels),
        "since": since.isoformat() if since else None,
        "updated": updated,
        "usual": round(typical) if typical else None,
        "range": ends,
        "months": trends.by_month(levels),
        "levels": _level_list(levels),
        "events": trends.event_effects(events, loc.country_code, loc.id, levels),
        "recent": trends.recent_change(logs, today, 14),
        "month": trends.recent_change(logs, today, 28),
        "lengths": {n: round(f, 3) for n, f in lengths.items()},
        "drops": [vars(d) for d in drops if d.key in stays],
    }
    full = {
        "id": loc.id,
        "range": ends,
        "levels": levels,
        "thin": [d for d in levels if model.season.is_thin(d)],
        "index": trends.weekly_index(logs),
        "hotels": stays,
    }
    shown = [[h["key"], h["best"]["d"]] for h in hotels if h["best"]][: cfg.shown_rechecks]
    return PlacePage(brief, [_row(h) for h in hotels], details, full, shown, moves, checks)


def build(cfg: FinderConfig, finder_dir: Path, today: date) -> dict[str, Any]:
    """Every file by name: ``finder``, ``details``, ``places`` by id, and ``shown``."""
    events = read_json(REFERENCE / "events.json", [])
    pages = {}
    for loc in cfg.locations:
        # One place's prices in memory at a time: together they are most of what a build needs.
        logs = load_log(finder_dir, loc.id, today=today, nights=cfg.nights, adults=cfg.adults)
        catalog = read_guide(catalog_path(finder_dir, loc.id))
        since = first_day(finder_dir, loc.id)
        pages[loc.id] = _place(cfg, loc, catalog, logs, since, events, today)
    drops = sorted(
        (d for p in pages.values() for d in p.brief.pop("drops")), key=lambda d: -d["pct"]
    )
    now = now_iso()
    index = {
        "format": FORMAT,
        "generated_at": now,
        "nights": cfg.nights,
        "adults": cfg.adults,
        "bar": {"rating": cfg.min_rating, "reviews": cfg.min_reviews},
        "from": cfg.first_day(today).isoformat(),
        "to": cfg.last_day(today).isoformat(),
        "far": (today + timedelta(days=cfg.far_days)).isoformat(),
        "checks": sum(p.checks for p in pages.values()),
        "places": [p.brief for p in pages.values()],
        "hotels": {loc: p.rows for loc, p in pages.items()},
        "drops": drops[:MAX_DROPS],
        "lead": trends.by_lead(p.moves for p in pages.values()),
        "waiting": waiting.summary(finder_dir),
        "costs": read_json(REFERENCE / "trip-costs.json", {}),
    }
    return {
        "finder": index,
        "details": {
            "generated_at": now,
            "hotels": {k: d for p in pages.values() for k, d in p.details.items()},
        },
        "places": {loc: p.full for loc, p in pages.items()},
        "shown": {"at": now, "stays": {loc: p.shown for loc, p in pages.items()}},
    }


def write_site(
    cfg: FinderConfig, finder_dir: Path, out: Path, today: date | None = None
) -> dict[str, Any]:
    """Write the page's files. Returns the best stays shown on it, for the next run to recheck."""
    data = build(cfg, finder_dir, today or clock.today())
    write_json(out / "finder.json", data["finder"])
    write_json(out / "details.json", data["details"])
    for loc_id, detail in data["places"].items():
        write_json(out / "places" / f"{loc_id}.json", detail)
    for stale in (out / "places").glob("*.json"):
        if stale.stem not in data["places"]:
            stale.unlink()
    return data["shown"]
