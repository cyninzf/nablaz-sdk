// One run of the public-source ingester (ingest.ts is its command line). It reads, for a window of at most one week:
//   1. a small fixed sample of the workflows NOT known to write an output, a new draw each week, at most
//      SAMPLE_RUNS runs each: how a new writer is found;
//   2. every run of the workflows that have written an output (knownWriters: the ones the store holds an entry of,
//      the sample's finds included, and any given in `seeds`).
// A workflow that has only ever been silent costs nothing outside the sample.
//
// Organization-owned public repositories only: a person-owned one is counted and dropped, on the frame and again on each
// run's own answer (a repository can change hands). Hard caps: the window, the entries, the runs, the requests. Counts
// only come out: no name, login or answer of GitHub's.

import { buildEntry, entryIdOf } from "../../src/api/public-source.ts";
import { counts, type Exec } from "../../src/api/public-source-store.ts";
import { CredentialRefused, RequestCap, SecondaryLimit, type GitHub } from "./github.ts";
import { observeRun, pickRun, sourceGone, type RunPick } from "./observe.ts";
import { isStored, knownWriters, putEntry, removedScope, setSourceStatus, type Place } from "./store-write.ts";
import type { PublicSourceEntry } from "../../src/api/public-source.ts";

export const MAX_WINDOW_DAYS = 7;
export const DEFAULTS = { maxEntries: 5400, maxRuns: 12_000, maxRequests: 45_000, sample: 50 } as const;
export const SAMPLE_RUNS = 5;
const AT_ONCE = 4;

export type Workflow = Omit<Place, "runId">;
export type Options = { window: string; maxEntries: number; maxRuns: number; sample: number; seeds?: { repository: string; path: string }[] };

/** The window's days, or a refusal: YYYY-MM-DD..YYYY-MM-DD, both days included, at most MAX_WINDOW_DAYS. */
export function windowDays(window: string): number {
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(window);
  const day = (s: string) => {
    const t = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(t) && new Date(t).toISOString().startsWith(s) ? t / 86_400_000 : NaN;
  };
  const days = m ? day(m[2]!) - day(m[1]!) + 1 : NaN;
  if (!(days >= 1)) throw new Error("the window must be YYYY-MM-DD..YYYY-MM-DD, first day to last");
  if (days > MAX_WINDOW_DAYS) throw new Error(`the window is ${days} days: one run covers at most ${MAX_WINDOW_DAYS}`);
  return days;
}
/** A cap as given: a whole number, or a refusal (a NaN cap would never stop anything). */
export function cap(name: string, v: string | number, min = 1): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || String(v).trim() === "") throw new Error(`--${name} must be a whole number, ${min} or more`);
  return n;
}

