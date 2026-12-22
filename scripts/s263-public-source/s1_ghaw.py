"""Source 1: 400 GitHub Agentic Workflows runs in public repositories. From the code-search frame (s1_frame.py), the
workflows are shuffled by fixed seed; each in turn gives at most one completed run created 2026-11-21T00:00Z ..
2026-12-20T23:59Z, drawn by seed from its first 100 such runs; at most 3 workflows per repository; stop at 400.
For each run: the lock file at the run's commit (engine, each job's permissions block, the safe-outputs config), the
run's trigger and actor class, the issues / PRs / comments that cite the run's URL (search), and each PR's outcome."""
import concurrent.futures as cf, datetime as dt, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh
from common import FIELDS, OUR_OWNERS, actor_class, nd, partly, pr_outcome, read, rng

WORK = os.environ["MEASURE_WORK"]
N, PER_REPO = 400, 3
WINDOW = "2026-11-21..2026-12-20"
WORKERS = int(os.environ.get("MEASURE_WORKERS", "4"))
LIMIT = int(os.environ.get("MEASURE_LIMIT", "0"))
SAFE_KINDS = ["create_pull_request", "push_to_pull_request_branch", "create_issue", "add_comment", "update_issue", "close_issue",
              "add_labels", "remove_labels", "create_discussion", "close_discussion", "update_pull_request", "close_pull_request",
              "create_pull_request_review_comment", "submit_pull_request_review", "add_reviewer", "assign_milestone",
              "assign_to_agent", "assign_to_user", "create_agent_session", "create_agent_task", "upload_asset", "update_release",
              "create_code_scanning_alert", "link_sub_issue", "hide_comment", "dispatch_workflow", "update_project",
              "create_project", "missing_tool", "missing_data", "noop", "mark_pull_request_as_ready_for_review"]


