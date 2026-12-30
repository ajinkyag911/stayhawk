"""The free Xotelo API: hotel listings, prices per travel site, and cheap/expensive night hints."""

from __future__ import annotations

import re
import threading
import time
import urllib.parse
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from hotelwatch.http import FetchJson, HttpError

BASE = "https://data.xotelo.com/api"
KEY_RE = re.compile(r"^g\d+-d\d+$")
PAGE_SIZE = 100
# How far ahead the hints reach. The labels depend on the span asked for, so it never changes.
HINT_DAYS = 305
HINT_LEVELS = {"cheap_price_days": 0, "average_price_days": 1, "high_price_days": 2}


class Pacer:
    """Spaces requests globally across worker threads."""

    def __init__(self, spacing: float, sleep=time.sleep) -> None:
        self._spacing = spacing
        self._sleep = sleep
        self._lock = threading.Lock()
        self._next = 0.0

    def wait(self) -> None:
        with self._lock:
            now = time.monotonic()
            slot = max(now, self._next)
            self._next = slot + self._spacing
        if slot > now:
            self._sleep(slot - now)


@dataclass(frozen=True)
class SitePrices:
    totals: dict[str, float]  # site → stay total, cheapest first
    taxes: dict[str, float] = field(default_factory=dict)  # only when the source states them


def _result(data: Any, what: str) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise HttpError(f"unexpected Xotelo {what} response")
    if data.get("error"):
        err = data["error"]
        raise HttpError(f"Xotelo error: {err.get('message') if isinstance(err, dict) else err}")
    result = data.get("result")
    return result if isinstance(result, dict) else {}


def _url(endpoint: str, **params: Any) -> str:
    return f"{BASE}/{endpoint}?{urllib.parse.urlencode(params)}"


def _positive(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if 0 < number < float("inf") else None


def listings(
    fetch: FetchJson, location_key: str, sort: str, pacer: Pacer | None = None
) -> Iterator[list[dict[str, Any]]]:
    """Pages of listings until the place runs out."""
    offset = 0
    while True:
        if pacer:
            pacer.wait()
        url = _url("list", location_key=location_key, limit=PAGE_SIZE, offset=offset, sort=sort)
        result = _result(fetch(url), "list")
        items = result.get("list") or []
        yield items
        offset += PAGE_SIZE
        if len(items) < PAGE_SIZE or offset >= int(result.get("total_count") or 0):
            return


def prices(
    fetch: FetchJson, key: str, check_in: date, nights: int, adults: int, pacer: Pacer | None = None
) -> SitePrices:
    if pacer:
        pacer.wait()
    url = _url(
        "rates",
        hotel_key=key,
        chk_in=check_in.isoformat(),
        chk_out=(check_in + timedelta(days=nights)).isoformat(),
        currency="INR",
        adults=adults,
    )
    totals: dict[str, float] = {}
    taxes: dict[str, float] = {}
    for r in _result(fetch(url), "rates").get("rates") or []:
        if not isinstance(r, dict) or (nightly := _positive(r.get("rate"))) is None:
            continue
        name = str(r.get("name") or r.get("code") or "?")
        totals[name] = round(nightly * nights)
        if (tax := _positive(r.get("tax"))) is not None:
            taxes[name] = round(tax * nights)
    return SitePrices(dict(sorted(totals.items(), key=lambda kv: kv[1])), taxes)


def hints(fetch: FetchJson, key: str, today: date, pacer: Pacer | None = None) -> dict[str, int]:
    """Night → 0 cheap, 1 average, 2 high, for about ten months. A pointer to dates worth pricing,
    never a price: the labels only loosely follow what a stay costs."""
    if pacer:
        pacer.wait()
    url = _url("heatmap", hotel_key=key, chk_out=(today + timedelta(days=HINT_DAYS)).isoformat())
    heatmap = _result(fetch(url), "heatmap").get("heatmap") or {}
    return {
        str(day): level for name, level in HINT_LEVELS.items() for day in heatmap.get(name) or []
    }


def pack_hints(levels: dict[str, int], today: date) -> dict[str, Any]:
    """A compact form for the repo: a start date and one character per night."""
    last = max(levels, default=None)
    if last is None:
        return {"seen": today.isoformat(), "from": today.isoformat(), "levels": ""}
    days = (date.fromisoformat(last) - today).days + 1
    nights = ((today + timedelta(days=n)).isoformat() for n in range(max(days, 0)))
    text = "".join(str(levels.get(d, "-")) for d in nights)
    return {"seen": today.isoformat(), "from": today.isoformat(), "levels": text}


def unpack_hints(packed: dict[str, Any] | None) -> dict[str, int]:
    if not packed:
        return {}
    start = date.fromisoformat(packed["from"])
    return {
        (start + timedelta(days=n)).isoformat(): int(c)
        for n, c in enumerate(packed["levels"])
        if c.isdigit()
    }
