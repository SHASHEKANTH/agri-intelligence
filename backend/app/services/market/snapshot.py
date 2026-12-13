"""Price snapshot: carries official records fetched on one machine to a server that cannot reach
data.gov.in (the API refuses connections from many servers outside India).

`export` writes the observed (official) records, the mandi directory, district centres and the
successful sync log to a gzip file, one JSON row per line. `load_if_empty` streams that file into an
empty database in small batches, so a 512 MB server can load hundreds of thousands of rows. Rows keep
their original source, dates and retrieval time, so freshness labels stay truthful. Synthetic test
records are never exported.
"""

from __future__ import annotations

import gzip
import json
import logging
from datetime import date, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Date, DateTime, func, insert, select
from sqlalchemy.orm import Session

from app.db.models import DistrictCentre, Mandi, MarketRecord, SyncRun

logger = logging.getLogger(__name__)

DEFAULT_PATH = Path(__file__).resolve().parents[3] / "seed" / "market_snapshot.json.gz"
VERSION = 2
# Set when this server started from a snapshot: {"exported_at": ..., "loaded_at": ...}.
STATE: dict[str, str] | None = None
BATCH = 2000
_MODELS = {
    "market_records": MarketRecord,
    "mandis": Mandi,
    "district_centres": DistrictCentre,
    "sync_runs": SyncRun,
}
_QUERIES = {
    "market_records": select(MarketRecord).where(MarketRecord.data_kind == "observed"),
    "mandis": select(Mandi),
    "district_centres": select(DistrictCentre),
    "sync_runs": select(SyncRun).where(SyncRun.status.in_(("success", "partial"))),
}


def _columns(model: Any) -> list[str]:
    # Auto-increment ids are not carried over; the target database assigns its own.
    return [c.key for c in model.__table__.columns if not (c.key == "id" and c.autoincrement)]


def _plain(v: Any) -> Any:
    return v.isoformat() if isinstance(v, (date, datetime)) else v


def export(db: Session, path: Path = DEFAULT_PATH) -> dict[str, int]:
    cols = {name: _columns(model) for name, model in _MODELS.items()}
    counts = dict.fromkeys(_MODELS, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as f:
        header = {"version": VERSION, "exported_at": datetime.now().astimezone().isoformat(), "columns": cols}
        f.write(json.dumps(header) + "\n")
        for name, query in _QUERIES.items():
            for obj in db.scalars(query.execution_options(yield_per=5000)):
                f.write(json.dumps([name, [_plain(getattr(obj, c)) for c in cols[name]]]) + "\n")
                counts[name] += 1
    return counts


def _converters(model: Any, names: list[str]) -> list[Any]:
    out = []
    for n in names:
        t = model.__table__.columns[n].type
        if isinstance(t, DateTime):
            out.append(lambda v: v if v is None else datetime.fromisoformat(v))
        elif isinstance(t, Date):
            out.append(lambda v: v if v is None else date.fromisoformat(v))
        else:
            out.append(lambda v: v)
    return out


def load_if_empty(db: Session, path: Path = DEFAULT_PATH) -> dict[str, int] | None:
    """Load the snapshot when the database holds no official records yet. Returns counts, or None."""
    if not path.exists():
        return None
    has_rows = db.scalar(
        select(func.count()).select_from(MarketRecord).where(MarketRecord.data_kind == "observed")
    )
    if has_rows:
        return None
    with gzip.open(path, "rt", encoding="utf-8") as f:
        header = json.loads(f.readline() or "{}")
        if header.get("version") != VERSION:
            logger.warning("Price snapshot version %s not supported; skipped", header.get("version"))
            return None
        cols: dict[str, list[str]] = header["columns"]
        conv = {n: _converters(_MODELS[n], cols[n]) for n in cols if n in _MODELS}
        # Directory tables keyed by name: skip keys the database already has (e.g. district centres).
        existing = {
            name: set(db.scalars(select(getattr(model, model.__table__.primary_key.columns.keys()[0]))))
            for name, model in _MODELS.items()
            if name in ("mandis", "district_centres")
        }
        counts = dict.fromkeys(_MODELS, 0)
        buffers: dict[str, list[dict[str, Any]]] = {n: [] for n in _MODELS}

        def flush(name: str) -> None:
            if buffers[name]:
                db.execute(insert(_MODELS[name]), buffers[name])
                db.commit()
                counts[name] += len(buffers[name])
                buffers[name] = []

        for line in f:
            name, values = json.loads(line)
            if name not in conv:
                continue
            row = {c: fn(v) for c, fn, v in zip(cols[name], conv[name], values, strict=True)}
            if name in existing:
                key = row[_MODELS[name].__table__.primary_key.columns.keys()[0]]
                if key in existing[name]:
                    continue
                existing[name].add(key)
            buffers[name].append(row)
            if len(buffers[name]) >= BATCH:
                flush(name)
        for name in _MODELS:
            flush(name)
    global STATE
    STATE = {
        "exported_at": header.get("exported_at") or "",
        "loaded_at": datetime.now().astimezone().isoformat(),
    }
    logger.info("Loaded price snapshot: %s", counts)
    return counts
