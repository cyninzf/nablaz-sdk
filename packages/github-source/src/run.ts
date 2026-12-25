// v0 run: GH Archive's last 720 published hours, agent PRs, the repository filter, then three outputs under
// out/<date>/: count.json, samples.json (20 facts) and method.md. No served endpoint, no deploy.
//   GITHUB_TOKEN=<read-only token> node --experimental-strip-types src/run.ts [--hours N] [--samples 20]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTS, AGENTS_AS_OF } from "./agents.ts";
import { Collector, pool, readHour } from "./ingest.ts";
import { count, fact, stateOf, type Pr } from "./facts.ts";
import { PullCache } from "./enrich.ts";
import { MIN_STARS, RepoCache, verdict } from "./repos.ts";
import { floorHour, hourName, WINDOW_HOURS, windowBounds, windowHours } from "./window.ts";

const arg = (k: string, d: number) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const N = arg("--hours", WINDOW_HOURS);
const SAMPLES = arg("--samples", 20);
const root = new URL("..", import.meta.url).pathname;

async function latestHour(): Promise<Date> {
  let t = floorHour(new Date(Date.now() - 3_600_000));
  for (let i = 0; i < 12; i++, t = new Date(t.getTime() - 3_600_000)) {
    const r = await fetch(`https://data.gharchive.org/${hourName(t)}.json.gz`, { method: "HEAD" });
    if (r.status === 200) return t;
  }
  throw new Error("no GH Archive hour published in the last 12 hours");
}

/** Up to `n` samples: round-robin over agents, each agent's PRs spread evenly over its list (oldest first). */
export function pickSamples<T extends { pr: Pr }>(rows: T[], n: number): T[] {
  const per = new Map<string, T[]>();
  for (const r of rows) (per.get(r.pr.agent) ?? per.set(r.pr.agent, []).get(r.pr.agent)!).push(r);
  for (const l of per.values()) l.sort((a, b) => (a.pr.opened.time < b.pr.opened.time ? -1 : 1));
  const queues = AGENTS.map((a) => per.get(a.key) ?? []).filter((l) => l.length);
  const out: T[] = [];
  const quota = new Map(queues.map((q) => [q, 0]));
  let total = 0;
  while (total < n && queues.some((q) => quota.get(q)! < q.length)) {
    for (const q of queues)
      if (total < n && quota.get(q)! < q.length) {
        quota.set(q, quota.get(q)! + 1);
        total++;
      }
  }
  for (const q of queues) {
    const k = quota.get(q)!;
    for (let i = 0; i < k; i++) out.push(q[Math.floor((i * q.length) / k)]!);
  }
  return out;
}

function methodNote(c: any, r: any, nSamples: number): string {
  return [
    `# GitHub source v0: method (${c.asOf})`,
    "",
    `**Window.** ${c.window.from} to ${c.window.to} (exclusive): GH Archive's last ${r.ghArchive.hoursRequested} published hours, ${r.ghArchive.first} to ${r.ghArchive.last}; ${r.ghArchive.hoursRead} read, ${r.ghArchive.missing.length} missing, ${r.ghArchive.linesRead} events read.`,
    "",
    "**Sources.**",
    "- GH Archive hourly files (https://data.gharchive.org, no credentials), streamed and gunzipped in memory. Only public PullRequestEvent lines are kept.",
    `- The GitHub REST API, only to enrich: one call per repository (GET /repositories/{id}: stars, public, owner type) and one per kept PR (GET /repositories/{id}/pulls/{number}: state, merged, merged_at, closed_at, author, merger), each cached with its ETag and refreshed with If-None-Match, at most 4 in flight. This run: ${r.githubApi.calls} new calls (${r.githubApi.repoCalls} repository, ${r.githubApi.pullCalls} PR), ${r.githubApi.notModified} answered 304; ${r.githubApi.servedFromCache.repos} repositories and ${r.githubApi.servedFromCache.pulls} PRs served from the cache, filled by earlier runs the same day.`,
    `- The agent list \`${c.agentsList}\`: each agent by its GitHub App / bot account, each with GitHub's own app record as its public source.`,
    "",
    "**What is counted.** " + c.definition + " A PR's state is GitHub's API record read at run time, cut at the window's end; the archive's own merge/close events are used only when the API could not be read.",
    "",
    "**Filters and exclusions.**",
    "- Author: the PullRequestEvent \"opened\" whose acting account is a listed agent's account, matched exactly; then the API's PR author must be the same account (else dropped).",
    "- Repository: public, 100+ stars, not owned by our accounts (cyninzf, nablaz, nablaz-labs). " + Object.entries(c.excludedByRepoFilter).map(([k, v]) => `${v} excluded: ${k}`).join("; ") + ".",
    `- A user-owned repository's name is its owner's login: ${c.userOwnedReposKept} such PRs are counted, never named, and are not sampled.`,
    "",
    "**Personal data.** No person's login, name, email or profile is stored or emitted. Each raw line is reduced in memory before anything is written: the actor to a class (a listed agent, a bot, a person), the repository to its numeric id, the branch name to a known agent prefix or nothing. API answers are reduced the same way (the author to \"is the agent's account\", the merger to a class). \"Merged by a maintainer\" means a person's account performed the merge; the person is not named. The cache under .cache/ holds the reduced forms only.",
    "",
    "**Evidence.** What GitHub records (the PR, who opened it, its state) is *matched on a public source*. A branch name is *stated by the writer*. Nothing is *enforced*. The permission is *not determinable*: GitHub shows this app acting in this repository. The exact access the repository granted it is not public. No scope is inferred from the app's requested permissions.",
    "",
    "**Limits, read in this run.**",
    `- GH Archive's files carried ${Math.round(r.ghArchive.linesRead / Math.max(1, r.ghArchive.hoursRead))} events per hour on average. That is far below GitHub's public event volume, so the files are at most a partial feed; why is not shown. Every count here is a count of what GH Archive carries, a floor, not GitHub's total.`,
    "- A PR an agent made but that a person's account opened (some agents open PRs under the person) is not attributable and is not counted.",
    "- Co-authored-by trailers are not read: the archive carries no commits.",
    "",
    `**Outputs.** count.json (by agent), samples.json (${nSamples} facts in the record's shape), run.json (hours, calls). No endpoint, nothing served, no deploy.`,
    "",
  ].join("\n");
}

