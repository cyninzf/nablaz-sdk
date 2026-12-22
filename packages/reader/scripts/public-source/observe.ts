// S263 phase 1 ingester: one gh-aw run observed from public data (src/api/public-source.ts RunObs), the measure's method
// (scripts/s263-public-source/s1_ghaw.py) in TypeScript. Bodies of issues, PRs and comments are read in memory only, to
// find the run's link and to fingerprint them (SHA-256); no text leaves this function.

import { createHash } from "node:crypto";
import { parseLock, type Account, type OutputObs, type PrObs, type RunObs } from "../../src/api/public-source.ts";
import type { GitHub } from "./github.ts";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const acct = (u: any): Account => (u && u.login ? { login: String(u.login), type: String(u.type ?? "") } : null);
/** Conclusions of a run that never reached its agent: no output can cite it, so no call is spent on it. */
export const NEVER_RAN = new Set(["skipped", "cancelled", "startup_failure", "action_required"]);

export type Workflow = { owner: string; repo: string; repoId: number; ownerType: string; path: string };

export async function observeRun(gh: GitHub, wf: Workflow, run: any): Promise<RunObs> {
  const full = `${wf.owner}/${wf.repo}`;
  const readAt = new Date().toISOString();
  const obs: RunObs = {
    repo: { owner: wf.owner, name: wf.repo, id: wf.repoId, ownerType: wf.ownerType },
    run: {
      id: Number(run.id),
      url: String(run.html_url),
      event: String(run.event),
      conclusion: run.conclusion ?? null,
      createdAt: String(run.created_at),
      headSha: String(run.head_sha),
      path: String(run.path ?? wf.path),
      triggeringActor: acct(run.triggering_actor ?? run.actor),
    },
    lock: null,
    outputs: null,
    pr: null,
    readAt,
  };
  if (NEVER_RAN.has(String(run.conclusion))) return { ...obs, outputs: [] };
  const lock = await gh.raw(`/repos/${full}/contents/${obs.run.path}?ref=${obs.run.headSha}`, "application/vnd.github.raw");
  if (lock.status === 200)
    obs.lock = { url: `https://github.com/${full}/blob/${obs.run.headSha}/${obs.run.path}`, sha256: sha(lock.text), bytes: Buffer.byteLength(lock.text, "utf8"), facts: parseLock(lock.text) };
  const rid = String(run.id);
  const q = encodeURIComponent(`repo:${full} ${rid} (is:issue OR is:pr)`);
  const s = await gh.json<{ items: any[] }>(`/search/issues?q=${q}&advanced_search=true&per_page=50`);
  if (s.status !== 200 || !s.body) return obs;
  const needle = `/actions/runs/${rid}`;
  const start = Date.parse(run.run_started_at ?? run.created_at);
  const end = Date.parse(run.updated_at) + 30 * 60_000;
  const outs: OutputObs[] = [];
  for (const it of s.body.items) {
    const body = String(it.body ?? "");
    const isPr = it.pull_request !== undefined && it.pull_request !== null;
    const t = Date.parse(it.created_at);
    if (body.includes(needle) && t >= start && t <= end) {
      outs.push({ kind: isPr ? "pull request opened" : "issue opened", number: it.number, id: it.id, commentId: null, url: it.html_url, author: acct(it.user), bodySha256: sha(body) });
      continue;
    }
    const since = new Date(start).toISOString().replace(/\.\d{3}Z$/, "Z");
    const cs = await gh.json<any[]>(`/repos/${full}/issues/${it.number}/comments?since=${since}&per_page=100`);
    for (const c of cs.body ?? [])
      if (String(c.body ?? "").includes(needle))
        outs.push({ kind: isPr ? "comment on a pull request" : "comment on an issue", number: it.number, id: null, commentId: c.id, url: c.html_url, author: acct(c.user), bodySha256: sha(String(c.body ?? "")) });
  }
  obs.outputs = outs;
  const pr = outs.find((o) => o.kind === "pull request opened");
  if (pr) obs.pr = await prOutcome(gh, full, pr.number);
  return obs;
}

const rules = new Map<string, Promise<true | null>>();
async function prOutcome(gh: GitHub, full: string, n: number): Promise<PrObs | null> {
  const r = await gh.json<any>(`/repos/${full}/pulls/${n}`);
  if (r.status !== 200 || !r.body) return null;
  const p = r.body;
  const cr = await gh.json<{ total_count: number; check_runs: any[] }>(`/repos/${full}/commits/${p.head.sha}/check-runs?per_page=100`);
  const conclusions: Record<string, number> = {};
  for (const c of cr.body?.check_runs ?? []) conclusions[c.conclusion ?? c.status] = (conclusions[c.conclusion ?? c.status] ?? 0) + 1;
  const key = `${full}#${p.base.ref}`;
  if (!rules.has(key))
    rules.set(
      key,
      gh.json<any[]>(`/repos/${full}/rules/branches/${encodeURIComponent(p.base.ref)}`).then((x) => (x.body ?? []).some((y) => y.type === "required_status_checks") || null),
    );
  return {
    number: n,
    id: p.id,
    state: p.merged ? "merged" : p.state,
    author: acct(p.user),
    mergedBy: acct(p.merged_by),
    checkRuns: cr.body?.total_count ?? 0,
    checkConclusions: conclusions,
    requiredChecks: (await rules.get(key)!) ?? null,
    url: p.html_url,
  };
}

/** Ruling 3's later check: does the source still answer? The run answering 404 (or 410): gone. */
export async function sourceGone(gh: GitHub, e: { subject: { owner: string; repo: string }; run: { id: number }; freeze: { outputs: { url: string }[] } }): Promise<boolean> {
  const r = await gh.json(`/repos/${e.subject.owner}/${e.subject.repo}/actions/runs/${e.run.id}`);
  return r.status === 404 || r.status === 410;
}
