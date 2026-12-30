"""The one place that asks what day it is, so tests can pin it."""

from __future__ import annotations

from datetime import UTC, date, datetime


def today() -> date:
    """Today in UTC. Asia is ahead of UTC, so a check-in is never dropped early."""
    return datetime.now(UTC).date()
