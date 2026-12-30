from __future__ import annotations

from pathlib import Path

from hotelwatch.observations import read_archive, write_run


def test_a_damaged_archive_file_is_skipped(tmp_path: Path) -> None:
    row = {"key": "k", "check_in": "2027-01-07", "seen": "2026-12-01T00:00:00+00:00"}
    good = write_run(tmp_path, "goa", "2026-12-01T00:00:00+00:00", [row])
    bad = write_run(tmp_path, "goa", "2026-12-02T00:00:00+00:00", [row])
    data = bytearray(bad.read_bytes())
    for i in range(10, len(data)):  # whichever byte is hit, the rest of the archive still loads
        broken = bytearray(data)
        broken[i] ^= 0xFF
        bad.write_bytes(broken)
        assert row in list(read_archive(tmp_path, "goa"))
    assert good.exists()
