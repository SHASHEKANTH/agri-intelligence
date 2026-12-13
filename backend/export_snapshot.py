"""Save this PC's official mandi prices to seed/market_snapshot.json.gz for the online server.

Run from the backend folder:  .venv\\Scripts\\python.exe export_snapshot.py
Then commit and push the file; the server loads it on start-up (see app/services/market/snapshot.py).
"""

from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.db.session import get_engine
from app.services.market import geo, snapshot

if __name__ == "__main__":
    factory = sessionmaker(bind=get_engine(get_settings()), expire_on_commit=False)
    settings = get_settings()
    with factory() as db:
        # Distances online need district locations; only this PC can fetch them from data.gov.in.
        print("Looking up district locations for distances (first time takes several minutes)...")

        def show(i: int, n: int, state: str, district: str, c: object) -> None:
            if i == 1 or i % 25 == 0 or i == n:
                print(f"  {i}/{n} {district}, {state}: {'found' if c else 'not found'}", flush=True)

        got = geo.fill_district_centres(db, settings, progress=show)
        print(
            f"  districts with mandis: {got['districts']}, already known: {got['already_known']}, "
            f"found now: {got['found']}, found by spelling: {got.get('matched_spelling', 0)}, "
            f"not in directory: {got['not_found']}, could not fetch: {got['failed']}"
        )
        if got["failed"]:
            print(
                "  Some look-ups failed (internet or data.gov.in problem). Prices are still saved; run again later."
            )
        counts = snapshot.export(db)
    print(f"Saved {snapshot.DEFAULT_PATH}")
    for name, n in counts.items():
        print(f"  {name}: {n}")
    if not counts["market_records"]:
        print("No official prices stored yet: run start-windows.bat, wait for the sync, then try again.")
