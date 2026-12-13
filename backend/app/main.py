"""FastAPI application factory for AGRI INTELLIGENCE.

Run locally:  uvicorn app.main:app --reload --port 8000
Docs:         http://localhost:8000/docs
"""

import logging
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.api.router import api_router
from app.core.cache import ResponseCacheMiddleware
from app.core.config import API_PREFIX, APP_NAME, APP_VERSION, Settings, get_settings
from app.core.errors import CatchAllMiddleware, SafeJSONResponse, register_exception_handlers
from app.core.logging import configure_logging
from app.core.memory import TrimMemoryMiddleware, limit_arenas, limit_threads
from app.schemas.common import ErrorResponse

# Before any worker thread starts: fewer malloc arenas means far less memory per thread.
limit_arenas(2)

DESCRIPTION = """
Agricultural supply-demand mismatch and price-volatility prediction engine
(HackIgnite 1.0 · PS02).

**Data-integrity contract:** every response distinguishes *observed* historical
records from *forecast* (modelled) and *simulated* (what-if) values. Synthetic
demonstration data is always labelled as such.

Units: prices in **₹ per quintal**, quantities in **quintals**.
"""


# Asked once after start-up so the first visitor gets the dashboard, alerts and crop list at once.
WARM_UP_PATHS = ("/crops", "/regions", "/market-data/overview", "/market-data/signals")


def warm_up(settings: Settings) -> None:
    import os
    import time

    import httpx

    base = f"http://127.0.0.1:{os.environ.get('PORT', '8000')}{API_PREFIX}"
    log = logging.getLogger(__name__)
    for _attempt in range(30):  # the server may still be opening its port
        try:
            with httpx.Client(timeout=300, trust_env=False) as c:
                for path in WARM_UP_PATHS:
                    c.get(base + path)
            log.info("Warm-up done")
            return
        except httpx.TransportError:
            time.sleep(2)
        except Exception:
            log.debug("Warm-up failed", exc_info=True)
            return


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        limit_threads(settings.max_worker_threads)
        from sqlalchemy.orm import sessionmaker

        from app.db.session import get_engine
        from app.services.market import crop_master, snapshot, sync

        factory = sessionmaker(bind=get_engine(settings), expire_on_commit=False)
        try:
            with factory() as db:
                crop_master.ensure_seeded(db)
                crop_master.rematch_unmatched(db)
        except Exception:  # the database may be unreachable; /health reports it
            logging.getLogger(__name__).exception("Crop master seeding failed")
        if settings.app_env != "test":
            # Servers that cannot reach data.gov.in start from the snapshot made on a PC that can.
            # Loaded in the background so the server answers (and the host sees the port) at once.
            def load_snapshot() -> None:
                try:
                    with factory() as db:
                        snapshot.load_if_empty(db)
                except Exception:
                    logging.getLogger(__name__).exception("Loading the price snapshot failed")
                if settings.response_cache:
                    warm_up(settings)

            threading.Thread(target=load_snapshot, name="price-snapshot", daemon=True).start()
        sync.start_scheduler(settings, factory)
        yield
        sync.stop_scheduler()

    app = FastAPI(
        lifespan=lifespan,
        title=APP_NAME,
        version=APP_VERSION,
        description=DESCRIPTION,
        responses={500: {"model": ErrorResponse, "description": "Unexpected server error"}},
        default_response_class=SafeJSONResponse,
    )
    # Order matters: the last middleware added is the outermost, so CORS wraps the catch-all
    # and error responses still carry the CORS headers.
    app.add_middleware(CatchAllMiddleware)
    app.add_middleware(TrimMemoryMiddleware)
    # Read-only market answers are kept until the data changes (see app/core/cache.py).
    if settings.response_cache:
        from sqlalchemy.orm import sessionmaker

        from app.db.session import get_engine

        app.add_middleware(
            ResponseCacheMiddleware,
            session_factory=sessionmaker(bind=get_engine(settings), expire_on_commit=False),
        )
    # Alert and price lists are large JSON; compressed they are about a tenth of the size.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    register_exception_handlers(app)
    app.include_router(api_router, prefix=API_PREFIX)

    @app.get("/", include_in_schema=False)
    def root() -> dict[str, str]:
        return {
            "service": APP_NAME,
            "version": APP_VERSION,
            "docs": "/docs",
            "health": f"{API_PREFIX}/health",
        }

    return app


app = create_app()
