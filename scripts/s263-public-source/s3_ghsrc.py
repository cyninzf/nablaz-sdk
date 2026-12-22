"""Source 3: 200 agent-opened pull requests from PR #80's set (GH Archive floor, 2026-11-19-23 .. 2026-12-19-22,
1,098 PRs before #80's 100-star filter), drawn by fixed seed per agent: every Copilot PR (5), then an equal share of the
rest across Claude, Cursor and Devin (the agents #80 found; Codex and Jules had none). PR text is read in memory only
to test for a stated requester; nothing of it is kept."""
import base64, concurrent.futures as cf, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh
from common import FIELDS, OUR_OWNERS, actor_class, nd, pr_outcome, read, rng

WORK = os.environ["S263_WORK"]
AGENTS = json.load(open(os.environ["GHSRC_AGENTS"]))["agents"]
BY_KEY = {a["key"]: a for a in AGENTS}
LOGINS = {a["login"] for a in AGENTS}
WORKERS = int(os.environ.get("S263_WORKERS", "4"))
LIMIT = int(os.environ.get("S263_LIMIT", "0"))
STATED = re.compile(r"(requested by|on behalf of|triggered by|asked by|requested in|requester)\s*[:@]?", re.I)


def draw(prs):
    per = {}
    for p in prs:
        per.setdefault(p["agent"], []).append(p)
    for k in per:
        per[k].sort(key=lambda p: p["key"])
    out = list(per.get("copilot", []))
    rest = [k for k in ("claude", "cursor", "devin") if per.get(k)]
    share = (200 - len(out)) // len(rest)
    extra = (200 - len(out)) - share * len(rest)
    for i, k in enumerate(rest):
        n = share + (1 if i < extra else 0)
        out += rng("ghsrc:" + k).sample(per[k], min(n, len(per[k])))
    return out


def claude_workflow(repo, sha):
    """A published permission for claude[bot]: a workflow in the repo that runs anthropics/claude-code-action."""
    s, ls = gh.get(f"/repos/{repo}/contents/.github/workflows", {"ref": sha})
    if s != 200 or not isinstance(ls, list):
        return None
    for f in ls[:20]:
        if not f["name"].endswith((".yml", ".yaml")):
            continue
        s2, body = gh.get(f"/repos/{repo}/contents/{f['path']}", {"ref": sha}, accept="application/vnd.github.raw", raw=True)
        if s2 == 200 and "anthropics/claude-code-action" in body:
            perms = {}
            m = re.search(r"^\s*permissions:\s*\n((?:\s+[a-z-]+:\s*\w+\s*\n)+)", body, re.M)
            if m:
                for line in m.group(1).strip().splitlines():
                    k, v = line.strip().split(":", 1)
                    perms[k.strip()] = v.strip()
            tools = bool(re.search(r"allowed[_-]?tools|--allowedTools", body, re.I))
            return {"path": f["path"], "permissions": perms or None, "allowedToolsListed": tools,
                    "url": f"https://github.com/{repo}/blob/{sha}/{f['path']}"}
    return None


def measure(p):
    ag = BY_KEY[p["agent"]]
    gha = f"https://data.gharchive.org/{p['openedHour']}.json.gz"
    s, rb = gh.get(f"/repositories/{p['repoId']}")
    repo = rb.get("full_name") if s == 200 else None
    ot = rb.get("owner", {}).get("type") if s == 200 else None
    row = {"source": "ghsrc", "agent": ag["agent"], "repoLive": s == 200,
           "ownerClass": "org" if ot == "Organization" else ("person" if ot == "User" else "unknown (repository not found today)"),
           "repo": repo if ot == "Organization" else None, "repoId": p["repoId"], "number": p["number"],
           "openedEventId": p["openedEventId"], "openedHour": p["openedHour"]}
    if repo and repo.split("/")[0].lower() in OUR_OWNERS:
        row["ownerClass"] = "ours (excluded)"
    b = read({"product": ag["agent"], "actedAs": ag["login"], "app": ag["app"]}, gha, "matched on a public source (GH Archive actor = the agent's app account)")
    summ = None
    if repo:
        summ, d, e = pr_outcome(repo, p["number"], LOGINS)
    if summ is None:
        d = read({"kind": "pull request opened", "number": p["number"]}, gha, "GH Archive event only; the PR is not readable on GitHub today")
        end = p.get("end")
        if end and end["action"] in ("merged", "closed"):
            e = read({"outcome": end["action"], "acceptedBy": {"agent": "the agent itself", "bot": "a bot", "person": "a person's account (counted, not named)"}[end["by"]] if end["action"] == "merged" else "not accepted"}, f"https://data.gharchive.org/{end['hour']}.json.gz", "GH Archive event only")
        else:
            e = nd("PR not readable today and no merge/close event in the archive window")
    # (a) who asked
    a = nd("no public record names the requester: the PR is opened by the agent's account and neither GitHub nor the PR states who asked")
    if summ is not None:
        _, pr = gh.get(f"/repos/{repo}/pulls/{p['number']}")
        body = pr.get("body") or ""
        people = [u for u in (pr.get("assignees") or []) + (pr.get("requested_reviewers") or []) if (u.get("type") or "") == "User"]
        if p["agent"] == "copilot" and people:
            a = read({"class": "a person's account (counted, not named)"}, f"https://github.com/{repo}/pull/{p['number']}", "the PR's assignee/requested reviewer (the Copilot agent's convention)")
        elif STATED.search(body):
            a = read({"class": "a person's account (counted, not named)"}, f"https://github.com/{repo}/pull/{p['number']}", "stated by the agent in the PR text")
        body = None
    # (c) the permission
    c = nd("the repository's grant to this app is not public; the app's requested permissions are not the grant")
    if p["agent"] == "claude" and summ is not None:
        w = claude_workflow(repo, pr["base"]["sha"])
        if w:
            c = read({"workflow": w["path"], "permissions": w["permissions"], "allowedToolsListed": w["allowedToolsListed"]}, w["url"], "published in the repository's workflow file that runs the agent")
    row.update({"a": a, "b": b, "c": c, "d": d, "e": e, "pr": summ})
    live = summ is not None
    row["f"] = {
        "noLogin": {"a": a["status"] == "read", "b": True, "c": c["status"] == "read", "d": True, "e": e["status"] == "read"},
        "ifRepoDeleted": {"a": False, "b": True, "c": False, "d": True, "e": bool(p.get("end"))},
        "ifRepoDeletedWhy": "GH Archive keeps the opened event (agent account, repo id, PR number) and the merge/close event when it carried it; the PR text, assignees and workflow files go with the repository",
    }
    return row


def main():
    frame = json.load(open(os.path.join(WORK, "s3-frame.json")))
    sample = draw(frame["prs"])
    todo = sample[:LIMIT] if LIMIT else sample
    rows = []
    try:
        with cf.ThreadPoolExecutor(WORKERS) as ex:
            rows = list(ex.map(measure, todo))
        stopped = None
    except gh.SecondaryLimit as e:
        stopped = str(e)
    by = {}
    for p in frame["prs"]:
        by[p["agent"]] = by.get(p["agent"], 0) + 1
    json.dump({"frame": {"first": frame["first"], "last": frame["last"], "hours": frame["hours"], "lines": frame["lines"], "prs": len(frame["prs"]), "byAgent": by},
               "sampleKeys": [s["key"] for s in sample], "rows": rows, "stopped": stopped, "cost": gh.cost()}, open(os.path.join(WORK, "s3-full.json"), "w"))
    print(json.dumps({"rows": len(rows), "stopped": stopped, "cost": gh.cost()}))


if __name__ == "__main__":
    main()
