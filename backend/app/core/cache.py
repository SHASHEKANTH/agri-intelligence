"""Remember read-only market answers until the data changes.

Prices, alerts, overviews and forecasts are worked out from the stored records. They only change when
records are added (a refresh, an import, a new price snapshot), when the alert settings change, or when
the date changes. So the first answer for a URL is kept and sent again for the same URL, as long as
those three things are the same. Free hosting has very little CPU; without this every page visit
recalculated the same numbers (2-8 s each).

Only GET requests to the paths in CACHED_PREFIXES are kept, only successful JSON answers, and only up to
MAX_BYTES in total (the oldest unused answers are dropped first).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from anyio import to_thread
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core.config import API_PREFIX

logger = logging.getLogger(__name__)

CACHED_PREFIXES = tuple(API_PREFIX + p for p in ("/crops", "/regions", "/mandis", "/market-data/", "/search"))
MAX_BYTES = 24 * 1024 * 1024
MAX_ENTRY_BYTES = 2 * 1024 * 1024
# The version check reads the whole records table (0.7 s on a free server), so its result is reused until
# anything is saved to the database (any commit, from any request or background job). It is also checked
# again after VERSION_MAX_AGE_SECONDS, so the change of date is noticed.
VERSION_MAX_AGE_SECONDS = 300.0
_commits = 0


def _count_commit(_session: Session) -> None:
    global _commits
    _commits += 1


event.listen(Session, "after_commit", _count_commit)

Scope = dict[str, Any]


def data_version(db: Session) -> str:
    """Changes when records, settings or the date change."""
    from app.db.models import AppSetting
    from app.repositories import records as rec_repo
    from app.services.market import freshness

    settings = db.execute(select(AppSetting.key, AppSetting.value).order_by(AppSetting.key)).all()
    return json.dumps(
        [list(rec_repo.fingerprint(db)), [list(s) for s in settings], freshness.today_ist().isoformat()],
        default=str,
    )


def _timing(state: str, check_ms: float) -> list[tuple[bytes, bytes]]:
    """X-Cache: hit / miss, and how long the data-version check took (for checking speed from outside)."""
    return [(b"x-cache", state.encode()), (b"server-timing", f"version;dur={check_ms:.0f}".encode())]


class ResponseCacheMiddleware:
    def __init__(self, app: Any, session_factory: Callable[[], Session]):
        self.app = app
        self.session_factory = session_factory
        self.entries: OrderedDict[tuple[str, str], tuple[int, list, bytes]] = OrderedDict()
        self.size = 0
        self.locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._known: tuple[int, float, str] | None = None

    def clear(self) -> None:
        self.entries.clear()
        self.size = 0

    def _version(self) -> str:
        known = self._known
        if (
            known is not None
            and known[0] == _commits
            and time.monotonic() - known[1] < VERSION_MAX_AGE_SECONDS
        ):
            return known[2]
        commits = _commits  # read before: a commit during the check makes the next request check again
        with self.session_factory() as db:
            v = data_version(db)
        self._known = (commits, time.monotonic(), v)
        return v

    async def __call__(self, scope: Scope, receive: Callable, send: Callable) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if scope.get("method") != "GET" or not path.startswith(CACHED_PREFIXES):
            await self.app(scope, receive, send)
            return
        t0 = time.perf_counter()
        try:
            version = await to_thread.run_sync(self._version)
        except Exception:  # database busy or unreachable: answer normally
            logger.debug("cache version check failed", exc_info=True)
            await self.app(scope, receive, send)
            return
        check_ms = (time.perf_counter() - t0) * 1000
        url = path + "?" + scope.get("query_string", b"").decode("latin-1")
        key = (url, version)
        # One calculation per URL at a time: visitors asking for the same page wait for that answer.
        lock = self.locks.setdefault(key, asyncio.Lock())
        async with lock:
            hit = self.entries.get(key)
            if hit is None:
                await self._run_and_store(scope, receive, send, key, check_ms)
        if not lock.locked():
            self.locks.pop(key, None)
        if hit is not None:
            if key in self.entries:
                self.entries.move_to_end(key)
            status, headers, body = hit
            # A fresh list: the compression layer outside adds its headers to the list it is given.
            await send(
                {
                    "type": "http.response.start",
                    "status": status,
                    "headers": [*headers, *_timing("hit", check_ms)],
                }
            )
            await send({"type": "http.response.body", "body": body})

    async def _run_and_store(
        self, scope: Scope, receive: Callable, send: Callable, key: tuple[str, str], check_ms: float
    ) -> None:
        start: dict[str, Any] = {}
        chunks: list[bytes] = []

        async def capture(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                # Copy now: the compression layer outside changes these headers in place.
                start.update(message, headers=[tuple(h) for h in message.get("headers", [])])
                message = {**message, "headers": [*start["headers"], *_timing("miss", check_ms)]}
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))
            await send(message)

        await self.app(scope, receive, capture)
        headers = list(start.get("headers", []))
        content_type = next((v for k, v in headers if k.lower() == b"content-type"), b"")
        body = b"".join(chunks)
        if start.get("status") != 200 or not content_type.startswith(b"application/json"):
            return
        if len(body) > MAX_ENTRY_BYTES:
            return
        # Answers for an older data version can never be used again.
        for old in [k for k in self.entries if k[0] == key[0] and k[1] != key[1]]:
            self.size -= len(self.entries.pop(old)[2])
        self.entries[key] = (200, headers, body)
        self.size += len(body)
        while self.size > MAX_BYTES and self.entries:
            _, (_, _, dropped) = self.entries.popitem(last=False)
            self.size -= len(dropped)
