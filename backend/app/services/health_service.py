"""Health-check logic, kept out of the route so it can be unit-tested and reused."""

import importlib
import importlib.util
import time
from datetime import UTC, datetime
from importlib import metadata

from app.core.config import APP_VERSION, SERVICE_ID, Settings
from app.schemas.health import DependencyHealth, HealthResponse

_STARTED_AT = time.monotonic()

# Libraries the analytics engine depends on; a missing one means a broken deploy.
_REQUIRED_LIBS = ("pandas", "numpy")
# Optional: without them the ARIMA / Random Forest models are skipped (other features keep working).
_OPTIONAL_LIBS = {"sklearn": "sklearn.ensemble", "statsmodels": "statsmodels.tsa.arima.model"}
_DISTRIBUTIONS = {"sklearn": "scikit-learn"}


def _version(dist: str) -> str:
    try:
        return metadata.version(dist)
    except metadata.PackageNotFoundError:
        return "?"


def check_analytics_stack() -> DependencyHealth:
    versions: list[str] = []
    for lib in _REQUIRED_LIBS:
        try:
            mod = importlib.import_module(lib)
        except Exception:
            return DependencyHealth(name="analytics_stack", status="error", detail=f"{lib} cannot be loaded")
        versions.append(f"{lib} {getattr(mod, '__version__', '?')}")
    missing: list[str] = []
    for lib, probe in _OPTIONAL_LIBS.items():
        # Only checks that the library is installed. Importing sklearn and statsmodels here would add
        # about 95 MB to every server that is merely asked for its health (512 MB hosting plans).
        try:
            found = importlib.util.find_spec(probe.split(".")[0]) is not None  # top level: no import
        except Exception:  # broken install, or blocked by Windows Smart App Control
            found = False
        if found:
            versions.append(f"{lib} {_version(_DISTRIBUTIONS.get(lib, lib))}")
        else:
            missing.append(lib)
    if missing:
        detail = (
            ", ".join(versions) + f" — cannot load {', '.join(missing)}: some prediction methods are skipped"
        )
        return DependencyHealth(name="analytics_stack", status="degraded", detail=detail)
    return DependencyHealth(name="analytics_stack", status="ok", detail=", ".join(versions))


def check_database(settings: Settings) -> DependencyHealth:
    from app.db.session import ping

    kind = settings.database_kind
    try:
        ping(settings)
    except Exception as exc:  # report, never crash the health check
        return DependencyHealth(name="database", status="error", detail=f"{kind}: {type(exc).__name__}")
    detail = "Supabase/PostgreSQL connected" if kind == "postgresql" else "Local SQLite file connected"
    return DependencyHealth(name="database", status="ok", detail=detail)


def build_health(settings: Settings) -> HealthResponse:
    deps = [check_analytics_stack(), check_database(settings)]
    overall = "degraded" if any(d.status == "error" for d in deps) else "ok"
    return HealthResponse(
        status=overall,
        service=SERVICE_ID,
        version=APP_VERSION,
        environment=settings.app_env,
        timestamp=datetime.now(UTC),
        uptime_seconds=round(time.monotonic() - _STARTED_AT, 2),
        dependencies=deps,
    )
