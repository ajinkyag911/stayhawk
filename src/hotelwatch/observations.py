"""The archive: every price the deal finder has ever seen. Everything else is worked out from it.

One row per hotel, check-in date and check, with the price on every travel site. Nothing in it is
ever rewritten.

Layout: ``data/finder/observations/<location>/<YYYY-MM>/<run time>.jsonl.gz``, one immutable file
per run, so overlapping workflow runs never conflict and git stores each run once. Any tool that
reads gzipped JSON lines can query it, for example DuckDB::

    select key, check_in, seen, price
    from read_json_auto('data/finder/observations/*/*/*.jsonl.gz')

Row fields: ``seen`` (UTC time of the check), ``location``, ``key`` (TripAdvisor hotel key),
``check_in``, ``nights``, ``adults``, ``currency``, ``price`` (cheapest stay total, null when no
site listed a rate), ``sites`` (site → stay total), ``taxes`` (only when the source states them) and
``why``, the reason for the check (``sampling.py``): ``sweep`` for the comparison group's fixed
stays, ``scan`` for the round of all hotels, ``recheck`` for a stay shown on the page, ``audit`` for
a random stay that tests our estimates and ``length`` for another stay length. Until Dec 2026
``sweep`` was every hotel's fixed schedule and ``explore`` a date expected to be cheap. Trends use
``sweep`` rows only: the others follow the cheap dates or change from day to day.
"""

from __future__ import annotations

import gzip
import json
import logging
import zlib
from collections.abc import Iterable, Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

SUFFIX = ".jsonl.gz"


def archive_dir(finder_dir: Path) -> Path:
    return finder_dir / "observations"


def archive_path(finder_dir: Path, location: str, run_at: str) -> Path:
    t = datetime.fromisoformat(run_at).astimezone(UTC)
    name = t.strftime("%Y%m%dT%H%M%SZ") + SUFFIX
    return archive_dir(finder_dir) / location / t.strftime("%Y-%m") / name


def to_row(obs: dict[str, Any], location: str, adults: int) -> dict[str, Any]:
    row = {
        "seen": obs["seen"],
        "location": location,
        "key": obs["key"],
        "check_in": obs["d"],
        "nights": obs["nights"],
        "adults": adults,
        "currency": "INR",
        "price": obs["p"],
        "sites": obs["sites"],
        "why": obs.get("why", "sweep"),
    }
    if obs.get("taxes"):
        row["taxes"] = obs["taxes"]
    return row


def write_run(
    finder_dir: Path, location: str, run_at: str, rows: Iterable[dict[str, Any]]
) -> Path | None:
    """Store one run. Returns the file, or None when there was nothing to store."""
    rows = sorted(rows, key=lambda r: (r["key"], r["check_in"], r["seen"]))
    if not rows:
        return None
    path = archive_path(finder_dir, location, run_at)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows)
    # mtime=0 keeps the bytes identical when the same run is written twice.
    path.write_bytes(gzip.compress(text.encode(), mtime=0))
    return path


def first_day(finder_dir: Path, location: str = "*") -> date | None:
    """The day of the earliest run on file, for one place or all, read from the file names."""
    names = [p.name[:8] for p in archive_dir(finder_dir).glob(f"{location}/*/*{SUFFIX}")]
    return datetime.strptime(min(names), "%Y%m%d").date() if names else None


def read_archive(
    finder_dir: Path, location: str, *, since: date | None = None
) -> Iterator[dict[str, Any]]:
    """Every archived row for a location, oldest run first. ``since`` skips runs before a day.

    A file that can't be read is skipped with a warning: one bad file must not take the page down.
    """
    first = since.strftime("%Y%m%d") if since else ""
    for path in sorted((archive_dir(finder_dir) / location).glob(f"*/*{SUFFIX}")):
        if path.name[:8] < first:
            continue
        try:
            text = gzip.decompress(path.read_bytes()).decode()
            rows = [json.loads(line) for line in text.splitlines() if line]
        except (OSError, EOFError, ValueError, zlib.error) as exc:
            log.warning("skipping unreadable archive file %s: %s", path, exc)
            continue
        yield from rows
