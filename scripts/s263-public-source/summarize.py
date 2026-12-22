"""Tables, examples and the stranger check for the public-source measure. Reads the three work files, writes the committed
outputs under docs/measurements/s263-public-source/ (person-owned rows reduced to verdict statuses only)."""
import json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh
from common import FIELDS, redact, rng, unauth_status

WORK = os.environ["MEASURE_WORK"]
OUT = os.environ["MEASURE_OUT"]
os.makedirs(OUT, exist_ok=True)
SRC = {"gh-aw": "s1-full.json", "agentlogs": "s2-full.json", "ghsrc": "s3-full.json"}
NAMES = {"gh-aw": "GitHub Agentic Workflows runs", "agentlogs": "AgentLogs tasks", "ghsrc": "Coding agents' PRs (GH Archive floor)"}


def pct(n, d):
    return round(100.0 * n / d, 1) if d else None


def norm(r):
    return re.sub(r"HTTP \d+", "HTTP n", r or "")


def table(rows):
    rows = [r for r in rows if r.get("ownerClass") != "ours (excluded)"]
    n = len(rows)
    t = {"n": n, "owner": {}}
    for r in rows:
        k = r["ownerClass"] if r["ownerClass"] in ("org", "person") else "unknown"
        t["owner"][k] = t["owner"].get(k, 0) + 1
    for k in FIELDS:
        rd = [r for r in rows if r[k]["status"] == "read"]
        t[k] = {"read": len(rd), "pct": pct(len(rd), n), "how": {}}
        for r in rd:
            h = r[k].get("how") or ""
            t[k]["how"][h] = t[k]["how"].get(h, 0) + 1
        reasons = {}
        t[k]["partly"] = sum(1 for r in rows if r[k]["status"] == "partly")
        for r in rows:
            if r[k]["status"] != "read":
                rr = ("partly: " if r[k]["status"] == "partly" else "") + norm(r[k].get("reason"))
                reasons[rr] = reasons.get(rr, 0) + 1
        t[k]["notDeterminable"] = dict(sorted(reasons.items(), key=lambda x: -x[1]))
    full = [r for r in rows if all(r[k]["status"] == "read" for k in FIELDS)]
    t["full"] = {"n": len(full), "pct": pct(len(full), n)}
    nl = [r for r in rows if all((not r[k]["status"] == "read") or r["f"]["noLogin"].get(k) for k in FIELDS)]
    t["f_noLogin_allRead"] = {"n": len(nl), "pct": pct(len(nl), n), "def": "every field that was read can be re-checked by a stranger with no login"}
    t["f_noLogin_field"] = {k: pct(sum(1 for r in rows if r[k]["status"] == "read" and r["f"]["noLogin"].get(k)), n) for k in FIELDS}
    t["f_deleted_field"] = {k: pct(sum(1 for r in rows if r[k]["status"] == "read" and r["f"]["ifRepoDeleted"].get(k)), n) for k in FIELDS}
    fullnl = [r for r in full if all(r["f"]["noLogin"].get(k) for k in FIELDS)]
    t["fullAndStrangerCheckable"] = {"n": len(fullnl), "pct": pct(len(fullnl), n)}
    acc = {}
    for r in rows:
        if r["e"]["status"] == "read":
            v = r["e"]["value"]
            key = f"{v.get('outcome')} / {v.get('acceptedBy')}"
            acc[key] = acc.get(key, 0) + 1
    t["outcomes"] = dict(sorted(acc.items(), key=lambda x: -x[1]))
    req = {}
    for r in rows:
        if r["e"]["status"] == "read" and "requiredChecks" in (r["e"]["value"] or {}):
            rv = r["e"]["value"]["requiredChecks"]
            key = {True: "required by a public ruleset", None: "not determinable (no public ruleset; classic protection is private)", False: "not required"}.get(rv, str(rv))
            req[key] = req.get(key, 0) + 1
    t["requiredChecks"] = req
    return t


def examples(src, rows):
    """5 org-owned rows: the most-read tier first, drawn by seed within each tier, one per repository."""
    org = [r for r in rows if r.get("ownerClass") == "org"]
    score = lambda r: sum(r[k]["status"] == "read" for k in FIELDS)
    out, repos = [], set()
    for s in sorted({score(r) for r in org}, reverse=True):
        tier = sorted([r for r in org if score(r) == s], key=lambda r: json.dumps([r.get("repo"), r.get("runId"), r.get("taskId"), r.get("number")], default=str))
        rng(f"examples:{src}:{s}").shuffle(tier)
        for r in tier:
            if len(out) < 5 and r.get("repo") not in repos:
                out.append(r)
                repos.add(r.get("repo"))
    return out


def stranger(ex):
    urls = sorted({u for r in ex for u in [r.get("runUrl"), r.get("lockUrl"), r.get("datasetUrl"), (r.get("a") or {}).get("url"), (r.get("d") or {}).get("url"), (r.get("e") or {}).get("url"), (r.get("c") or {}).get("url")] if u})
    return {u: unauth_status(u) for u in urls}


def main():
    summary = {"sources": {}, "overall": None}
    allrows = []
    for src, fn in SRC.items():
        w = json.load(open(os.path.join(WORK, fn)))
        rows = w["rows"]
        allrows += rows
        t = table(rows)
        ex = examples(src, rows)
        t["examples"] = ex
        t["strangerCheck"] = stranger(ex)
        # offsets and sample keys are not written: they would point at person-owned rows; the seed redraws them exactly
        meta = {k: w.get(k) for k in ("frame", "draw", "stopped", "cost", "hf") if k in w}
        t["meta"] = meta
        summary["sources"][src] = t
        json.dump([redact(r) for r in rows], open(os.path.join(OUT, f"rows-{src}.json"), "w"), indent=1, default=str)
    summary["overall"] = table(allrows)
    summary["costAll"] = gh.cost()
    json.dump(summary, open(os.path.join(OUT, "summary.json"), "w"), indent=1, default=str)
    print(json.dumps({s: {"n": v["n"], "full": v["full"], **{k: v[k]["pct"] for k in FIELDS}} for s, v in list(summary["sources"].items()) + [("overall", summary["overall"])]}))


if __name__ == "__main__":
    main()
