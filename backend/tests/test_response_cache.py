"""Read-only market answers are kept until the data changes, and large answers are compressed."""

from app.core.cache import ResponseCacheMiddleware

API = "/api/v1"


def _cache(client) -> ResponseCacheMiddleware:
    stack = client.app.middleware_stack
    while stack is not None and not isinstance(stack, ResponseCacheMiddleware):
        stack = getattr(stack, "app", None)
    assert stack is not None
    return stack


CSV = (
    "State,District,Market,Commodity,Variety,Grade,Arrival_Date,Min Price,Max Price,Modal Price\n"
    "Karnataka,Dharwad,Hubli,Tomato,Local,FAQ,10/12/2026,1000,1400,1200\n"
)


def _import(client, text):
    r = client.post(
        f"{API}/sources/import",
        files={"file": ("a.csv", text.encode())},
        data={"data_kind": "observed", "source_note": "Agmarknet report download"},
    )
    assert r.status_code == 201, r.text


def test_same_answer_is_reused_until_records_change(seeded):
    first = seeded.get(f"{API}/crops")
    cache = _cache(seeded)
    assert first.status_code == 200
    n = len(cache.entries)
    assert n >= 1
    again = seeded.get(f"{API}/crops")
    assert again.json() == first.json() and len(cache.entries) == n
    # New records: a new data version, so the old answer is replaced.
    old_version = next(k[1] for k in cache.entries if k[0] == f"{API}/crops?")
    _import(seeded, CSV)
    seeded.get(f"{API}/crops")
    versions = [k[1] for k in cache.entries if k[0] == f"{API}/crops?"]
    assert len(versions) == 1 and versions[0] != old_version


def test_status_pages_and_errors_are_not_kept(client):
    client.get(f"{API}/health")
    cache = _cache(client)
    client.get(f"{API}/sources")
    client.get(f"{API}/market-data/forecast", params={"crop_id": "tomato", "market_key": "nowhere"})
    assert not any(
        k[0].startswith((f"{API}/health", f"{API}/sources", f"{API}/market-data/forecast"))
        for k in cache.entries
    )


def test_large_answers_are_compressed_and_cached_answers_stay_valid(seeded):
    for _ in range(3):  # later answers come from the cache
        r = seeded.get(f"{API}/crops", headers={"Accept-Encoding": "gzip"})
        assert r.status_code == 200
        assert r.headers.get("content-encoding") == "gzip"
        assert isinstance(r.json(), dict)  # decompresses to valid JSON
    plain = seeded.get(f"{API}/crops", headers={"Accept-Encoding": "identity"})
    assert plain.headers.get("content-encoding") is None and isinstance(plain.json(), dict)


def test_answers_say_whether_they_were_reused(seeded):
    first = seeded.get(f"{API}/regions")
    second = seeded.get(f"{API}/regions")
    assert first.headers["x-cache"] == "miss" and second.headers["x-cache"] == "hit"
    assert second.headers["server-timing"].startswith("version;dur=")
    assert second.json() == first.json()
