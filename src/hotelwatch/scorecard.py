"""Is the wide scan good enough to build on? ``hotelwatch find check`` prints four figures, each
with the mark it has to reach:

* **Hotels asked.** How many of the hotels we follow have been asked for a price at all.
* **Five checks.** How many of those within the price range have been asked five times or more.
* **Typical error.** Every day some random stays are priced that nobody picked (``audit`` checks).
  Our estimate for them, from what was known the day before, is held against the price found.
* **Empty replies.** How often the source had no price to give.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from pathlib import Path
from statistics import median
from typing import Any

from hotelwatch.collect import catalog_path, read_guide
from hotelwatch.config import FinderConfig
from hotelwatch.pricelog import HotelLog, load_log, recent_prices
from hotelwatch.pricing import fit_season

ASKED_MARK = 0.95
CHECKS = 5
CHECKED_MARK = 0.90
ERROR_MARK = 0.15
EMPTY_MARK = 0.20
AUDIT_DAYS = 14  # how far back to look for audits
EMPTY_DAYS = 7
MIN_AUDITS = 30  # fewer say too little about an error
EUROPE = {"AT", "CH", "CZ", "DE", "ES", "FR", "GB", "GR", "IT", "NL", "NO", "PT", "SE"}
REGIONS = ("Asia", "Europe", "India")


def region(country_code: str) -> str:
    return "India" if country_code == "IN" else "Europe" if country_code in EUROPE else "Asia"


def known_before(logs: Mapping[str, HotelLog], day: date) -> dict[str, HotelLog]:
    """The archive as it was before a day, without the audits."""
    out = {}
    for key, log in logs.items():
        stays = {
            d: kept
            for d, checks in log.stays.items()
            if (kept := [c for c in checks if c.day < day and c.why != "audit"])
        }
        out[key] = HotelLog(stays)
    return out


def audit_errors(logs: Mapping[str, HotelLog], today: date) -> list[float | None]:
    """How far our estimate was off for each audit that found a price, as a share of that price.
    None when there was nothing to base an estimate on."""
    audits: dict[date, list[tuple[str, str, float]]] = {}
    for key, log in logs.items():
        for stay, checks in log.stays.items():
            for c in checks:
                if c.why == "audit" and c.age(today) < AUDIT_DAYS and c.quote:
                    audits.setdefault(c.day, []).append((key, stay, c.quote.total))
    out: list[float | None] = []
    for day, found in audits.items():
        season = fit_season(recent_prices(known_before(logs, day), day))
        for key, stay, price in found:
            expected = season.expected(key, stay)
            out.append(abs(expected / price - 1) if expected else None)
    return out


def _line(figure: float | None, of: int, mark: float, *, at_least: bool, enough: int = 1) -> dict:
    if figure is None or of < enough:
        result = "not enough data"
    elif at_least:
        result = "pass" if figure >= mark else "fail"
    else:
        result = "pass" if figure <= mark else "fail"
    return {"figure": figure, "of": of, "mark": mark, "at_least": at_least, "result": result}


def _share(part: int, of: int) -> float | None:
    return part / of if of else None


def _error_line(errors: list[float | None]) -> dict[str, Any]:
    known = [e for e in errors if e is not None]
    line = _line(
        median(known) if known else None, len(known), ERROR_MARK, at_least=False, enough=MIN_AUDITS
    )
    return {**line, "without_estimate": len(errors) - len(known)}


def measure(cfg: FinderConfig, finder_dir: Path, today: date) -> dict[str, Any]:
    followed = asked = in_range = checked = replies = empty = 0
    errors: dict[str, list[float | None]] = {r: [] for r in REGIONS}
    for loc in cfg.locations:
        logs = load_log(finder_dir, loc.id, today=today, nights=cfg.nights, adults=cfg.adults)
        hotels = (read_guide(catalog_path(finder_dir, loc.id)) or {}).get("hotels") or []
        prices = recent_prices(logs, today)
        level = fit_season(prices, today=today).level
        for h in hotels:
            key = h["key"]
            checks = sum(len(c) for c in logs[key].stays.values()) if key in logs else 0
            followed += 1
            asked += checks > 0
            seen = prices.get(key)
            usual = (level.get(key) or median(seen.values())) / cfg.nights if seen else None
            if usual and usual <= cfg.weekly_max_nightly_inr:
                in_range += 1
                checked += checks >= CHECKS
        errors[region(loc.country_code)] += audit_errors(logs, today)
        for log in logs.values():
            for stay in (*log.stays.values(), *log.lengths.values()):
                lately = [c for c in stay if c.age(today) < EMPTY_DAYS]
                replies += len(lately)
                empty += sum(not c.sites and not c.dummies for c in lately)
    return {
        "day": today.isoformat(),
        "places": len(cfg.locations),
        "hotels": followed,
        "max_nightly": cfg.weekly_max_nightly_inr,
        "asked": _line(_share(asked, followed), followed, ASKED_MARK, at_least=True),
        "checked": _line(_share(checked, in_range), in_range, CHECKED_MARK, at_least=True),
        "error": _error_line([e for found in errors.values() for e in found]),
        "error_by_region": {r: _error_line(found) for r, found in errors.items()},
        "empty": _line(_share(empty, replies), replies, EMPTY_MARK, at_least=False),
    }


def text(card: Mapping[str, Any]) -> str:
    def row(name: str, line: Mapping[str, Any], what: str) -> str:
        figure = "-" if line["figure"] is None else f"{line['figure']:.1%}"
        mark = f"{line['mark']:.0%} or {'more' if line['at_least'] else 'less'}"
        return f"{name:<32}{figure:>7}  {mark:<12}  {line['result']:<16}{line['of']:,} {what}"

    error, regions = card["error"], card["error_by_region"]
    main = {"hotels asked": card["asked"], "five checks": card["checked"], "typical error": error,
            "empty replies": card["empty"]}  # fmt: skip
    failed = [name for name, line in main.items() if line["result"] == "fail"]
    unsure = [name for name, line in main.items() if line["result"] == "not enough data"]
    verdict = (
        f"Not good enough yet: {', '.join(failed)}." if failed
        else f"Too early to say: {', '.join(unsure)}." if unsure
        else "All four marks are reached."
    )  # fmt: skip
    worse = [name for name, line in regions.items() if line["result"] == "fail"]
    if worse:
        verdict += f" Our estimates are over the mark in {' and '.join(worse)}."
    day = f"{date.fromisoformat(card['day']):%-d %b %Y}"
    return "\n".join(
        [
            f"Scan check on {day}: {card['hotels']:,} hotels in {card['places']} places",
            "",
            f"{'':<32}{'figure':>7}  {'mark':<12}  {'result':<16}out of",
            row("Hotels asked at least once", card["asked"], "hotels"),
            row(
                f"Asked {CHECKS} times or more", card["checked"],
                f"hotels up to ₹{card['max_nightly']:,.0f} a night",
            ),
            row("Typical error of our estimates", error, f"random checks in {AUDIT_DAYS} days"),
            *(row(f"  {name}", line, "random checks") for name, line in regions.items()),
            row(f"Empty replies, last {EMPTY_DAYS} days", card["empty"], "checks"),
            "",
            *(
                [f"{error['without_estimate']:,} random checks had a price but no estimate."]
                if error["without_estimate"]
                else []
            ),
            verdict,
        ]
    )  # fmt: skip
