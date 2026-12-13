"""The price snapshot carries official records to a server that cannot reach data.gov.in."""

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from app.core.config import Settings
from app.db.models import MarketRecord
from app.db.session import get_engine
from app.main import create_app
from app.services import datasets
from app.services.market import snapshot

API = "/api/v1"
CSV = (
    "State,District,Market,Commodity,Variety,Grade,Arrival_Date,Min_Price,Max_Price,Modal_Price\n"
    "Karnataka,Kolar,Kolar,Tomato,Hybrid,FAQ,01/12/2026,800,1600,1200\n"
    "Karnataka,Kolar,Kolar,Tomato,Hybrid,FAQ,02/12/2026,900,1700,1300\n"
)


def _session(settings: Settings):
    return sessionmaker(bind=get_engine(settings), expire_on_commit=False)()


def test_export_then_load_into_an_empty_server(client, settings, tmp_path):
    r = client.post(
        f"{API}/sources/import",
        files={"file": ("prices.csv", CSV, "text/csv")},
        data={"data_kind": "observed", "source_note": "Agmarknet report download"},
    )
    assert r.status_code == 201, r.text
    client.post(f"{API}/sources/synthetic", json={"days": 30})  # synthetic rows are never exported
    path = tmp_path / "snap.json.gz"
    with _session(settings) as db:
        counts = snapshot.export(db, path)
    assert counts["market_records"] == 2 and counts["sync_runs"] >= 1

    fresh = Settings(**{**settings.model_dump(), "database_url": f"sqlite:///{tmp_path}/fresh.db"})
    with _session(fresh) as db:
        assert snapshot.load_if_empty(db, path)["market_records"] == 2
        assert snapshot.load_if_empty(db, path) is None  # second start-up: data already there
        rows = db.scalars(select(MarketRecord)).all()
        assert {r.data_kind for r in rows} == {"observed"} and {r.source for r in rows} == {"csv_upload"}

    datasets.invalidate()
    app = create_app(fresh)
    from app.core.config import get_settings

    app.dependency_overrides[get_settings] = lambda: fresh
    p = TestClient(app).get(f"{API}/market-data/prices", params={"crop_id": "tomato"}).json()
    assert p["rows"] and p["rows"][0]["modal_price"] in (1200.0, 1300.0)


def test_missing_snapshot_is_ignored(settings, tmp_path):
    with _session(settings) as db:
        assert snapshot.load_if_empty(db, tmp_path / "none.json.gz") is None
        assert db.scalar(select(func.count()).select_from(MarketRecord)) == 0


def test_sources_report_snapshot_and_unreachable_source(client, settings, monkeypatch):
    from app.db.models import SyncRun

    monkeypatch.setattr(snapshot, "STATE", {"exported_at": "2026-12-13T05:23:00+05:30", "loaded_at": "x"})
    with _session(settings) as db:
        db.add(
            SyncRun(
                source="ogd_current",
                trigger="scheduled",
                status="failed",
                error="Network error contacting data.gov.in: ConnectError",
            )
        )
        db.commit()
    j = client.get(f"{API}/sources").json()
    assert j["snapshot"]["exported_at"].startswith("2026-12-13") and j["source_unreachable"] is True