/** A seeded PRNG (mulberry32 over a string hash), so a draw is the same on every run. */
export function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) (h = Math.imul(h ^ seed.charCodeAt(i), 3432918353)), (h = (h << 13) | (h >>> 19));
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffle<T>(xs: T[], seed: string): T[] {
  const r = rng(seed);
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

const Q = '"gh-aw-metadata" path:.github/workflows extension:yml';
/** The frame: compiled agentic workflows by code search, split by size under its 1,000-result cap; person-owned only counted. */
async function frame(gh: GitHub) {
  const seen = new Set<string>();
  const org: Workflow[] = [];
  let person = 0;
  const search = async <T>(size: string, page: string, pick: (b: any) => T): Promise<T> => {
    const r = await gh.read(`/search/code?q=${encodeURIComponent(`${Q} size:${size}`)}&${page}`, pick);
    if (r.value === null) throw new Error(`code search answered ${r.status}: no frame, so no sample`);
    return r.value;
  };
  const take = async (size: string) => {
    for (let page = 1; page <= 10; page++) {
      const items = await search(size, `per_page=100&page=${page}`, (b) =>
        (b.items as any[]).map((it) => {
          const o = it.repository.owner.type === "Organization";
          return { key: `${it.repository.id}:${it.path}`, use: String(it.path).endsWith(".lock.yml") && !it.repository.fork, wf: o ? { owner: String(it.repository.owner.login), ownerId: Number(it.repository.owner.id), repo: String(it.repository.name), repoId: Number(it.repository.id), path: String(it.path) } : null };
        }),
      );
      for (const it of items) {
        if (!it.use || seen.has(it.key)) continue;
        seen.add(it.key);
        if (it.wf) org.push(it.wf);
        else person++;
      }
      if (items.length < 100) return;
    }
  };
  const walk = async (lo: number, hi: number): Promise<void> => {
    const n = await search(`${lo}..${hi}`, "per_page=1", (b) => Number(b.total_count));
    if (n <= 0) return;
    if (n > 1000 && hi - lo > 200) {
      const mid = Math.floor((lo + hi) / 2);
      await walk(lo, mid);
      await walk(mid + 1, hi);
    } else await take(`${lo}..${hi}`);
  };
  await walk(0, 400_000);
  return { org, person };
}

type Stat = { group: "writer" | "sample"; runsInWindow: number; processed: number; entries: number };
class Stop extends Error {}
const REMOVED = "refused: removed";

export async function ingestRun(o: Options, d: { gh: GitHub; x: Exec }) {
  windowDays(o.window);
  cap("max-entries", o.maxEntries);
  cap("max-runs", o.maxRuns);
  cap("sample", o.sample, 0);
  const { gh, x } = d;
  const t0 = Date.now();
  const tally: Record<string, number> = {};
  const add = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
  const workflows: Stat[] = [];
  const done = new Set<number>();
  let runsProcessed = 0;
  let written = 0;
  let stopped: string | null = null;
  const frameInfo = { org: 0, person: 0, sampled: 0, writers: 0 };

  /** Inside a removed workflow, repository or organization, by what is known before a run is read. */
  const removed = async (wf: Workflow) => (await removedScope(x, { ...wf, runId: 0 })) !== null;
  const verdict = async (run: RunPick) => {
    if (run.repo.ownerType !== "Organization") return { v: "refused: person-owned repository" };
    if (run.private) return { v: "refused: not a public repository" };
    const id = entryIdOf(run.id);
    if (await removedScope(x, { runId: run.id, owner: run.repo.owner, ownerId: run.repo.ownerId, repo: run.repo.name, repoId: run.repo.id, path: run.path })) return { v: REMOVED };
    if (await isStored(x, id)) return { v: "entry already stored" };
    const b = buildEntry(await observeRun(gh, run));
    return b.ok ? { v: "entry", entry: b.entry } : { v: `refused: ${b.refused}: ${b.reason.split(";")[0]}` };
  };
  const process = async (runs: RunPick[], stat: Stat) => {
    const todo = runs.filter((r) => !done.has(r.id));
    for (let i = 0; i < todo.length; i += AT_ONCE) {
      if (written >= o.maxEntries) throw new Stop(`entry cap ${o.maxEntries} reached`);
      const some = todo.slice(i, i + Math.min(AT_ONCE, o.maxRuns - runsProcessed));
      if (!some.length) throw new Stop(`run cap ${o.maxRuns} reached`);
      // Settled together, so an entry already read is written before a stop is raised; written one at a time, under the cap.
      const settled = await Promise.allSettled(some.map(verdict));
      for (const [j, s] of settled.entries()) {
        if (s.status === "rejected") continue;
        done.add(some[j]!.id);
        runsProcessed++;
        stat.processed++;
        let v = s.value.v;
        if (s.value.entry) {
          if (written >= o.maxEntries) v = "not written: entry cap";
          else {
            const put = await putEntry(x, s.value.entry);
            v = put === "written" ? "entry written" : put === "removed" ? REMOVED : "entry already stored";
            if (put === "written") {
              written++;
              stat.entries++;
            }
          }
        }
        add(v);
      }
      const bad = settled.find((s) => s.status === "rejected");
      if (bad) throw bad.reason;
    }
  };
  /** A workflow's completed runs in the window: all of them (GitHub lists at most 1,000), or `most` drawn from the first 100. */
  const workflow = async (wf: Workflow, group: Stat["group"], most?: number) => {
    if (written >= o.maxEntries) throw new Stop(`entry cap ${o.maxEntries} reached`);
    if (await removed(wf)) return add(REMOVED); // nothing is asked of GitHub about it
    const stat: Stat = { group, runsInWindow: 0, processed: 0, entries: 0 };
    for (let page = 1; page <= 10; page++) {
      const r = await gh.read(
        `/repos/${wf.owner}/${wf.repo}/actions/workflows/${encodeURIComponent(wf.path.split("/").pop()!)}/runs?created=${o.window}&status=completed&per_page=100&page=${page}`,
        (b) => ({ total: Number(b.total_count), runs: (b.workflow_runs as any[]).map(pickRun) }),
      );
      if (!r.value) {
        add("workflow runs not readable");
        return;
      }
      if (page === 1) {
        stat.runsInWindow = r.value.total;
        workflows.push(stat);
      }
      const runs = r.value.runs;
      await process(most === undefined ? runs : shuffle(runs.sort((a, b) => a.id - b.id), `public-source:runs:${wf.repoId}:${wf.path}`).slice(0, most), stat);
      if (most !== undefined || runs.length < 100) return;
    }
  };

  const key = (w: Workflow) => `${w.repoId}:${w.path}`;
  const seeds: Workflow[] = [];
  try {
    for (const s of o.seeds ?? []) {
      const [owner, repo] = s.repository.split("/");
      if (await removed({ owner: owner ?? "", ownerId: 0, repo: repo ?? "", repoId: 0, path: s.path })) {
        add(REMOVED);
        continue;
      }
      const r = await gh.read(`/repos/${s.repository}`, (b) => (b.owner.type === "Organization" && b.private === false ? { owner: String(b.owner.login), ownerId: Number(b.owner.id), repo: String(b.name), repoId: Number(b.id) } : "refused"), { keep: true });
      if (r.value === "refused") add("seed refused: person-owned or not public");
      else if (r.value) seeds.push({ ...r.value, path: s.path });
      else add("seed not readable");
    }
    const writers = async () => [...new Map([...(await knownWriters(x)), ...seeds].map((w) => [key(w), w])).values()];
    if (o.sample > 0) {
      const f = await frame(gh);
      Object.assign(frameInfo, { org: f.org.length, person: f.person });
      const known = new Set((await writers()).map(key));
      const others = f.org.filter((w) => !known.has(key(w))).sort((a, b) => a.repoId - b.repoId || a.path.localeCompare(b.path));
      const drawn: Workflow[] = [];
      for (const w of shuffle(others, `public-source:sample:${o.window}`)) {
        if (drawn.length >= o.sample) break;
        if (!(await removed(w))) drawn.push(w);
      }
      frameInfo.sampled = drawn.length;
      for (const w of drawn) await workflow(w, "sample", SAMPLE_RUNS);
    }
    const all = (await writers()).sort((a, b) => a.repoId - b.repoId || a.path.localeCompare(b.path));
    frameInfo.writers = all.length;
    // Shuffled per window, so a run that stops at a cap does not leave out the same workflows each week.
    for (const w of shuffle(all, `public-source:writers:${o.window}`)) await workflow(w, "writer");
  } catch (e) {
    if (!(e instanceof Stop || e instanceof SecondaryLimit || e instanceof RequestCap || e instanceof CredentialRefused)) throw e;
    stopped = e.message;
  }
  return {
    window: o.window,
    frame: frameInfo,
    caps: { windowDays: MAX_WINDOW_DAYS, maxEntries: o.maxEntries, maxRuns: o.maxRuns, sample: o.sample, sampleRuns: SAMPLE_RUNS },
    stopped,
    seconds: (Date.now() - t0) / 1000,
    runsProcessed,
    entriesWritten: written,
    stored: await counts(x),
    verdicts: Object.fromEntries(Object.entries(tally).sort((a, b) => b[1] - a[1])),
    workflowsListed: workflows.length,
    workflowRuns: workflows,
    cost: gh.cost,
  };
}

/** Marks each stored entry whose run answers 404 or 410; counts only. */
export async function recheck(d: { gh: GitHub; x: Exec }) {
  const rows = await d.x("select id, body from public.nablaz_public_source_entries");
  let gone = 0;
  for (const r of rows) {
    const e = JSON.parse(String(r.body)) as PublicSourceEntry;
    const g = await sourceGone(d.gh, e);
    if (g) gone++;
    await setSourceStatus(d.x, e.id, g, new Date().toISOString());
  }
  return { checked: rows.length, gone, cost: d.gh.cost };
}
