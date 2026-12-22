// S263 phase 1: the public-source ingester, run by hand only (never scheduled, never deployed). Writes FULL gh-aw entries
// (src/api/public-source.ts) into a local PGlite database, or removes one, or re-checks the stored ones' sources.
//
//   GITHUB_TOKEN=<read-only> node --experimental-strip-types scripts/public-source/ingest.ts ingest \
//     --db <pglite dir> --window 2026-12-14..2026-12-20 [--seed-file <owner/repo path lines>] \
//     [--max-entries 500] [--max-runs 3000] [--max-requests 20000] [--per-workflow 5] [--search-gap-ms 3000] [--report out.json]
//   ... ingest.ts remove <gh-aw-run-id> --db <dir>        (removal on request: entry gone, tombstone kept)
//   ... ingest.ts recheck --db <dir>                       (ruling 3: a run answering 404 marks "source no longer available")
//   ... ingest.ts show <gh-aw-run-id> --db <dir>           (the entry as a visitor reads it)
//
// Frame (window mode): GitHub code search for compiled agentic workflows ("gh-aw-metadata", .lock.yml), split by size
// under the 1,000-result cap; ORGANIZATION-owned only (a person-owned workflow is counted and dropped at once, ruling 5 ii).
// The workflows are shuffled by seed 263; for each, the completed runs created in the window (first 100), of which at
// most --per-workflow are drawn by seed. Every run's verdict is tallied (entry written, or the refusal reason); the
// report holds counts, calls and per-workflow run totals (for the run-weighted yield), never a person's login.
// Caps: --max-entries, --max-runs, --max-requests (hard), at most 4 requests in flight; a secondary rate limit stops.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { buildEntry, entryIdOf, visitorText, type PublicSourceEntry } from "../../src/api/public-source.ts";
import { counts, entryById, isTombstoned, migrate, putEntry, removeEntry, setSourceStatus, type Exec } from "../../src/api/public-source-store.ts";
import { RequestCap, SecondaryLimit, github, type GitHub } from "./github.ts";
import { observeRun, sourceGone, type Workflow } from "./observe.ts";

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const num = (k: string, d: number) => Number(opt(k, String(d)));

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

async function open(dir: string): Promise<{ x: Exec; close: () => Promise<void> }> {
  mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir);
  const x: Exec = async (text, params) => (await pg.query(text, params as any[])).rows as Record<string, unknown>[];
  await migrate(x);
  return { x, close: () => pg.close() };
}

const Q = '"gh-aw-metadata" path:.github/workflows extension:yml';
/** The frame: compiled agentic workflows by code search; organization-owned kept, person-owned only counted. */
async function frame(gh: GitHub) {
  const seen = new Set<string>();
  const org: Workflow[] = [];
  let person = 0;
  const take = async (lo: number, hi: number) => {
    for (let page = 1; page <= 10; page++) {
      const r = await gh.json<{ items: any[] }>(`/search/code?q=${encodeURIComponent(`${Q} size:${lo}..${hi}`)}&per_page=100&page=${page}`);
      const items = r.body?.items ?? [];
      for (const it of items) {
        const k = `${it.repository.id}:${it.path}`;
        if (seen.has(k) || !String(it.path).endsWith(".lock.yml") || it.repository.fork) continue;
        seen.add(k);
        if (it.repository.owner.type === "Organization")
          org.push({ owner: it.repository.owner.login, repo: it.repository.name, repoId: it.repository.id, ownerType: "Organization", path: it.path });
        else person++;
      }
      if (items.length < 100) return;
    }
  };
  const walk = async (lo: number, hi: number): Promise<void> => {
    const r = await gh.json<{ total_count: number }>(`/search/code?q=${encodeURIComponent(`${Q} size:${lo}..${hi}`)}&per_page=1`);
    const n = r.body?.total_count ?? 0;
    if (n <= 0) return;
    if (n > 1000 && hi - lo > 200) {
      const mid = Math.floor((lo + hi) / 2);
      await walk(lo, mid);
      await walk(mid + 1, hi);
    } else await take(lo, hi);
  };
  await walk(0, 400000);
  return { org, person };
}

