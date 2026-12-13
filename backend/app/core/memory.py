"""Keep memory low on small servers (Render's free plan allows 512 MB).

* glibc gives every thread its own malloc arena; with a thread pool that multiplies memory.
  Two arenas are plenty for this app.
* After a request, `malloc_trim` hands freed memory back to the operating system, so one large
  pandas calculation does not keep the process big.
* `limit_threads` caps how many synchronous requests run at once, so several heavy
  calculations do not stack up.
Each step is skipped quietly where it is not available (macOS, Windows, musl).
"""

from __future__ import annotations

import ctypes
import ctypes.util
import logging

logger = logging.getLogger(__name__)

_M_ARENA_MAX = -8
_libc = None
try:
    _name = ctypes.util.find_library("c")
    if _name:
        _libc = ctypes.CDLL(_name)
        _libc.malloc_trim  # noqa: B018 - glibc only; raises AttributeError elsewhere
except (OSError, AttributeError):
    _libc = None


def limit_arenas(count: int = 2) -> None:
    if _libc is not None:
        try:
            _libc.mallopt(_M_ARENA_MAX, count)
        except Exception:  # pragma: no cover - best effort
            logger.debug("mallopt not available")


def trim() -> None:
    if _libc is not None:
        try:
            _libc.malloc_trim(0)
        except Exception:  # pragma: no cover - best effort
            pass


def limit_threads(count: int) -> None:
    """Cap the worker threads FastAPI uses for synchronous endpoints (default 40)."""
    import anyio.to_thread

    anyio.to_thread.current_default_thread_limiter().total_tokens = count


class TrimMemoryMiddleware:
    """Pure ASGI middleware: return freed memory to the OS after each HTTP request."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        try:
            await self.app(scope, receive, send)
        finally:
            if scope["type"] == "http":
                trim()