async function main() {
  const started = new Date();
  const last = await latestHour();
  const hours = windowHours(last, N);
  const bounds = windowBounds(last, N);
  const c = new Collector();
  let lines = 0;
  const results = await pool(hours, 8, async (h) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await readHour(h, (e) => c.add(e));
        lines += r.lines;
        return r;
      } catch (e) {
        if (attempt >= 3) return { hour: h, status: -1, lines: 0, kept: 0 };
      }
    }
  });
  const read = results.filter((r) => r.status === 200).length;
  const missing = results.filter((r) => r.status !== 200).map((r) => `${r.hour} (${r.status})`);
  const prs = c.prs();

  const cache = new RepoCache(join(root, ".cache/repos.json"));
  const token = process.env.GITHUB_TOKEN;
  const repoIds = [...new Set(prs.map((p) => p.repoId))];
  let stoppedEarly: string | null = null;
  await pool(repoIds, 4, async (id) => {
    if (stoppedEarly) return;
    try {
      await cache.lookup(id, token);
    } catch (e) {
      stoppedEarly = String((e as Error).message);
    }
  });
  cache.save();

  const passed: { pr: Pr; name: string | null }[] = [];
  const reasons: Record<string, number> = {};
  for (const pr of prs) {
    const v = verdict(cache.map.get(pr.repoId));
    if (v.keep) passed.push({ pr, name: v.name });
    else reasons[v.reason] = (reasons[v.reason] ?? 0) + 1;
  }
  // Enrich each kept PR with GitHub's record of its state; a PR whose API author is not the agent's account is dropped.
  const pulls = new PullCache(join(root, ".cache/pulls.json"));
  await pool(passed, 4, async (k) => {
    if (stoppedEarly) return;
    try {
      k.pr.api = await pulls.lookup(k.pr.repoId, k.pr.number, k.pr.agent, token);
    } catch (e) {
      stoppedEarly = String((e as Error).message);
    }
  });
  pulls.save();
  const kept = passed.filter((k) => {
    if (k.pr.api?.status === 200 && k.pr.api.authorIsAgent === false) {
      reasons["API author is not the agent's account"] = (reasons["API author is not the agent's account"] ?? 0) + 1;
      return false;
    }
    return true;
  });
  const before = bounds.to;
  const date = last.toISOString().slice(0, 10);
  const dir = join(root, "out", date);
  mkdirSync(dir, { recursive: true });

  const countFile = {
    asOf: new Date(Date.parse(bounds.to)).toISOString(),
    window: bounds,
    definition: "PRs opened in the window by a listed agent's account, in public repositories with 100+ stars, not ours. merged / closed: GitHub's API record of the PR, with its merge or close time before the window's end. mergedByMaintainer: a person's account performed the merge (the person is not named).",
    agentsList: `agents.${AGENTS_AS_OF}.json`,
    byAgent: Object.fromEntries(Object.entries(count(kept.map((k) => k.pr), before)).map(([k, v]) => [AGENTS.find((a) => a.key === k)!.agent, v])),
    stateSource: { api: kept.filter((k) => k.pr.api?.status === 200).length, archiveOnly: kept.filter((k) => k.pr.api?.status !== 200).length },
    beforeRepoFilter: Object.fromEntries(Object.entries(count(prs)).map(([k, v]) => [k, v.opened])),
    excludedByRepoFilter: reasons,
    userOwnedReposKept: kept.filter((k) => k.name === null).length,
  };
  const named = kept.filter((k) => k.name !== null);
  const samples = pickSamples(named, SAMPLES).map((k) => fact(k.pr, k.name!, before));
  const run = {
    startedAt: started.toISOString(),
    endedAt: new Date().toISOString(),
    ghArchive: { hoursRequested: hours.length, hoursRead: read, first: hours[0], last: hours.at(-1), missing, linesRead: lines },
    githubApi: { calls: cache.calls + pulls.calls, repoCalls: cache.calls, pullCalls: pulls.calls, notModified: cache.notModified + pulls.notModified, distinctRepos: repoIds.length, prsEnriched: passed.length, servedFromCache: { repos: repoIds.length - cache.calls, pulls: passed.length - pulls.calls }, stoppedEarly, minStars: MIN_STARS },
  };
  writeFileSync(join(dir, "count.json"), JSON.stringify(countFile, null, 2) + "\n");
  writeFileSync(join(dir, "samples.json"), JSON.stringify(samples, null, 2) + "\n");
  writeFileSync(join(dir, "run.json"), JSON.stringify(run, null, 2) + "\n");
  writeFileSync(join(dir, "method.md"), methodNote(countFile, run, samples.length));
  console.log(JSON.stringify({ dir, ...run, totals: countFile.byAgent, states: kept.reduce((m, k) => ((m[stateOf(k.pr, before)] = (m[stateOf(k.pr, before)] ?? 0) + 1), m), {} as Record<string, number>) }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
