"""Shared pieces of the public-source measure: verdict shapes, the PR outcome reader, redaction of person-owned rows."""
import json, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gh

SEED = 263
FIELDS = ["a", "b", "c", "d", "e"]
OUR_OWNERS = {"cyninzf", "nablaz", "nablaz-labs"}


def read(value, url, how="matched on a public source"):
    return {"status": "read", "value": value, "url": url, "how": how}


def nd(reason, url=None):
    return {"status": "not determinable", "reason": reason, "url": url}


def partly(value, url, reason):
    """Part of the answer is read, not all of it: counted as not read, with what is missing."""
    return {"status": "partly", "value": value, "url": url, "reason": reason}


def actor_class(u, agent_logins=()):
    """A GitHub account reduced to a class; only bots and organizations keep their login."""
    if not u:
        return None
    t = (u.get("type") or "").lower()
    if u.get("login") in agent_logins:
        return {"class": "the agent", "login": u["login"]}
    if t == "bot":
        return {"class": "a bot", "login": u["login"]}
    if t == "organization":
        return {"class": "an organization", "login": u["login"]}
    return {"class": "a person's account (counted, not named)"}


_rules = {}


def required_checks(repo, branch):
    """Rulesets that apply to a branch are public (GET /repos/{o}/{r}/rules/branches/{b}); classic branch protection is not."""
    k = (repo, branch)
    if k not in _rules:
        s, b = gh.get(f"/repos/{repo}/rules/branches/{branch}")
        if s != 200 or not isinstance(b, list):
            _rules[k] = {"status": "not determinable", "why": f"rules endpoint HTTP {s}"}
        else:
            types = sorted({r.get("type") for r in b})
            if "required_status_checks" in types:
                _rules[k] = {"status": "read", "required": True, "ruleTypes": types}
            else:
                _rules[k] = {"status": "partly", "required": None, "ruleTypes": types,
                             "why": "no public ruleset requires checks; classic branch protection is not public"}
    return _rules[k]


def pr_outcome(repo, number, agent_logins=()):
    """(d) and (e) for one pull request, from the public API. Returns (pr_summary or None, d, e)."""
    url = f"https://github.com/{repo}/pull/{number}"
    s, p = gh.get(f"/repos/{repo}/pulls/{number}")
    if s != 200:
        return None, nd(f"pull request not readable today (HTTP {s})", url), nd(f"pull request not readable today (HTTP {s})", url)
    author = actor_class(p.get("user"), agent_logins)
    by_agent = (author or {}).get("class") == "the agent"
    merged = bool(p.get("merged"))
    st = "merged" if merged else p.get("state")
    summ = {"prId": p["id"], "number": number, "state": st, "author": author, "byAgent": by_agent, "createdAt": p.get("created_at"),
            "mergedAt": p.get("merged_at"), "closedAt": p.get("closed_at"), "base": p["base"]["ref"], "headSha": p["head"]["sha"]}
    kind = "pull request opened by the agent" if by_agent else f"worked on a pull request opened by {(author or {}).get('class', 'an unknown account')}"
    d = read({"kind": kind, "prId": p["id"], "number": number}, url)
    cs, c = gh.get(f"/repos/{repo}/commits/{p['head']['sha']}/check-runs", {"per_page": 100})
    checks = None
    if cs == 200:
        concl = {}
        for r in c.get("check_runs", []):
            concl[r.get("conclusion") or r.get("status")] = concl.get(r.get("conclusion") or r.get("status"), 0) + 1
        checks = {"count": c.get("total_count", 0), "conclusions": concl}
    req = required_checks(repo, p["base"]["ref"])
    summ["checks"] = checks
    summ["requiredChecks"] = req
    if merged:
        mb = p.get("merged_by")
        mc = actor_class(mb, agent_logins)
        if mc is None:
            e = nd("merged, but GitHub does not show who merged it", url)
        else:
            if p.get("user") and mb and mb.get("id") == p["user"].get("id"):
                mc = {"class": "the agent itself", "login": mb.get("login")} if by_agent else {"class": "the PR's own author, " + author["class"], "login": author.get("login")}
            elif mc["class"] == "a person's account (counted, not named)":
                mc = {"class": "a person's account with merge rights (counted, not named)"}
            summ["mergedBy"] = mc
            e = read({"outcome": "merged", "acceptedBy": mc["class"], "checks": checks, "requiredChecks": req.get("required")}, url)
    elif st == "closed":
        e = read({"outcome": "closed unmerged", "acceptedBy": "not accepted", "checks": checks, "requiredChecks": req.get("required")}, url)
    else:
        e = read({"outcome": "open", "acceptedBy": "not yet", "checks": checks, "requiredChecks": req.get("required")}, url)
    return summ, d, e


def unauth_status(url):
    """A stranger's view: the page fetched with no token and no cookie."""
    s, _ = gh.get(url, auth=False, raw=True, accept="text/html")
    return s


def redact(row):
    """A task in a person-owned repository keeps only its verdict statuses and reasons: no name, id or URL."""
    if row.get("ownerClass") == "org":
        return row
    out = {"source": row["source"], "ownerClass": "person-owned repository (counted, not stored)"}
    for k in FIELDS:
        v = row.get(k) or {}
        out[k] = {"status": v.get("status"), "how": v.get("how"), "reason": v.get("reason")}
    out["f"] = row.get("f")
    return out


def rng(tag):
    return random.Random(f"{SEED}:{tag}")
