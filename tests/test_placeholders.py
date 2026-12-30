"""Which prices are set aside as dummies, on the real cases of 29 Dec 2026, and which must stay."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

import pytest

from hotelwatch.observations import write_run
from hotelwatch.pricelog import load_log
from hotelwatch.pricing import firm_price

SEEN = "2026-12-29T04:00:00+00:00"
TODAY = date(2026, 12, 29)
PEAK = 2.0  # New Year week against the rest of the year
RADISSON = ("Radissonhotels.com", "Booking.com", "Expedia.com", "Hotels.com", "Vio.com")
WINGS = {
    "Agoda.com": 1467056, "Hotels.com": 1496024, "Expedia.com": 1511772, "Vio.com": 1513800,
    "Booking.com": 1626272, "Priceline": 1626272,
}  # fmt: skip
WYNDHAM = {
    "Trip.com": 22924, "StayForLong": 24548, "Priceline": 248020, "Agoda.com": 257380,
    "Booking.com": 272160, "Expedia.com": 272216, "Hotels.com": 272216, "ZenHotels.com": 277452,
}  # fmt: skip
DASH = {  # New Year week, down to its last villas
    "Priceline": 394836, "Agoda.com": 433352, "StayForLong": 452424, "Prestigia.com": 481804,
    "Booking.com": 510148,
}  # fmt: skip


def _season(day: date) -> float:
    return PEAK if day <= date(2027, 1, 6) else 1.0


def _town(tmp_path: Path, **special: dict[str, dict[str, float]]):
    """Eight ordinary hotels checked every fourth day to October, and hotels of our own on top:
    each has a normal price, under "", and the checks that differ from it."""
    normal = {f"h{i}": {"": {"A": 20000 + 2000 * i, "B": 20400 + 2000 * i}} for i in range(8)}
    rows = []
    for key, checks in {**normal, **special}.items():
        days = {(TODAY + timedelta(days=n)).isoformat() for n in range(1, 280, 4)} | set(checks)
        for day in sorted(days - {""}):
            usual = {s: p * _season(date.fromisoformat(day)) for s, p in checks[""].items()}
            rows.append({
                "key": key, "check_in": day, "nights": 4, "adults": 2, "seen": SEEN,
                "sites": checks.get(day, usual),
            })  # fmt: skip
    write_run(tmp_path, "town", SEEN, rows)
    return load_log(tmp_path, "town", today=TODAY, nights=4, adults=2)


def test_prices_far_above_normal_are_set_aside(tmp_path: Path) -> None:
    logs = _town(
        tmp_path,
        wings={"": {"Agoda.com": 21428, "Trip.com": 21600}, "2027-04-20": WINGS},
        wyndham={"": {"Agoda.com": 29000, "Trip.com": 29200}, "2027-05-27": WYNDHAM},
    )
    wings = logs["wings"].latest("2027-04-20")
    assert wings.quote is None and wings.sites == {} and wings.dummies == WINGS
    wyndham = logs["wyndham"].latest("2027-05-27")
    assert wyndham.sites == {"Trip.com": 22924, "StayForLong": 24548}
    assert (wyndham.quote.total, wyndham.quote.confirmed) == (24548, False)


def test_a_total_repeated_for_months_is_set_aside(tmp_path: Path) -> None:
    dummy = {"Agoda.com": 190000, **dict.fromkeys(RADISSON, 200000), "Trip.com": 220000}
    checks = {
        "": {"Booking.com": 81976, "Agoda.com": 81976},
        "2027-04-06": dummy,
        "2027-04-24": {"Agoda.com": 229332, "Booking.com": 241400},  # partly dummy nights
        "2027-09-07": {"StayForLong": 53976, "Prestigia.com": 59356, **dummy},
        **{f"2027-0{m}-{d}": dummy for m in (5, 6, 7) for d in ("03", "18")},
    }
    radisson = _town(tmp_path, radisson=checks)["radisson"]
    assert radisson.latest("2027-05-18").quote is None
    assert radisson.latest("2027-04-24").quote is None
    september = radisson.latest("2027-09-07")
    assert september.sites == {"StayForLong": 53976, "Prestigia.com": 59356}
    assert (september.quote.total, september.quote.confirmed) == (59356, False)
    # Its ordinary dates are untouched.
    assert radisson.latest("2027-02-04").quote.total == 81976


def test_dummies_on_most_dates_do_not_pass_for_normal(tmp_path: Path) -> None:
    days = [(TODAY + timedelta(days=n)).isoformat() for n in range(1, 280, 4)]
    dummy = {"Agoda.com": 200000, "Booking.com": 200000}
    checks = {"": {"Agoda.com": 50000, "Booking.com": 50500}, **dict.fromkeys(days[25:], dummy)}
    hotel = _town(tmp_path, hotel=checks)["hotel"]
    assert all(hotel.latest(d).quote is None for d in days[25:])
    assert all(hotel.latest(d).quote for d in days[:25])


def test_a_real_peak_stays(tmp_path: Path) -> None:
    """Dash Resort Langkawi in New Year week, at six times its normal price for the season."""
    party = {"A": 90000, "B": 91000}
    logs = _town(
        tmp_path,
        dash={"": {"Agoda.com": 35200, "Trip.com": 35400}, "2027-01-02": DASH},
        # The same high price all through a holiday, and again at a festival six weeks later.
        beach={"": {"A": 22000, "B": 22200}, **{f"2027-01-0{d}": party for d in range(1, 6)},
               "2027-02-14": party},
    )  # fmt: skip
    dash = logs["dash"].latest("2027-01-02")
    # Its two dearest sites are over the line, which leaves the price we show as it was.
    assert dash.quote == firm_price(DASH) and dash.quote.total == 433352
    assert set(dash.dummies) == {"Prestigia.com", "Booking.com"}
    assert not any(c.dummies for checks in logs["beach"].stays.values() for c in checks)


def _few(tmp_path: Path, *checks: tuple[str, dict[str, float]]):
    """The town, and a hotel that only has these checks."""
    _town(tmp_path)
    seen = "2026-12-29T09:00:00+00:00"
    rows = [
        {"key": "new", "check_in": day, "nights": 4, "adults": 2, "seen": seen, "sites": sites}
        for day, sites in checks
    ]
    write_run(tmp_path, "town", seen, rows)
    return load_log(tmp_path, "town", today=TODAY, nights=4, adults=2)["new"]


def test_a_hotels_second_price_shows_up_a_dummy(tmp_path: Path) -> None:
    alone = _few(tmp_path / "1", ("2027-04-20", WINGS))
    assert alone.latest("2027-04-20").quote.total == 1467056  # could be a very dear hotel
    normal = {"Agoda.com": 21428, "Trip.com": 21600}
    both = _few(tmp_path / "2", ("2027-04-20", WINGS), ("2027-03-03", normal))
    assert both.latest("2027-04-20").quote is None and both.latest("2027-04-20").dummies == WINGS
    assert both.latest("2027-03-03").sites == normal


def test_one_check_can_show_up_its_own_dummies(tmp_path: Path) -> None:
    check = _few(tmp_path, ("2027-05-27", WYNDHAM)).latest("2027-05-27")
    assert check.sites == {"Trip.com": 22924, "StayForLong": 24548} and len(check.dummies) == 6


def test_a_new_luxury_hotel_keeps_its_prices(tmp_path: Path) -> None:
    """The Datai Langkawi, from a quiet week to New Year, in a town where others ask 5,000 to 8,500
    a night."""
    prices = {
        "2027-01-02": {"Agoda.com": 1027884, "Booking.com": 1040072},
        "2027-03-13": {"Agoda.com": 174080, "Trip.com": 176000},
        "2027-05-08": {"Agoda.com": 234628, "Trip.com": 240000},
        # The same total months apart, which with more history would look like a dummy.
        "2027-08-08": {"Agoda.com": 440000, "Trip.com": 440000},
    }
    datai = _few(tmp_path, *prices.items())
    assert {d: datai.latest(d).sites for d in prices} == prices


def test_without_a_season_there_is_no_ground_to_judge(tmp_path: Path) -> None:
    row = {"nights": 4, "adults": 2, "seen": SEEN}
    rows = [
        {**row, "key": "new", "check_in": f"2027-02-0{d}", "sites": {"A": p, "B": p}}
        for d, p in ((1, 20000), (3, 21000), (5, 400000))
    ]
    write_run(tmp_path, "town", SEEN, rows)
    new = load_log(tmp_path, "town", today=TODAY, nights=4, adults=2)["new"]
    assert new.latest("2027-02-05").quote.total == 400000


@pytest.mark.parametrize(("nights", "total", "kept"), [(7, 60000, True), (7, 400000, False)])
def test_other_stay_lengths_are_judged_by_the_night(tmp_path, nights, total, kept) -> None:
    _town(tmp_path, hotel={"": {"A": 30000, "B": 30300}})
    seen = "2026-12-29T09:00:00+00:00"
    row = {
        "key": "hotel", "check_in": "2027-03-10", "nights": nights, "adults": 2, "seen": seen,
        "sites": {"A": total, "B": total},
    }  # fmt: skip
    write_run(tmp_path, "town", seen, [row])
    logs = load_log(tmp_path, "town", today=TODAY, nights=4, adults=2)
    assert bool(logs["hotel"].lengths["2027-03-10", nights][0].quote) is kept


def test_the_archive_keeps_every_price(tmp_path: Path) -> None:
    def files() -> dict[Path, bytes]:
        return {f: f.read_bytes() for f in tmp_path.rglob("*") if f.is_file()}

    _town(tmp_path, wings={"": {"A": 21428, "B": 21600}, "2027-04-20": WINGS})
    before = files()
    load_log(tmp_path, "town", today=TODAY, nights=4, adults=2)
    assert before and files() == before
