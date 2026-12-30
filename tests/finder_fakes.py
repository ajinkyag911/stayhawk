"""A stand-in for the Xotelo API and a small finder.json, shared by the deal finder tests."""

from __future__ import annotations

from typing import Any
from urllib.parse import parse_qs, urlsplit

from hotelwatch.http import HttpError

CONFIG: dict[str, Any] = {
    "nights": 4,
    "adults": 2,
    "horizon_days": 120,
    "far_days": 300,
    "min_rating": 4.3,
    "min_reviews": 200,
    "types": ["Hotel", "Resort"],
    "max_nightly_inr": 15000,
    "hotels_per_location": 4,
    "catalog_max_age_days": 7,
    "other_nights": [2, 7],
    "locations": [
        {"id": "goa", "name": "Goa", "country": "India", "location_key": "g297604"},
        {"id": "langkawi", "name": "Langkawi", "country": "Malaysia", "location_key": "g298283"},
    ],
}


def listing(n: int, rating: float, count: int, kind: str = "Hotel") -> dict[str, Any]:
    return {
        "name": f"Hotel {n}",
        "key": f"g297604-d{n}",
        "accommodation_type": kind,
        "url": f"https://www.tripadvisor.com/Hotel_Review-g306996-d{n}-Reviews-Hotel_{n}-Calangute_Goa.html",
        "review_summary": {"rating": rating, "count": count},
        "geo": {"latitude": 15.0, "longitude": 74.0},
        "image": f"https://img/{n}.jpg",
        "mentions": [],
        "merchandising_labels": ["Beachfront"] if n == 1 else [],
    }


class FakeXotelo:
    """``nightly`` maps hotel number to a price, or to a function of (check-in, nights)."""

    def __init__(
        self,
        nightly: dict[int, Any],
        listings: list[dict[str, Any]] | None = None,
        fail_on: set[int] | None = None,
        hints: dict[str, list[str]] | None = None,
    ) -> None:
        self.nightly = nightly
        self.listings = listings or [listing(n, 4.6, 1000) for n in nightly]
        self.fail_on = fail_on or set()
        self.hints = hints
        self.calls: list[tuple[str, dict[str, str]]] = []

    def rate_calls(self) -> list[dict[str, str]]:
        return [q for endpoint, q in self.calls if endpoint == "rates"]

    def __call__(self, url: str, **kw: Any) -> Any:
        parts = urlsplit(url)
        endpoint = parts.path.rsplit("/", 1)[1]
        q = {k: v[0] for k, v in parse_qs(parts.query).items()}
        self.calls.append((endpoint, q))
        if endpoint == "list":
            offset = int(q["offset"])
            page = self.listings[offset : offset + int(q["limit"])]
            return {"error": None, "result": {"total_count": len(self.listings), "list": page}}
        n = int(q["hotel_key"].split("-d")[1])
        if n in self.fail_on:
            raise HttpError("HTTP 500 from x")
        if endpoint == "heatmap":
            if self.hints is None:
                return {"error": {"status_code": 400, "message": "no heatmap"}, "result": None}
            return {"error": None, "result": {"heatmap": self.hints}}
        price = self.nightly.get(n)
        if callable(price):
            from datetime import date

            check_in = date.fromisoformat(q["chk_in"])
            price = price(check_in, (date.fromisoformat(q["chk_out"]) - check_in).days)
        if price is None:
            return {"error": None, "result": {"rates": []}}
        return {
            "error": None,
            "result": {
                "rates": [
                    {"code": "BookingCom", "name": "Booking.com", "rate": price * 1.02},
                    {"code": "Agoda", "name": "Agoda.com", "rate": price, "tax": None},
                    {"code": "Odd", "name": "Odd", "rate": None},
                ]
            },
        }
