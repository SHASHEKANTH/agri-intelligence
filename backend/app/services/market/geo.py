"""Estimated road distances between the farmer and mandis.

Coordinates come only from real sources:
- a mandi's own coordinates when the market catalogue has them (approximate town centre), or
- the centre of the mandi's district: the median latitude/longitude of the post offices listed for
  that district in the official India Pincode Directory (data.gov.in), or
- the farmer's device location (browser GPS), sent by the farmer.
Nothing is guessed: when no coordinates are found the distance is left for the farmer to enter.

Road distance is ESTIMATED as straight-line distance x ROAD_FACTOR and is always labelled so.
"""

import logging
import math
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from difflib import SequenceMatcher, get_close_matches
from statistics import median
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import DistrictCentre, Mandi
from app.repositories import records as rec_repo
from app.services.market import regions
from app.services.market.sources.normalise import flat
from app.services.market.sources.ogd import OgdClient, SourceError

logger = logging.getLogger(__name__)

ROAD_FACTOR = 1.3  # typical ratio of road to straight-line distance; shown to the user
_MIN_OFFICES = 3
_OUTLIER_KM = 120.0  # post offices this far from the district median are treated as data errors
_RETRY_NOT_FOUND = timedelta(days=7)
# India's bounding box, to drop missing/garbled coordinates in the directory.
_LAT, _LON = (6.0, 37.6), (68.0, 97.6)
# After the directory cannot be reached (e.g. data.gov.in refuses servers outside India), skip new
# look-ups for a while so a page asking for 40 mandis does not wait on 40 failing requests.
_BACKOFF_SECONDS = 600.0
_offline_until = 0.0


def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    (lat1, lon1), (lat2, lon2) = a, b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def _num(v: Any) -> float | None:
    try:
        x = float(str(v).strip())
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def centre_of(records: list[dict[str, Any]]) -> tuple[float, float, int] | None:
    """Robust centre of post-office coordinates: median, then drop far-away points, then median again."""
    pts = []
    for r in records:
        lat = _num(r.get("latitude") or r.get("lat"))
        lon = _num(r.get("longitude") or r.get("long") or r.get("lon"))
        if lat is not None and lon is not None and _LAT[0] <= lat <= _LAT[1] and _LON[0] <= lon <= _LON[1]:
            pts.append((lat, lon))
    if len(pts) < _MIN_OFFICES:
        return None
    m = (median(p[0] for p in pts), median(p[1] for p in pts))
    near = [p for p in pts if haversine_km(p, m) <= _OUTLIER_KM]
    if len(near) < _MIN_OFFICES:
        return None
    return median(p[0] for p in near), median(p[1] for p in near), len(near)


def _key(state: str, district: str) -> str:
    return f"{state.strip().lower()}|{district.strip().lower()}"


def district_centre(
    db: Session, settings: Settings, state: str, district: str, *, client: OgdClient | None = None
) -> tuple[float, float] | None:
    key = _key(state, district)
    row = db.get(DistrictCentre, key)
    now = datetime.now(UTC)
    if row is not None:
        fetched = row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=UTC)
        if row.lat is not None or now - fetched < _RETRY_NOT_FOUND:
            return (row.lat, row.lon) if row.lat is not None else None
    if client is None and not settings.ogd_configured:
        return None
    global _offline_until
    if time.monotonic() < _offline_until:
        return None
    own = client is None
    c = client or OgdClient(settings)
    found: tuple[float, float, int] | None = None
    try:
        tried: set[tuple[str, str]] = set()
        for st, dist in (
            (state.upper(), district.upper()),
            (state.title(), district.title()),
            (state, district),
        ):
            if (st, dist) in tried:
                continue
            tried.add((st, dist))
            page = c.fetch_page(
                settings.ogd_pincode_resource_id,
                offset=0,
                limit=1000,
                filters={"statename": st, "district": dist},
            )
            found = centre_of([flat(r) for r in page.records])
            if found:
                break
    except SourceError as exc:  # network / quota problem: do not remember as "not found"
        logger.warning("district centre lookup failed for %s: %s", key, exc)
        _offline_until = time.monotonic() + _BACKOFF_SECONDS
        return None
    finally:
        if own:
            c.close()
    if row is None:
        row = DistrictCentre(key=key, state=state, district=district)
        db.add(row)
    row.lat, row.lon = (found[0], found[1]) if found else (None, None)
    row.offices = found[2] if found else 0
    row.fetched_at = now
    db.commit()
    return (row.lat, row.lon) if found else None


