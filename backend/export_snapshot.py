"""Save this PC's official mandi prices to seed/market_snapshot.json.gz for the online server.

Run from the backend folder:  .venv\\Scripts\\python.exe export_snapshot.py
Then commit and push the file; the server loads it on start-up (see app/services/market/snapshot.py).
"""

from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.db.session import get_engine
from app.services.market import snapshot

if __name__ == "__main__":
    factory = sessionmaker(bind=get_engine(get_settings()), expire_on_commit=False)
    with factory() as db:
        counts = snapshot.export(db)
    print(f"Saved {snapshot.DEFAULT_PATH}")
    for name, n in counts.items():
        print(f"  {name}: {n}")
    if not counts["market_records"]:
        print("No official prices stored yet: run start-windows.bat, wait for the sync, then try again.")
