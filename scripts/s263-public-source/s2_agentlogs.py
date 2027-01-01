"""Source 2: 400 agent tasks from AgentLogs (risenlab/agentlogs, release 1.0-20261008, CC BY 4.0), drawn by fixed seed
from the agent_tasks table (363,624 rows) through the Hugging Face dataset viewer's /rows endpoint, then re-read on
GitHub's public API. The task's request text and the creator's login are never kept: the creator is reduced to its
type, and its numeric id is used only in memory to test whether the PR shows the same account."""
import concurrent.futures as cf, hashlib, json, os, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh
from common import FIELDS, OUR_OWNERS, actor_class, nd, partly, pr_outcome, read, redact, rng

N_ROWS, N = 363624, 400
WORKERS = int(os.environ.get("MEASURE_WORKERS", "4"))
LIMIT = int(os.environ.get("MEASURE_LIMIT", "0"))
WORK, CACHE = os.environ["MEASURE_WORK"], os.environ["MEASURE_CACHE"]
HF = "https://datasets-server.huggingface.co/rows?dataset=risenlab/agentlogs&config=agent_tasks&split=train&offset={}&length=1"
DS = "https://huggingface.co/datasets/risenlab/agentlogs"
# The cloud agents' accounts on GitHub's agent platform (type Bot), as their PRs show them.
AGENT_BOTS = {"Copilot", "Claude", "Codex", "copilot-swe-agent[bot]", "claude[bot]", "chatgpt-codex-connector[bot]"}
hf_calls = {"calls": 0, "cached": 0}


def hf_row(off):
    cfile = os.path.join(CACHE, "hf-" + hashlib.sha256(str(off).encode()).hexdigest() + ".json")
    if os.path.exists(cfile):
        hf_calls["cached"] += 1
        return json.load(open(cfile))
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(HF.format(off), headers={"User-Agent": "nablaz-s263-measure"}), timeout=60) as r:
                j = json.loads(r.read())
            hf_calls["calls"] += 1
            row = j["rows"][0]["row"]
            json.dump(row, open(cfile, "w"))
            return row
        except Exception:
            time.sleep(3 * (i + 1))
    return None


def measure(off):
    t = hf_row(off)
    if t is None:
        return {"source": "agentlogs", "offset": off, "ownerClass": "unknown", **{k: nd("dataset row not readable") for k in FIELDS}}
    repo = t["repository"]["full_name"]
    rs, rb = gh.get(f"/repos/{repo}")
    owner_type = rb.get("owner", {}).get("type") if rs == 200 else None
    row = {"source": "agentlogs", "offset": off, "taskId": t["id"], "repo": repo, "repoLive": rs == 200,
           "ownerClass": "org" if owner_type == "Organization" else ("person" if owner_type == "User" else "unknown (repository not readable today)"),
           "taskState": t.get("state"), "taskCreatedAt": t.get("created_at"),
           "datasetUrl": f"{DS}/viewer/agent_tasks/train?row={off}"}
    if repo.split("/")[0].lower() in OUR_OWNERS:
        row["ownerClass"] = "ours (excluded)"
    cr = t.get("creator") or {}
    prs = t.get("pull_request_artifacts") or []
    pr = prs[0] if prs else None
    summ = None
    if pr and pr.get("number"):
        prrepo = (pr.get("repository") or {}).get("full_name") or repo
        summ, d, e = pr_outcome(prrepo, pr["number"], AGENT_BOTS)
        if summ is None:
            d = read({"kind": "pull request (dataset only)", "prId": pr.get("id"), "number": pr.get("number")}, row["datasetUrl"], "recorded in the dataset; not on GitHub today")
            e = nd("pull request not readable on GitHub today; the dataset's own PR state is as of its 2026-09-29 cutoff")
    else:
        d = nd("task has no pull request artifact" + (" (branch only)" if t.get("branch_artifacts") else ""), row["datasetUrl"])
        e = nd("no pull request, so no outcome or acceptance to read", row["datasetUrl"])
    # (a) who asked: the task creator, from the dataset; matched on the PR when the same account id is its assignee or reviewer
    if cr.get("type"):
        cls = {"user": "a person's account (counted, not named)", "organization": "an organization", "bot": "a bot"}.get(cr["type"], cr["type"])
        how = "recorded in AgentLogs (from GitHub's agent-tasks API, which a stranger cannot read)"
        if summ is not None and cr.get("id"):
            _, p = gh.get(f"/repos/{prrepo}/pulls/{pr['number']}")
            ids = {u.get("id") for u in (p.get("assignees") or []) + (p.get("requested_reviewers") or [])}
            if cr["id"] in ids:
                how = "recorded in AgentLogs and matched on the PR (same account id as its assignee or requested reviewer)"
        a = read({"class": cls}, row["datasetUrl"], how)
    else:
        a = nd("no creator in the dataset row", row["datasetUrl"])
    # (b) which agent: the agent collaborator recorded by GitHub, and the PR author account it acted under
    slugs = sorted({c.get("slug") for c in t.get("agent_collaborators") or [] if c.get("slug")})
    if summ is not None and summ.get("byAgent"):
        b = read({"product": slugs or None, "customAgent": bool(t.get("custom_agent")), "actedAs": summ["author"].get("login")}, f"https://github.com/{prrepo}/pull/{pr['number']}",
                 "agent recorded in AgentLogs; the account it acted under is the PR's author")
    elif slugs:
        b = partly({"product": slugs, "customAgent": bool(t.get("custom_agent")), "actedAs": None}, row["datasetUrl"],
                   "product recorded in AgentLogs; the account it acted under is not shown (the agent worked on a PR it did not open, or there is no PR)")
    else:
        b = nd("no agent collaborator in the row and no agent-authored PR", row["datasetUrl"])
    # (c) the permission: GitHub publishes the cloud agent's product-wide limits, not what this repository granted
    c = nd("the repository's grant to the cloud agent is not public; only GitHub's product-wide limits are published (docs.github.com, Copilot coding agent)")
    row.update({"a": a, "b": b, "c": c, "d": d, "e": e, "pr": summ})
    live = summ is not None
    row["f"] = {
        "noLogin": {"a": "matched on the PR" in a.get("how", "") , "b": live, "c": None, "d": live, "e": live},
        "ifRepoDeleted": {"a": a["status"] == "read", "b": b["status"] == "read", "c": None, "d": d["status"] == "read", "e": False},
        "ifRepoDeletedWhy": "AgentLogs keeps the task, its creator type, agent and PR ids (CC BY 4.0 snapshot to 2026-09-29); it does not keep a later outcome",
    }
    return row


def main():
    offs = sorted(rng("agentlogs").sample(range(N_ROWS), N))
    todo = offs[:LIMIT] if LIMIT else offs
    rows = []
    try:
        with cf.ThreadPoolExecutor(WORKERS) as ex:
            for r in ex.map(measure, todo):
                rows.append(r)
        stopped = None
    except gh.SecondaryLimit as e:
        stopped = str(e)
    json.dump({"offsets": offs, "rows": rows, "stopped": stopped, "cost": gh.cost(), "hf": hf_calls}, open(os.path.join(WORK, "s2-full.json"), "w"))
    print(json.dumps({"rows": len(rows), "stopped": stopped, "cost": gh.cost(), "hf": hf_calls}))


if __name__ == "__main__":
    main()