def fill_district_centres(
    db: Session,
    settings: Settings,
    *,
    progress: Callable[..., None] | None = None,
    client: OgdClient | None = None,
) -> dict[str, int]:
    """Look up the centre of every district that has a mandi and is not known yet.

    Run on a PC that can reach data.gov.in (see export_snapshot.py), so the online server, which
    cannot, gets the coordinates with the price snapshot. Already known districts are not fetched again.
    """
    global _offline_until
    _offline_until = 0.0
    pairs = sorted(
        {
            (m.state or (regions.state_name(m.state_code) if m.state_code else ""), m.district or "")
            for m in db.query(Mandi).filter(Mandi.lat.is_(None)).all()
        }
    )
    pairs = [(s, d) for s, d in pairs if s and d]
    known = {r.key: r for r in db.query(DistrictCentre).all()}
    todo = [(s, d) for s, d in pairs if _key(s, d) not in known]
    out = {
        "districts": len(pairs),
        "already_known": len(pairs) - len(todo),
        "found": 0,
        "not_found": 0,
        "failed": 0,
    }
    for i, (state, district) in enumerate(todo, 1):
        if time.monotonic() < _offline_until:
            out["failed"] = len(todo) - i + 1
            break
        c = district_centre(db, settings, state, district, client=client)
        if c:
            out["found"] += 1
        elif db.get(DistrictCentre, _key(state, district)) is not None:  # looked up, not in the directory
            out["not_found"] += 1
        else:  # the request failed; nothing was stored
            out["failed"] += 1
        if progress:
            progress(i, len(todo), state, district, c)
    if time.monotonic() >= _offline_until:
        out["matched_spelling"] = _match_spellings(db, settings, pairs, client=client, progress=progress)
        out["not_found"] -= out["matched_spelling"]
    return out


# The price data and the Pincode Directory often spell a district differently
# (Kannyiakumari / Kanniyakumari, Thiruvannamalai / Tiruvannamalai). Renamed districts such as
# Belgaum / Belagavi are not matched: only spellings, never different names.
_SPELLING = (
    ("th", "t"),
    ("dh", "d"),
    ("bh", "b"),
    ("kh", "k"),
    ("gh", "g"),
    ("ph", "p"),
    ("sh", "s"),
    ("ee", "i"),
)
_SPELLING += (("oo", "u"), ("w", "v"), ("y", "i"))
_FUZZY = 0.92
_NOT_FOUND_ANY_SPELLING = -1  # DistrictCentre.offices: also not found by the spelling match


def _plain(name: str) -> str:
    n = "".join(ch for ch in name.lower() if ch.isalpha())
    for a, b in _SPELLING:
        n = n.replace(a, b)
    out = []
    for ch in n:  # doubled letters: "kanniyakumari" -> "kaniakumari"
        if not out or out[-1] != ch:
            out.append(ch)
    return "".join(out)


def _same_district(name: str, candidates: dict[str, str]) -> str | None:
    """The directory's spelling of `name`, only when the match is clear (one close candidate)."""
    p = _plain(name)
    if p in candidates:
        return candidates[p]
    # Strict: similar real districts exist (Tirupathur / Tiruppur score 0.875), so only near-identical spellings.
    close = get_close_matches(p, list(candidates), n=2, cutoff=_FUZZY)
    if len(close) == 1 or (len(close) == 2 and SequenceMatcher(None, p, close[1]).ratio() < _FUZZY):
        return candidates[close[0]] if close else None
    return None


def _state_offices(c: OgdClient, settings: Settings, state: str) -> dict[str, list[dict[str, Any]]]:
    """All post offices of one state from the directory, grouped by the directory's district name."""
    for st in dict.fromkeys((state.upper(), state.title(), state)):
        by_district: dict[str, list[dict[str, Any]]] = {}
        offset = 0
        while True:
            page = c.fetch_page(
                settings.ogd_pincode_resource_id, offset=offset, limit=1000, filters={"statename": st}
            )
            for r in page.records:
                f = flat(r)
                by_district.setdefault(str(f.get("district") or "").strip(), []).append(f)
            offset += len(page.records)
            if len(page.records) < 1000 or (page.total is not None and offset >= page.total):
                break
        if by_district:
            return by_district
    return {}


