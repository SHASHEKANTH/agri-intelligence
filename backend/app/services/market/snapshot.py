"""Price snapshot: carries official records fetched on one machine to a server that cannot reach
data.gov.in (the API refuses connections from many servers outside India).

`export` writes the observed (official) records, the mandi directory, district centres and the
successful sync log to a gzip JSON file. `load_if_empty` loads that file into an empty database at
start-up. Rows keep their original source, dates and retrieval time, so freshness labels stay
truthful. Synthetic test records are never exported.
"""

from __future__ import annotations

import gzip
import json
import logging
from datetime import date, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Date, DateTime, func, select
from sqlalchemy.orm import Session

from app.db.models import DistrictCentre, Mandi, MarketRecord, SyncRun

logger = logging.getLogger(__name__)

DEFAULT_PATH = Path(__file__).resolve().parents[3] / "seed" / "market_snapshot.json.gz"
VERSION = 1
_TABLES = (
    ("market_records", MarketRecord),
    ("mandis", Mandi),
    ("district_centres", DistrictCentre),
    ("sync_runs", SyncRun),
)


def _row(obj: Any, skip_id: bool) -> dict[str, Any]:
    out = {}
    for col in obj.__table__.columns:
        if skip_id and col.name == "id":
            continue
        v = getattr(obj, col.key)
        out[col.key] = v.isoformat() if isinstance(v, (date, datetime)) else v
    return out


def _parse(model: Any, row: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for col in model.__table__.columns:
        if col.key not in row:
            continue
        v = row[col.key]
        if v is not None and isinstance(col.type, DateTime):
            v = datetime.fromisoformat(v)
        elif v is not None and isinstance(col.type, Date):
            v = date.fromisoformat(v)
        out[col.key] = v
    return out


def export(db: Session, path: Path = DEFAULT_PATH) -> dict[str, int]:
    data: dict[str, Any] = {"version": VERSION, "exported_at": datetime.now().astimezone().isoformat()}
    data["market_records"] = [
        _row(r, True) for r in db.scalars(select(MarketRecord).where(MarketRecord.data_kind == "observed"))
    ]
    data["mandis"] = [_row(m, False) for m in db.scalars(select(Mandi))]
    data["district_centres"] = [_row(d, False) for d in db.scalars(select(DistrictCentre))]
    data["sync_runs"] = [
        _row(s, True) for s in db.scalars(select(SyncRun).where(SyncRun.status.in_(("success", "partial"))))
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"))
    return {name: len(data[name]) for name, _ in _TABLES}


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
        data = json.load(f)
    if data.get("version") != VERSION:
        logger.warning("Price snapshot version %s not supported; skipped", data.get("version"))
        return None
    counts = {}
    for name, model in _TABLES:
        rows = data.get(name) or []
        if model is not MarketRecord and model is not SyncRun:
            # Directory tables: only add keys that are not there yet.
            pk = model.__table__.primary_key.columns.keys()[0]
            have = set(db.scalars(select(getattr(model, pk))))
            rows = [r for r in rows if r.get(pk) not in have]
        db.add_all(model(**_parse(model, r)) for r in rows)
        counts[name] = len(rows)
    db.commit()
    logger.info("Loaded price snapshot: %s", counts)
    return counts