async function ingest() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set");
  const dir = opt("db");
  if (!dir) throw new Error("--db <pglite dir> is required");
  const window = opt("window", "")!;
  if (!/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(window)) throw new Error("--window YYYY-MM-DD..YYYY-MM-DD is required");
  const maxEntries = num("max-entries", 500);
  const maxRuns = num("max-runs", 3000);
  const perWorkflow = num("per-workflow", 5);
  const gh = github({ token, searchGapMs: num("search-gap-ms", 3000), maxRequests: num("max-requests", 20000) });
  const { x, close } = await open(dir);
  const t0 = Date.now();
  const tally: Record<string, number> = {};
  const add = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
  const workflows: { runsInWindow: number; processed: number; entries: number }[] = [];
  let runsProcessed = 0;
  let written = 0;
  let stopped: string | null = null;
  let frameInfo: { org: number; person: number; source: string } = { org: 0, person: 0, source: "" };
  const seedFile = opt("seed-file");
  try {
    let wfs: Workflow[];
    if (seedFile) {
      wfs = [];
      for (const line of readFileSync(seedFile, "utf8").split("\n").map((l) => l.trim()).filter(Boolean)) {
        const [full, path] = line.split(/\s+/);
        const r = await gh.json<any>(`/repos/${full}`);
        if (!r.body) continue;
        if (r.body.owner.type !== "Organization") {
          add("refused: person-owned repository");
          continue;
        }
        wfs.push({ owner: r.body.owner.login, repo: r.body.name, repoId: r.body.id, ownerType: "Organization", path: path! });
      }
      frameInfo = { org: wfs.length, person: tally["refused: person-owned repository"] ?? 0, source: "seed file" };
    } else {
      const f = await frame(gh);
      frameInfo = { org: f.org.length, person: f.person, source: "code search" };
      wfs = f.org;
    }
    wfs.sort((a, b) => a.repoId - b.repoId || a.path.localeCompare(b.path));
    for (const wf of shuffle(wfs, "263:public-source:workflows")) {
      if (written >= maxEntries || runsProcessed >= maxRuns) break;
      const file = wf.path.split("/").pop()!;
      const lr = await gh.json<{ total_count: number; workflow_runs: any[] }>(
        `/repos/${wf.owner}/${wf.repo}/actions/workflows/${encodeURIComponent(file)}/runs?created=${window}&status=completed&per_page=100`,
      );
      if (!lr.body) {
        add("workflow runs not readable");
        continue;
      }
      const stat = { runsInWindow: lr.body.total_count, processed: 0, entries: 0 };
      workflows.push(stat);
      if (!lr.body.workflow_runs.length) continue;
      const runs = shuffle(
        lr.body.workflow_runs.sort((a, b) => a.id - b.id),
        `263:public-source:runs:${wf.repoId}:${wf.path}`,
      ).slice(0, perWorkflow);
      const results = await Promise.all(
        runs.map(async (run) => {
          if (await isTombstoned(x, entryIdOf(run.id))) return "refused: removed on request (tombstone)";
          const b = buildEntry(await observeRun(gh, wf, run));
          if (!b.ok) return `refused: ${b.refused}: ${b.reason.split(";")[0]}`;
          const put = await putEntry(x, b.entry);
          return put === "written" ? "entry written" : put === "unchanged" ? "entry already stored" : "refused: removed on request (tombstone)";
        }),
      );
      for (const r of results) {
        add(r);
        runsProcessed++;
        stat.processed++;
        if (r === "entry written") {
          written++;
          stat.entries++;
        }
      }
    }
  } catch (e) {
    if (e instanceof SecondaryLimit || e instanceof RequestCap) stopped = e.message;
    else throw e;
  }
  const seconds = (Date.now() - t0) / 1000;
  const stored = await counts(x);
  await close();
  const report = {
    window,
    frame: frameInfo,
    caps: { maxEntries, maxRuns, perWorkflow, maxRequests: num("max-requests", 20000), concurrent: 4, searchGapMs: num("search-gap-ms", 3000) },
    stopped,
    seconds,
    runsProcessed,
    entriesWritten: written,
    stored,
    verdicts: Object.fromEntries(Object.entries(tally).sort((a, b) => b[1] - a[1])),
    workflowsListed: workflows.length,
    workflowRuns: workflows,
    cost: gh.cost,
  };
  const out = opt("report");
  if (out) writeFileSync(out, JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ ...report, workflowRuns: undefined }, null, 1));
}

async function main() {
  const dir = opt("db");
  if (cmd === "ingest") return ingest();
  if (!dir) throw new Error("--db <pglite dir> is required");
  const { x, close } = await open(dir);
  try {
    if (cmd === "remove") console.log(JSON.stringify(await removeEntry(x, argv[1]!)));
    else if (cmd === "show") {
      const s = await entryById(x, argv[1]!);
      console.log(s ? visitorText(JSON.parse(s.body) as PublicSourceEntry, s.sourceStatus) : "no such entry");
    } else if (cmd === "recheck") {
      const token = process.env.GITHUB_TOKEN;
      if (!token) throw new Error("GITHUB_TOKEN is not set");
      const gh = github({ token });
      const rows = await x("select id, body from public.nablaz_public_source_entries");
      let gone = 0;
      for (const r of rows) {
        const e = JSON.parse(String(r.body)) as PublicSourceEntry;
        const g = await sourceGone(gh, e);
        if (g) gone++;
        await setSourceStatus(x, e.id, g, new Date().toISOString());
      }
      console.log(JSON.stringify({ checked: rows.length, gone, cost: gh.cost }));
    } else throw new Error("commands: ingest | remove <id> | recheck | show <id>");
  } finally {
    await close();
  }
}

await main();
