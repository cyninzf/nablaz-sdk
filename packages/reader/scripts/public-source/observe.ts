// The ingester: one gh-aw run observed from public data (src/api/public-source.ts RunObs), the measure's method
// (scripts/s263-public-source/s1_ghaw.py) in TypeScript. Each answer is reduced where it is read (the pick* functions
// below, inside github.ts read) to the fields an entry stores and the few that find them (a time, a match): an output's
// text is only searched for the run's link and fingerprinted (SHA-256), and a person's account becomes PERSON_ACCOUNT, so
// no text and no person's login is ever held outside the read.

import { createHash } from "node:crypto";
import { NEVER_RAN, PERSON_ACCOUNT, parseLock, type Account, type OutputObs, type PrObs, type RunObs } from "../../src/api/public-source.ts";
import type { GitHub } from "./github.ts";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
export function pickAccount(u: any): Account {
  if (!u?.login) return null;
  const type = String(u.type ?? "");
  return ["bot", "organization"].includes(type.toLowerCase()) ? { login: String(u.login), type } : { ...PERSON_ACCOUNT };
}

/** A run as listed: what an entry stores of it, its repository as GitHub names it now, and its time span (to match outputs). */
export type RunPick = RunObs["run"] & { repo: RunObs["repo"]; private: boolean; startedAt: string; updatedAt: string };
export function pickRun(r: any): RunPick {
  const type = String(r.repository?.owner?.type ?? "unknown");
  // Only an organization's repository is ever read further, so only its name is kept.
  const org = type === "Organization";
  return {
    id: Number(r.id),
    url: org ? String(r.html_url) : "",
    event: String(r.event),
    conclusion: r.conclusion ?? null,
    createdAt: String(r.created_at),
    headSha: String(r.head_sha),
    path: String(r.path).split("@")[0]!, // GitHub can add the ref the file was read at
    triggeringActor: pickAccount(r.triggering_actor ?? r.actor),
    repo: { owner: org ? String(r.repository.owner.login) : "", ownerId: org ? Number(r.repository.owner.id) : 0, name: org ? String(r.repository.name) : "", id: Number(r.repository?.id ?? 0), ownerType: type },
    private: r.repository?.private !== false,
    startedAt: String(r.run_started_at ?? r.created_at),
    updatedAt: String(r.updated_at),
  };
}

type Found = { number: number; isPr: boolean; createdAt: string; id: number; url: string; author: Account; bodySha256: string | null };
/** An issue, PR or comment: fingerprinted when its text cites the run, else null; the text goes no further. */
const pickCite = (needle: string) => (x: any) => {
  const text = String(x.body ?? "");
  return { id: Number(x.id), url: String(x.html_url), author: pickAccount(x.user), bodySha256: text.includes(needle) ? sha(text) : null };
};

export async function observeRun(gh: GitHub, r: RunPick): Promise<RunObs> {
  const full = `${r.repo.owner}/${r.repo.name}`;
  const { repo, private: _p, startedAt, updatedAt, ...run } = r;
  const obs: RunObs = { repo, run, lock: null, outputs: null, pr: null, readAt: new Date().toISOString() };
  if (NEVER_RAN.has(String(run.conclusion))) return { ...obs, outputs: [] };
  const lock = await gh.read(`/repos/${full}/contents/${run.path}?ref=${run.headSha}`, (text: string) => ({ sha256: sha(text), bytes: Buffer.byteLength(text, "utf8"), facts: parseLock(text) }), { as: "text", keep: true });
  if (lock.value) obs.lock = { url: `https://github.com/${full}/blob/${run.headSha}/${run.path}`, ...lock.value };
  const needle = `/actions/runs/${run.id}`;
  const cite = pickCite(needle);
  const q = encodeURIComponent(`repo:${full} ${run.id} (is:issue OR is:pr)`);
  const s = await gh.read(`/search/issues?q=${q}&advanced_search=true&per_page=50`, (b): Found[] =>
    (b.items as any[]).map((it) => ({ ...cite(it), number: Number(it.number), isPr: it.pull_request !== undefined && it.pull_request !== null, createdAt: String(it.created_at) })),
  );
  if (!s.value) return obs;
  const start = Date.parse(startedAt);
  const end = Date.parse(updatedAt) + 30 * 60_000;
  const since = new Date(start).toISOString().replace(/\.\d{3}Z$/, "Z");
  const outs: OutputObs[] = [];
  for (const it of s.value) {
    const t = Date.parse(it.createdAt);
    if (it.bodySha256 && t >= start && t <= end) {
      outs.push({ kind: it.isPr ? "pull request opened" : "issue opened", number: it.number, id: it.id, commentId: null, url: it.url, author: it.author, bodySha256: it.bodySha256 });
      continue;
    }
    const cs = await gh.read(`/repos/${full}/issues/${it.number}/comments?since=${since}&per_page=100`, (b) => (b as any[]).map(cite).filter((c) => c.bodySha256));
    for (const c of cs.value ?? [])
      outs.push({ kind: it.isPr ? "comment on a pull request" : "comment on an issue", number: it.number, id: null, commentId: c.id, url: c.url, author: c.author, bodySha256: c.bodySha256! });
  }
  obs.outputs = outs;
  const pr = outs.find((o) => o.kind === "pull request opened");
  if (pr) obs.pr = await prOutcome(gh, full, pr.number);
  return obs;
}

async function prOutcome(gh: GitHub, full: string, n: number): Promise<PrObs | null> {
  const p = await gh.read(`/repos/${full}/pulls/${n}`, (b) => ({
    state: (b.merged ? "merged" : String(b.state)) as PrObs["state"],
    mergedBy: pickAccount(b.merged_by),
    url: String(b.html_url),
    head: String(b.head.sha),
    base: String(b.base.ref),
  }));
  if (!p.value) return null;
  const { head, base, ...pr } = p.value;
  const checks = await gh.read(`/repos/${full}/commits/${head}/check-runs?per_page=1`, (b) => Number(b.total_count));
  const required = await gh.read(`/repos/${full}/rules/branches/${encodeURIComponent(base)}`, (b) => (b as any[]).some((y) => y.type === "required_status_checks"), { keep: true });
  return { number: n, ...pr, checkRuns: checks.value ?? 0, requiredChecks: required.value || null };
}

/** The later check: does the source still answer? The run answering 404 (or 410): gone. */
export async function sourceGone(gh: GitHub, e: { subject: { owner: string; repo: string }; run: { id: number } }): Promise<boolean> {
  const { status } = await gh.read(`/repos/${e.subject.owner}/${e.subject.repo}/actions/runs/${e.run.id}`, () => null);
  return status === 404 || status === 410;
}
