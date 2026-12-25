"""Source 1 frame: every compiled GitHub Agentic Workflow (.lock.yml carrying gh-aw-metadata) that GitHub code search
returns, partitioned by file size so each query stays under the 1,000-result cap. Writes the frame (org-owned rows by
name; person-owned rows reduced to numeric ids in the gitignored work dir, counted in the committed file)."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh

Q = '"gh-aw-metadata" path:.github/workflows extension:yml'
WORK = os.environ["MEASURE_WORK"]
seen, rows, log = set(), [], []


def total(lo, hi):
    s, b = gh.get("/search/code", {"q": f"{Q} size:{lo}..{hi}", "per_page": 1})
    return b.get("total_count", 0) if s == 200 else -1


def take(lo, hi):
    for page in range(1, 11):
        s, b = gh.get("/search/code", {"q": f"{Q} size:{lo}..{hi}", "per_page": 100, "page": page})
        if s != 200:
            log.append({"range": [lo, hi], "page": page, "status": s})
            return
        for it in b.get("items", []):
            r = it["repository"]
            k = (r["id"], it["path"])
            if k in seen or not it["path"].endswith(".lock.yml"):
                continue
            seen.add(k)
            rows.append({"repoId": r["id"], "repo": r["full_name"], "ownerType": r["owner"]["type"], "path": it["path"], "fork": r.get("fork", False)})
        if len(b.get("items", [])) < 100:
            return


def walk(lo, hi):
    n = total(lo, hi)
    log.append({"range": [lo, hi], "total": n})
    if n <= 0:
        return
    if n > 1000 and hi - lo > 200:
        mid = (lo + hi) // 2
        walk(lo, mid)
        walk(mid + 1, hi)
    else:
        take(lo, hi)


try:
    walk(0, 400000)
    stopped = None
except gh.SecondaryLimit as e:
    stopped = str(e)
with open(os.path.join(WORK, "s1-frame.json"), "w") as f:
    json.dump({"query": Q, "rows": rows, "log": log, "stopped": stopped, "cost": gh.cost()}, f)
print(json.dumps({"rows": len(rows), "org": sum(r["ownerType"] == "Organization" for r in rows), "stopped": stopped, "cost": gh.cost()}))
