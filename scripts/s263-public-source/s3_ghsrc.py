"""Source 3: 200 agent-opened pull requests from PR #80's set (GH Archive floor, 2026-11-19-23 .. 2026-12-19-22,
1,098 PRs before #80's 100-star filter), drawn by fixed seed per agent: every Copilot PR (5), then an equal share of the
rest across Claude, Cursor and Devin (the agents #80 found; Codex and Jules had none). PR text is read in memory only
to test for a stated requester; nothing of it is kept."""
import base64, concurrent.futures as cf, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh
from common import FIELDS, OUR_OWNERS, actor_class, nd, partly, pr_outcome, read, rng

WORK = os.environ["S263_WORK"]
AGENTS = json.load(open(os.environ["GHSRC_AGENTS"]))["agents"]
BY_KEY = {a["key"]: a for a in AGENTS}
LOGINS = {a["login"] for a in AGENTS}
WORKERS = int(os.environ.get("S263_WORKERS", "4"))
LIMIT = int(os.environ.get("S263_LIMIT", "0"))
# A requester the agent states: "Requested by: @login" (Devin) or "Requested by **Name**" (Claude via a chat thread).
STATED = re.compile(r"(requested by|on behalf of|triggered by|asked by)\s*:?\s*(@[A-Za-z0-9-]+|\*\*[^*\n]{1,60}\*\*)", re.I)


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


def workflow_perms(repo, path, sha):
    """The permissions block of one workflow file at one commit, and whether it lists the agent's allowed tools."""
    s, body = gh.get(f"/repos/{repo}/contents/{path}", {"ref": sha}, accept="application/vnd.github.raw", raw=True)
    if s != 200:
        return None
    perms = {}
    m = re.search(r"^\s*permissions:\s*\n((?:\s+[a-z-]+:\s*[\w-]+\s*\n)+)", body, re.M)
    if m:
        for line in m.group(1).strip().splitlines():
            k, v = line.strip().split(":", 1)
            perms[k.strip()] = v.strip()
    return {"path": path, "runsClaudeAction": "anthropics/claude-code-action" in body, "permissions": perms or None,
            "allowedToolsListed": bool(re.search(r"allowed[_-]?tools|--allowedTools", body, re.I)),
            "url": f"https://github.com/{repo}/blob/{sha}/{path}"}


def claude_permission(repo, number, body, base_sha):
    """(c) for claude[bot]: read only when the PR links the exact Actions run (so the workflow file at that commit is the
    grant); partly when the repository merely has claude-code-action workflows; else not determinable."""
    url = f"https://github.com/{repo}/pull/{number}"
    for rid in re.findall(r"github\.com/" + re.escape(repo) + r"/actions/runs/(\d+)", body, re.I)[:3]:
        s, run = gh.get(f"/repos/{repo}/actions/runs/{rid}")
        if s == 200:
            w = workflow_perms(repo, run["path"], run["head_sha"])
            if w and w["runsClaudeAction"]:
                return read({"workflow": w["path"], "permissions": w["permissions"], "allowedToolsListed": w["allowedToolsListed"], "runId": int(rid)}, w["url"],
                            "the PR links its Actions run; the run's workflow file at its commit publishes the permissions")
    s, ls = gh.get(f"/repos/{repo}/contents/.github/workflows", {"ref": base_sha})
    cands = []
    if s == 200 and isinstance(ls, list):
        for f in ls[:20]:
            if f["name"].endswith((".yml", ".yaml")):
                w = workflow_perms(repo, f["path"], base_sha)
                if w and w["runsClaudeAction"]:
                    cands.append(w["path"])
    if cands:
        return partly({"candidateWorkflows": cands}, url, "the repository publishes claude-code-action workflows, but nothing public ties this PR to a run of one (it may also come from Claude outside Actions)")
    return nd("no claude-code-action workflow in the repository and no run linked: the grant is not public", url)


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
    c = nd("the repository's grant to this app is not public; the app's requested permissions are not the grant")
    if summ is not None:
        _, pr = gh.get(f"/repos/{repo}/pulls/{p['number']}")
        body = pr.get("body") or ""
        people = [u for u in (pr.get("assignees") or []) + (pr.get("requested_reviewers") or []) if (u.get("type") or "") == "User"]
        if p["agent"] == "copilot" and people:
            a = read({"class": "a person's account (counted, not named)"}, f"https://github.com/{repo}/pull/{p['number']}", "the PR's assignee/requested reviewer (the Copilot agent's convention)")
        elif STATED.search(body):
            a = read({"class": "a person's account (counted, not named)"}, f"https://github.com/{repo}/pull/{p['number']}", "stated by the agent in the PR text")
        if p["agent"] == "claude":
            c = claude_permission(repo, p["number"], body, pr["base"]["sha"])
        body = None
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
