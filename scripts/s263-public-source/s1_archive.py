"""(f), repository deleted: for each gh-aw run whose outputs were read, is each output's creation event in GH Archive?
Looks in the hour files from the run's start to two hours after, for an IssuesEvent / IssueCommentEvent /
PullRequestEvent carrying the output's id. Writes per-row found counts into the work file; no line is kept."""
import concurrent.futures as cf, datetime as dt, gzip, json, os, urllib.request

WORK = os.environ["MEASURE_WORK"]
TYPES = ('"IssuesEvent"', '"IssueCommentEvent"', '"PullRequestEvent"')


def hour_name(t):
    return f"{t.year}-{t.month:02d}-{t.day:02d}-{t.hour}"


def hour_ids(h):
    """Every issue / comment / PR id that this hour's matching events carry."""
    ids = set()
    try:
        with urllib.request.urlopen(urllib.request.Request(f"https://data.gharchive.org/{h}.json.gz", headers={"User-Agent": "nablaz-s263-measure"}), timeout=120) as r:
            data = gzip.decompress(r.read())
    except Exception:
        return h, None
    for line in data.split(b"\n"):
        s = line.decode("utf-8", "replace")
        if not any(t in s[:200] or t in s for t in TYPES):
            continue
        try:
            e = json.loads(s)
        except Exception:
            continue
        p = e.get("payload") or {}
        for k in ("issue", "comment", "pull_request"):
            if isinstance(p.get(k), dict) and p[k].get("id"):
                ids.add(int(p[k]["id"]))
    return h, ids


def main():
    w = json.load(open(os.path.join(WORK, "s1-full.json")))
    need = {}
    for i, r in enumerate(w["rows"]):
        if r["d"]["status"] != "read":
            continue
        t = dt.datetime.fromisoformat(r["runCreatedAt"].replace("Z", "+00:00"))
        hs = [hour_name(t + dt.timedelta(hours=k)) for k in range(3)]
        ids = [o.get("commentId") or o.get("id") for o in r["d"]["value"] if "body updated" not in o["kind"]]
        need[i] = (hs, [x for x in ids if x])
    hours = sorted({h for hs, _ in need.values() for h in hs})
    got = {}
    with cf.ThreadPoolExecutor(8) as ex:
        for h, ids in ex.map(hour_ids, hours):
            got[h] = ids
    missing_hours = [h for h, v in got.items() if v is None]
    for i, (hs, ids) in need.items():
        seen = set().union(*[got[h] or set() for h in hs])
        found = sum(1 for x in ids if int(x) in seen)
        w["rows"][i]["archive"] = {"outputs": len(ids), "inGhArchive": found, "hours": hs}
        w["rows"][i]["f"]["ifRepoDeleted"]["d"] = bool(ids) and found == len(ids)
        if w["rows"][i]["f"]["ifRepoDeleted"]["e"]:
            w["rows"][i]["f"]["ifRepoDeleted"]["e"] = bool(ids) and found == len(ids)
    w["archiveCheck"] = {"hoursRead": len(hours) - len(missing_hours), "hoursMissing": missing_hours, "rowsChecked": len(need)}
    json.dump(w, open(os.path.join(WORK, "s1-full.json"), "w"))
    rows = [w["rows"][i] for i in need]
    print(json.dumps({"rowsChecked": len(need), "allInArchive": sum(1 for r in rows if r["archive"]["outputs"] and r["archive"]["inGhArchive"] == r["archive"]["outputs"]),
                      "someInArchive": sum(1 for r in rows if 0 < r["archive"]["inGhArchive"] < r["archive"]["outputs"]),
                      "noneInArchive": sum(1 for r in rows if r["archive"]["inGhArchive"] == 0), "hours": len(hours), "missing": len(missing_hours)}))


if __name__ == "__main__":
    main()