def ts(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def parse_lock(text):
    out = {"engine": None, "compiler": None, "strict": None, "jobs": {}, "safeOutputs": None, "safeOutputsHow": None}
    m = re.search(r"^# gh-aw-metadata: (\{.*\})\s*$", text, re.M)
    if m:
        try:
            md = json.loads(m.group(1))
            out["engine"] = md.get("agent_id") or (list((md.get("engine_versions") or {}).keys()) or [None])[0]
            out["compiler"] = md.get("compiler_version")
            out["strict"] = md.get("strict")
        except Exception:
            pass
    if not out["engine"]:
        m = re.search(r'(?:GH_AW_ENGINE_ID|ENGINE_ID):\s*"?([a-z-]+)"?', text)
        out["engine"] = m.group(1) if m else None
    j = text.find("\njobs:\n")
    if j >= 0:
        body = text[j + 7:]
        parts = re.split(r"^  ([A-Za-z0-9_-]+):\s*$", body, flags=re.M)
        for name, jt in zip(parts[1::2], parts[2::2]):
            pm = re.search(r"^    permissions:[ \t]*(\S[^\n]*)?\n((?:      [a-z-]+:[^\n]*\n)*)", jt, re.M)
            if pm:
                if pm.group(1):
                    out["jobs"][name] = pm.group(1).strip()
                else:
                    out["jobs"][name] = {l.split(":", 1)[0].strip(): l.split(":", 1)[1].split("#")[0].strip() for l in pm.group(2).splitlines() if ":" in l}
    m = re.search(r'GH_AW_SAFE_OUTPUTS_CONFIG:\s*"((?:[^"\\]|\\.)*)"', text)
    if m:
        try:
            cfg = json.loads(json.loads('"' + m.group(1) + '"'))
            so = {}
            for k, v in cfg.items():
                if isinstance(v, dict):
                    keep = {kk: vv for kk, vv in v.items() if kk in ("max", "target", "draft", "allowed")}
                    if isinstance(keep.get("allowed"), list):
                        keep["allowed"] = len(keep["allowed"])
                    if isinstance(keep.get("target"), str) and "${{" in keep["target"]:
                        keep["target"] = "an expression"
                    so[k] = keep
                else:
                    so[k] = v
            out["safeOutputs"] = so
            out["safeOutputsHow"] = "GH_AW_SAFE_OUTPUTS_CONFIG"
        except Exception:
            pass
    if out["safeOutputs"] is None:
        kinds = [k for k in SAFE_KINDS if ("safe_outputs_" + k + ".md") in text or ('\\"' + k + '\\":') in text or ('"' + k + '":') in text]
        if kinds:
            out["safeOutputs"] = {k: None for k in kinds}
            out["safeOutputsHow"] = "kinds named in the lock file (no config block)"
    return out


def write_perms(jobs):
    w = {}
    for name, p in jobs.items():
        if isinstance(p, dict):
            for k, v in p.items():
                if v == "write":
                    w.setdefault(k, []).append(name)
        elif isinstance(p, str) and "write" in p:
            w.setdefault(p, []).append(name)
    return w


def pick_runs(frame):
    rows = [r for r in frame["rows"] if r["repo"].split("/")[0].lower() not in OUR_OWNERS and not r.get("fork")]
    rows.sort(key=lambda r: (r["repoId"], r["path"]))
    rng("ghaw:workflows").shuffle(rows)
    picked, per_repo, tried = [], {}, {"workflows": 0, "noRunInWindow": 0, "repoCap": 0, "unreadable": 0}
    for wf in rows:
        if len(picked) >= N:
            break
        if per_repo.get(wf["repoId"], 0) >= PER_REPO:
            tried["repoCap"] += 1
            continue
        tried["workflows"] += 1
        s, b = gh.get(f"/repos/{wf['repo']}/actions/workflows/{wf['path'].split('/')[-1]}/runs", {"created": WINDOW, "status": "completed", "per_page": 100})
        if s != 200:
            tried["unreadable"] += 1
            continue
        runs = b.get("workflow_runs", [])
        if not runs:
            tried["noRunInWindow"] += 1
            continue
        runs.sort(key=lambda r: r["id"])
        run = rng(f"ghaw:run:{wf['repoId']}:{wf['path']}").choice(runs)
        per_repo[wf["repoId"]] = per_repo.get(wf["repoId"], 0) + 1
        picked.append({"wf": wf, "run": run})
    return picked, tried


def outputs(repo, run):
    """Issues, PRs and comments that cite this run's URL, found by search (search indexes comments too)."""
    rid = str(run["id"])
    s, b = gh.get("/search/issues", {"q": f"repo:{repo} {rid} (is:issue OR is:pr)", "advanced_search": "true", "per_page": 50})
    if s != 200:
        return None, f"search HTTP {s}"
    found = []
    start = ts(run.get("run_started_at") or run["created_at"])
    end = ts(run["updated_at"]) + dt.timedelta(minutes=30)
    needle = "/actions/runs/" + rid
    for it in b.get("items", []):
        ref = needle in (it.get("body") or "")
        is_pr = it.get("pull_request") is not None
        if ref and start <= ts(it["created_at"]) <= end:
            found.append({"kind": "pull request opened" if is_pr else "issue opened", "number": it["number"], "id": it["id"],
                          "by": actor_class(it.get("user")), "url": it["html_url"]})
            continue
        cs, cl = gh.get(f"/repos/{repo}/issues/{it['number']}/comments", {"since": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "per_page": 100})
        hit = False
        if cs == 200 and isinstance(cl, list):
            for c in cl:
                if needle in (c.get("body") or ""):
                    found.append({"kind": "comment on a pull request" if is_pr else "comment on an issue", "number": it["number"], "commentId": c["id"],
                                  "by": actor_class(c.get("user")), "url": c["html_url"]})
                    hit = True
        if not hit and ref:
            found.append({"kind": ("pull request" if is_pr else "issue") + " body updated", "number": it["number"], "id": it["id"], "by": None, "url": it["html_url"]})
    return found, None


def measure(item):
    wf, run = item["wf"], item["run"]
    repo = wf["repo"]
    org = wf["ownerType"] == "Organization"
    run_url = run["html_url"]
    lock_url = f"https://github.com/{repo}/blob/{run['head_sha']}/{wf['path']}"
    row = {"source": "gh-aw", "ownerClass": "org" if org else "person", "repo": repo if org else None, "workflow": wf["path"] if org else None,
           "runId": run["id"] if org else None, "event": run["event"], "runConclusion": run["conclusion"], "runCreatedAt": run["created_at"],
           "runUrl": run_url if org else None, "lockUrl": lock_url if org else None}
    trig = run.get("triggering_actor") or run.get("actor")
    tc = actor_class(trig)
    if tc:
        if run["event"] == "schedule":
            how = "scheduled run: GitHub records the account that last set the schedule; the repository's owner asked through the committed workflow"
        else:
            how = f"the account that triggered the run ({run['event']})"
        a = read({"class": tc["class"], "login": tc.get("login"), "event": run["event"], "repoOwner": "an organization" if org else "a person's account (counted, not named)"}, run_url, how)
    else:
        a = nd("run carries no actor", run_url)
    s, text = gh.get(f"/repos/{repo}/contents/{wf['path']}", {"ref": run["head_sha"]}, accept="application/vnd.github.raw", raw=True)
    lk = parse_lock(text) if s == 200 else None
    outs, oerr = outputs(repo, run)
    bots = sorted({o["by"]["login"] for o in (outs or []) if o.get("by") and o["by"].get("login")})
    if lk and lk["engine"] and bots:
        b = read({"product": "GitHub Agentic Workflows", "engine": lk["engine"], "compiler": lk["compiler"], "actedAs": bots}, lock_url,
                 "engine from the lock file's gh-aw metadata; the account it acted under from the authors of the run's outputs")
    elif lk and lk["engine"]:
        b = partly({"product": "GitHub Agentic Workflows", "engine": lk["engine"], "compiler": lk["compiler"], "actedAs": None}, lock_url,
                   "engine read from the lock file; no public output shows the account it acted under")
    else:
        b = nd(f"lock file at the run's commit not readable (HTTP {s}) or names no engine", lock_url)
    if lk and (lk["jobs"] or lk["safeOutputs"]):
        perm = {"writeTokens": write_perms(lk["jobs"]), "agentJob": lk["jobs"].get("agent"), "safeOutputs": lk["safeOutputs"], "strict": lk["strict"],
                "safeOutputsHow": lk["safeOutputsHow"]}
        c = read(perm, lock_url, "published in the workflow's own lock file (permissions blocks and safe-outputs config) at the run's commit")
        if lk["safeOutputs"] is None:
            c["how"] += "; safe-outputs config not found"
    else:
        c = nd("lock file not readable at the run's commit or carries no permissions block", lock_url)
    prs = []
    if outs is None:
        d = nd(f"outputs not searchable ({oerr})", run_url)
        e = nd("no output read", run_url)
    elif not outs:
        d = nd("no public issue, PR or comment cites this run (a no-op, a label or reaction, or an output without the run link)", run_url)
        e = nd("no output to follow", run_url)
    else:
        d = read([{k: o.get(k) for k in ("kind", "number", "id", "commentId")} for o in outs], outs[0]["url"], "an issue, PR or comment that cites the run's URL")
        prs = [o for o in outs if o["kind"] == "pull request opened"]
        if prs:
            summ, _, e = pr_outcome(repo, prs[0]["number"], tuple(bots))
            row["pr"] = summ
        else:
            e = read({"outcome": "posted (" + ", ".join(sorted({o["kind"] for o in outs})) + ")", "acceptedBy": "no acceptance step: the output is live once posted"}, outs[0]["url"],
                     "the output is public; no one accepts a comment or an issue")
    row.update({"a": a, "b": b, "c": c, "d": d, "e": e, "outputs": len(outs or [])})
    row["f"] = {
        "noLogin": {"a": True, "b": lk is not None, "c": lk is not None, "d": d["status"] == "read", "e": e["status"] == "read"},
        "ifRepoDeleted": {"a": False, "b": False, "c": False, "d": d["status"] == "read", "e": bool(prs)},
        "ifRepoDeletedWhy": "workflow runs and lock files are not in GH Archive; an output's issue/PR/comment event is, when GH Archive carried it",
    }
    return row


def main():
    frame = json.load(open(os.path.join(WORK, "s1-frame.json")))
    tried = None
    try:
        picked, tried = pick_runs(frame)
        todo = picked[:LIMIT] if LIMIT else picked
        with cf.ThreadPoolExecutor(WORKERS) as ex:
            rows = list(ex.map(measure, todo))
        stopped = None
    except gh.SecondaryLimit as e:
        rows, stopped = [], str(e)
    fr = frame["rows"]
    json.dump({"frame": {"query": frame["query"], "workflows": len(fr), "org": sum(r["ownerType"] == "Organization" for r in fr), "repos": len({r["repoId"] for r in fr}), "stopped": frame.get("stopped")},
               "draw": tried, "rows": rows, "stopped": stopped, "cost": gh.cost()}, open(os.path.join(WORK, "s1-full.json"), "w"))
    print(json.dumps({"rows": len(rows), "draw": tried, "stopped": stopped, "cost": gh.cost()}))


if __name__ == "__main__":
    main()
