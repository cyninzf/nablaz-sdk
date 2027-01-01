"""Cached, rate-aware GitHub REST reader for the public-source measure.

- Token: GITHUB_TOKEN from the environment; never printed or written.
- At most 4 requests in flight (one shared semaphore); search and code search paced under their per-minute limits.
- A secondary rate limit stops the run (SecondaryLimit is raised and the stop is recorded), it is never retried hard.
- Responses are cached under $MEASURE_CACHE (outside the repo, deleted after the run) keyed by URL.
"""
import hashlib, json, os, threading, time, urllib.error, urllib.parse, urllib.request

API = "https://api.github.com"
CACHE = os.environ.get("MEASURE_CACHE", "/tmp/s263-cache")
os.makedirs(CACHE, exist_ok=True)
_sem = threading.Semaphore(int(os.environ.get("MEASURE_WORKERS", "4")))
_lock = threading.Lock()
_last = {"search": 0.0, "code": 0.0}
_gap = {"search": 2.2, "code": 6.5}
COST = {"calls": 0, "cached": 0, "notModified": 0, "byKind": {}, "status": {}, "primaryWaits": 0, "secondaryLimit": None}


class SecondaryLimit(Exception):
    pass


def _kind(path):
    if path.startswith("/search/code"):
        return "code"
    if path.startswith("/search/"):
        return "search"
    return "core"


def _pace(kind):
    if kind == "core":
        return
    with _lock:
        wait = _last[kind] + _gap[kind] - time.time()
        if wait > 0:
            time.sleep(wait)
        _last[kind] = time.time()


def get(path, params=None, accept="application/vnd.github+json", raw=False, auth=True, use_cache=True):
    """GET path (or full URL). Returns (status, body) with body parsed as JSON unless raw. 404/410/451 return their status."""
    url = path if path.startswith("http") else API + path
    if params:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    key = hashlib.sha256((url + "|" + accept + "|" + str(auth)).encode()).hexdigest()
    cf = os.path.join(CACHE, key + ".json")
    if use_cache and os.path.exists(cf):
        with open(cf) as f:
            c = json.load(f)
        with _lock:
            COST["cached"] += 1
        return c["status"], c["body"]
    kind = _kind(urllib.parse.urlparse(url).path)
    for attempt in range(3):
        _pace(kind)
        req = urllib.request.Request(url, headers={"Accept": accept, "User-Agent": "nablaz-s263-measure", "X-GitHub-Api-Version": "2022-11-28"})
        if auth:
            req.add_header("Authorization", "Bearer " + os.environ["GITHUB_TOKEN"])
        with _sem:
            if COST["secondaryLimit"]:
                raise SecondaryLimit(COST["secondaryLimit"])
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    status, data, hdr = r.status, r.read(), r.headers
            except urllib.error.HTTPError as e:
                status, data, hdr = e.code, e.read(), e.headers
            except Exception as e:  # network
                status, data, hdr = 0, str(e).encode(), {}
        with _lock:
            COST["calls"] += 1
            COST["byKind"][kind] = COST["byKind"].get(kind, 0) + 1
            COST["status"][str(status)] = COST["status"].get(str(status), 0) + 1
        text = data.decode("utf-8", "replace")
        if status in (403, 429):
            low = text.lower()
            if "secondary rate limit" in low or (hdr and hdr.get("retry-after")):
                COST["secondaryLimit"] = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "url": url.split("?")[0], "status": status}
                raise SecondaryLimit(COST["secondaryLimit"])
            if hdr and hdr.get("x-ratelimit-remaining") == "0":
                reset = int(hdr.get("x-ratelimit-reset", time.time() + 60))
                with _lock:
                    COST["primaryWaits"] += 1
                time.sleep(max(1, reset - time.time() + 2))
                continue
        if status == 0 and attempt < 2:
            time.sleep(3)
            continue
        break
    body = text if raw else (json.loads(text) if text.strip().startswith(("{", "[")) else text)
    if status in (200, 404, 410, 451, 403, 422):
        with open(cf, "w") as f:
            json.dump({"status": status, "body": body}, f)
    return status, body


def cost():
    return json.loads(json.dumps(COST))
