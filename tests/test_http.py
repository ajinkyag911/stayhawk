from __future__ import annotations

import http.client
import urllib.request

import pytest

from hotelwatch import http as hw_http
from hotelwatch.http import HttpError, fetch_json


class _Reply:
    def __init__(self, body: bytes | Exception) -> None:
        self.body = body

    def __enter__(self) -> _Reply:
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def read(self) -> bytes:
        if isinstance(self.body, Exception):
            raise self.body
        return self.body


@pytest.fixture
def replies(monkeypatch: pytest.MonkeyPatch) -> list[_Reply | Exception]:
    queue: list[_Reply | Exception] = []

    def urlopen(req, timeout):
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(hw_http.time, "sleep", lambda s: None)
    return queue


def test_dropped_connections_are_retried(replies) -> None:
    replies += [
        http.client.RemoteDisconnected("closed"),
        _Reply(http.client.IncompleteRead(b"{")),
        _Reply(b'{"ok": 1}'),
    ]
    assert fetch_json("https://x.test") == {"ok": 1}


def test_giving_up_raises_our_own_error(replies) -> None:
    replies += [ConnectionResetError("reset")] * 3
    with pytest.raises(HttpError, match="giving up"):
        fetch_json("https://x.test")


def test_undecodable_body_is_our_own_error(replies) -> None:
    replies += [_Reply(b"\xff\xfe\x00bad")]
    with pytest.raises(HttpError, match="non-JSON"):
        fetch_json("https://x.test")