def _match_spellings(
    db: Session,
    settings: Settings,
    pairs: list[tuple[str, str]],
    *,
    client: OgdClient | None,
    progress: Callable[..., None] | None,
) -> int:
    """Second pass for districts the directory did not know by name: compare with its own spellings."""
    global _offline_until
    rows = [db.get(DistrictCentre, _key(st, d)) for st, d in pairs]
    open_rows = [r for r in rows if r is not None and r.lat is None and r.offices != _NOT_FOUND_ANY_SPELLING]
    if not open_rows:
        return 0
    states = sorted({r.state for r in open_rows})
    own = client is None
    c = client or OgdClient(settings)
    matched = 0
    try:
        for i, state in enumerate(states, 1):
            offices = _state_offices(c, settings, state)
            names = {_plain(n): n for n in offices if n}
            for r in (x for x in open_rows if x.state == state):
                hit = _same_district(r.district, names)
                found = centre_of(offices[hit]) if hit else None
                if found:
                    r.lat, r.lon, r.offices = found
                    matched += 1
                else:
                    r.offices = _NOT_FOUND_ANY_SPELLING
                r.fetched_at = datetime.now(UTC)
            db.commit()
            if progress:
                progress(i, len(states), state, "(spelling check)", None)
    except SourceError as exc:
        logger.warning("district spelling check stopped: %s", exc)
        _offline_until = time.monotonic() + _BACKOFF_SECONDS
        db.commit()
    finally:
        if own:
            c.close()
    return matched


def mandi_point(db: Session, settings: Settings, m: Mandi, client: OgdClient | None = None):
    if m.lat is not None and m.lon is not None:
        return (m.lat, m.lon), "mandi"
    state = m.state or (regions.state_name(m.state_code) if m.state_code else "")
    if state and m.district:
        c = district_centre(db, settings, state, m.district, client=client)
        if c:
            return c, "district_centre"
    return None, None


def distances(
    db: Session,
    settings: Settings,
    *,
    market_keys: list[str],
    origin_lat: float | None = None,
    origin_lon: float | None = None,
    origin_market_key: str | None = None,
    origin_state_code: str | None = None,
    origin_district: str | None = None,
    client: OgdClient | None = None,
) -> dict[str, Any]:
    origin: tuple[float, float] | None = None
    origin_basis: str | None = None
    origin_district_key: str | None = None
    if origin_lat is not None and origin_lon is not None:
        origin, origin_basis = (origin_lat, origin_lon), "device"
    elif origin_market_key:
        m = rec_repo.mandi(db, origin_market_key)
        if m is not None:
            origin, origin_basis = mandi_point(db, settings, m, client)
            origin_district_key = _key(m.state or "", m.district or "")
    if origin is None and origin_district and origin_state_code:
        name = regions.state_name(origin_state_code)
        if name:
            c = district_centre(db, settings, name, origin_district, client=client)
            if c:
                origin, origin_basis = c, "district_centre"
                origin_district_key = _key(name, origin_district)
    rows = []
    for key in market_keys:
        m = rec_repo.mandi(db, key)
        if origin is None or m is None:
            reason = "no_origin" if origin is None else "unknown_mandi"
            rows.append({"market_key": key, "available": False, "reason": reason})
            continue
        p, basis = mandi_point(db, settings, m, client)
        if p is None:
            rows.append({"market_key": key, "available": False, "reason": "no_coordinates"})
            continue
        straight = haversine_km(origin, p)
        same = origin_district_key == _key(m.state or "", m.district or "")
        if same and "district_centre" in (basis, origin_basis):
            # Both ends inside one district: a district centre cannot tell these apart.
            rows.append({"market_key": key, "available": False, "reason": "same_district"})
            continue
        rows.append(
            {
                "market_key": key,
                "available": True,
                "straight_km": round(straight, 1),
                "road_km_estimate": round(straight * ROAD_FACTOR),
                "basis": basis,
            }
        )
    return {
        "origin_found": origin is not None,
        "origin_basis": origin_basis,
        "road_factor": ROAD_FACTOR,
        "pincode_directory_configured": settings.ogd_configured,
        "markets": rows,
    }
