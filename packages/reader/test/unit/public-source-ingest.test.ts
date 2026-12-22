// The hand-run public-source ingester (scripts/public-source/) against a GitHub made up here: its own credential, what
// one run reads, its caps, what it keeps of an answer, and what a removal leaves. No request leaves the test.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSON, entryIdOf, jcs, sha256Hex, type PublicSourceEntry } from "../../src/api/public-source";
import type { Exec } from "../../src/api/public-source-store";
import { CREDENTIAL_ENV, credential } from "../../scripts/public-source/credential";
import { github } from "../../scripts/public-source/github";
import { DEFAULTS, SAMPLE_RUNS, cap, ingestRun, recheck, windowDays, type Options } from "../../scripts/public-source/run";
import { migrate, remove, type Removal } from "../../scripts/public-source/store-write";

const WINDOW = "2026-12-14..2026-12-20";
const NEXT = "2026-12-21..2026-12-27";
// What must never be kept: each sits in an answer below, in a field no entry stores.
const TEXT = "SECRET-OUTPUT-TEXT";
const PERSON_LOGIN = "some-person-login";
const LOCK_TEXT = "SECRET-PROMPT-TEXT";
const EXTRA = "SECRET-EXTRA-FIELD";
const RAW = [TEXT, PERSON_LOGIN, LOCK_TEXT, EXTRA];

type Wf = { repoId: number; name: string; runs: number; writes: boolean; owner?: string; ownerType?: string; codeSearchOwnerType?: string; private?: boolean; ownerId?: number; file?: string; first?: number; was?: string };
const LOCK = [`# gh-aw-metadata: {"agent_id":"copilot","compiler_version":"v1"}`, `name: ${LOCK_TEXT}`, "jobs:", "  agent:", "    permissions:", "      contents: read", ""].join("\n");
const person = { login: PERSON_LOGIN, type: "User", email: EXTRA };

/**
 * A GitHub holding these workflows: every request it gets is kept in `paths`. Run ids are repoId * 1000 + n, from `first`;
 * a repository with two workflows lists each by its file. `was`: an owner's earlier name, which GitHub still answers to.
 */
function fakeGitHub(wfs: Wf[], over: (path: string) => Response | null = () => null) {
  const paths: string[] = [];
  const fileOf = (w: Wf) => `.github/workflows/${w.file ?? "w.lock.yml"}`;
  const full = (w: Wf) => `${w.owner ?? "an-org"}/${w.name}`;
  const runOf = (w: Wf, n: number) => ({
    id: w.repoId * 1000 + n,
    html_url: `https://github.com/${full(w)}/actions/runs/${w.repoId * 1000 + n}`,
    event: "issues", conclusion: "success", head_sha: "c".repeat(40), path: `${fileOf(w)}@refs/heads/main`,
    created_at: "2026-12-15T00:00:00Z", run_started_at: "2026-12-15T00:00:00Z", updated_at: "2026-12-15T00:10:00Z",
    triggering_actor: person, head_commit: { message: EXTRA, author: person }, display_title: EXTRA,
    repository: { id: w.repoId, name: w.name, private: w.private ?? false, owner: { login: w.owner ?? "an-org", id: w.ownerId ?? 77, type: w.ownerType ?? "Organization" }, description: EXTRA },
  });
  const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  const f = (async (url: string) => {
    const u = new URL(url);
    const p = u.pathname;
    paths.push(p + u.search);
    const o = over(p + u.search);
    if (o) return o;
    if (p === "/search/code") {
      const items = wfs.map((w) => ({ path: fileOf(w), repository: { id: w.repoId, name: w.name, fork: false, owner: { login: w.owner ?? "an-org", id: w.ownerId ?? 77, type: w.codeSearchOwnerType ?? w.ownerType ?? "Organization" } }, text_matches: EXTRA }));
      return j({ total_count: items.length, items: u.searchParams.get("per_page") === "1" ? items.slice(0, 1) : items });
    }
    const w = wfs.find((x) => [full(x), `${x.was}/${x.name}`].some((n) => p.startsWith(`/repos/${n}/`)) && (!p.includes("/actions/workflows/") || p.includes(`/${x.file ?? "w.lock.yml"}/`)));
    if (p === "/search/issues") {
      const id = Number(/ (\d+) /.exec(u.searchParams.get("q")!)![1]);
      const by = wfs.find((x) => x.repoId === Math.floor(id / 1000))!;
      if (!by.writes) return j({ total_count: 0, items: [] });
      return j({ items: [
        { id: id + 5, number: id, created_at: "2026-12-15T00:05:00Z", html_url: `https://github.com/${full(by)}/issues/${id}`, title: EXTRA, user: { login: "an-agent[bot]", type: "Bot" }, body: `${TEXT} https://github.com/${full(by)}/actions/runs/${id}` },
        { id: id + 6, number: 7, created_at: "2026-01-01T00:00:00Z", html_url: "https://github.com/x", title: EXTRA, user: person, body: TEXT },
      ] });
    }
    if (!w) return new Response(TEXT, { status: 404 });
    if (p.endsWith("/runs")) {
      const page = Number(u.searchParams.get("page"));
      const all = Array.from({ length: w.runs }, (_, n) => runOf(w, (w.first ?? 0) + n));
      return j({ total_count: w.runs, workflow_runs: all.slice((page - 1) * 100, page * 100) });
    }
    if (p.includes("/contents/")) return new Response(LOCK, { status: 200 });
    if (p.endsWith("/comments")) return j([{ id: 1, html_url: "https://github.com/x", user: person, body: `${TEXT} no link` }]);
    return j({ id: EXTRA });
  }) as unknown as typeof fetch;
  return { f, paths, reads: (w: string) => paths.filter((p) => p.startsWith(`/repos/an-org/${w}/`)) };
}

let pg: PGlite;
let x: Exec;
beforeEach(async () => {
  pg = new PGlite();
  x = async (t, p) => (await pg.query(t, p as unknown[])).rows as Record<string, unknown>[];
  await migrate(x);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await pg.close();
});
const OPTS: Options = { window: WINDOW, maxEntries: DEFAULTS.maxEntries, maxRuns: DEFAULTS.maxRuns, sample: 0 };
const seed = (...names: string[]) => names.map((n) => ({ repository: `an-org/${n}`, path: ".github/workflows/w.lock.yml" }));
const client = (g: { f: typeof fetch }, maxRequests?: number) => github({ token: "t", searchGapMs: 0, codeGapMs: 0, maxRequests, fetch: g.f });
/** A seed file's repository lookups, which the made-up GitHub answers from the workflow itself. */
const lookups = (wfs: Wf[]) => (p: string) => {
  const w = wfs.find((y) => p === `/repos/${y.owner ?? "an-org"}/${y.name}`);
  return w ? new Response(JSON.stringify({ id: w.repoId, name: w.name, private: w.private ?? false, owner: { login: w.owner ?? "an-org", id: w.ownerId ?? 77, type: w.ownerType ?? "Organization" }, description: EXTRA })) : null;
};
const stored = async () => (await x("select id, body from public.nablaz_public_source_entries order by id")).map((r) => ({ id: String(r.id), entry: JSON.parse(String(r.body)) as PublicSourceEntry }));

describe("the credential", () => {
  it("comes from the ingester's own setting, and never from another", () => {
    expect(credential({ [CREDENTIAL_ENV]: "own", GITHUB_TOKEN: "a", GH_TOKEN: "b" })).toBe("own");
    for (const env of [{}, { [CREDENTIAL_ENV]: "" }, { [CREDENTIAL_ENV]: " " }, { GITHUB_TOKEN: "a" }, { GH_TOKEN: "b" }]) expect(() => credential(env)).toThrow(`${CREDENTIAL_ENV} is not set`);
    for (const k of ["GITHUB_TOKEN", "GH_TOKEN"]) expect(() => credential({ [CREDENTIAL_ENV]: "same-value", [k]: "same-value" })).toThrow(`same value as ${k}`);
  });
  it("without it the command refuses to start, before it opens a database, and prints no token", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ps-"));
    const db = path.join(dir, "db");
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const run = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, ["--experimental-strip-types", "scripts/public-source/ingest.ts", ...args, "--db", db], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH!, ...env } });
    try {
      for (const args of [["ingest", "--window", WINDOW], ["recheck"]]) {
        const r = run(args, { GITHUB_TOKEN: "an-engineers-token", GH_TOKEN: "an-engineers-token" });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`${CREDENTIAL_ENV} is not set`);
        expect(r.stdout + r.stderr).not.toContain("an-engineers-token");
      }
      // With it, the limits are next: still nothing opened.
      const long = run(["ingest", "--window", "2026-12-01..2026-12-08"], { [CREDENTIAL_ENV]: "own-token" });
      expect(long.stderr).toContain("one run covers at most 7");
      const uncapped = run(["ingest", "--window", WINDOW, "--max-entries", "all"], { [CREDENTIAL_ENV]: "own-token" });
      expect(uncapped.stderr).toContain("--max-entries must be a whole number");
      expect(long.stdout + long.stderr + uncapped.stdout + uncapped.stderr).not.toContain("own-token");
      expect(existsSync(db)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
  it("refused by GitHub: the run stops at the first answer", async () => {
    const g = fakeGitHub([], () => new Response("{}", { status: 401 }));
    const r = await ingestRun({ ...OPTS, sample: 5 }, { gh: client(g), x });
    expect(r.stopped).toContain("refused the credential");
    expect(g.paths).toHaveLength(1);
  });
});

describe("the caps", () => {
  it("one run covers at most one week", async () => {
    expect(windowDays(WINDOW)).toBe(7);
    expect(windowDays("2026-12-20..2026-12-20")).toBe(1);
    for (const w of ["2026-12-13..2026-12-20", "2026-01-01..2026-12-31"]) expect(() => windowDays(w)).toThrow("at most 7");
    for (const w of ["", "2026-12-20..2026-12-14", "2026-12-20", "2026-13-01..2026-13-02", "2026-02-30..2026-03-01"]) expect(() => windowDays(w)).toThrow("must be");
    const g = fakeGitHub([]);
    await expect(ingestRun({ ...OPTS, window: "2026-12-13..2026-12-20" }, { gh: client(g), x })).rejects.toThrow("at most 7");
    expect(g.paths).toEqual([]);
  });
  it("stops at the entry count, exactly: 5,400 unless told", async () => {
    expect(DEFAULTS.maxEntries).toBe(5400);
    for (const bad of ["", "all", "1.5", "0", "-1", NaN]) expect(() => cap("max-entries", bad)).toThrow("whole number");
    const wfs = [{ repoId: 1, name: "one", runs: 7, writes: true }, { repoId: 2, name: "two", runs: 7, writes: true }];
    const g = fakeGitHub(wfs, lookups(wfs));
    const r = await ingestRun({ ...OPTS, maxEntries: 6, seeds: seed("one", "two") }, { gh: client(g), x });
    expect(r).toMatchObject({ entriesWritten: 6, stopped: "entry cap 6 reached" });
    expect(await stored()).toHaveLength(6);
    // The second workflow is not even listed.
    expect(g.paths.filter((p) => p.includes("/actions/workflows/"))).toHaveLength(1);
  });
  it("stops at the run count and at the request count, exactly", async () => {
    const wfs = [{ repoId: 1, name: "one", runs: 30, writes: true }];
    const runs = await ingestRun({ ...OPTS, maxRuns: 6, seeds: seed("one") }, { gh: client(fakeGitHub(wfs, lookups(wfs))), x });
    expect(runs).toMatchObject({ runsProcessed: 6, stopped: "run cap 6 reached" });
    // Whatever the cap, with four requests in flight: never one more is sent.
    for (let most = 3; most <= 14; most++) {
      await x("delete from public.nablaz_public_source_entries");
      const g = fakeGitHub(wfs, lookups(wfs));
      const requests = await ingestRun({ ...OPTS, seeds: seed("one") }, { gh: client(g, most), x });
      expect(requests.stopped).toContain(`request cap ${most} reached`);
      expect(g.paths).toHaveLength(most);
    }
    // Searches waiting for their turn count too: four asked at once under a cap of two send two.
    const g = fakeGitHub(wfs);
    const paced = github({ token: "t", searchGapMs: 20, maxRequests: 2, fetch: g.f });
    const four = await Promise.allSettled([1000, 1001, 1002, 1003].map((id) => paced.read(`/search/issues?q=${encodeURIComponent(`repo:an-org/one ${id} (is:issue OR is:pr)`)}`, () => null)));
    expect(four.map((r) => r.status).sort()).toEqual(["fulfilled", "fulfilled", "rejected", "rejected"]);
    expect(g.paths).toHaveLength(2);
  });
});

describe("what one run reads", () => {
  const wfs: Wf[] = [
    { repoId: 1, name: "writer", runs: 130, writes: true },
    ...Array.from({ length: 20 }, (_, i) => ({ repoId: 10 + i, name: `silent-${i}`, runs: 9, writes: false })),
  ];
  it("every run of a workflow known to write, and none of the others with no sample", async () => {
    const g = fakeGitHub(wfs, lookups(wfs));
    const r = await ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: client(g), x });
    expect(r).toMatchObject({ entriesWritten: 130, runsProcessed: 130, stopped: null, frame: { writers: 1, sampled: 0 } });
    expect(g.paths.some((p) => p.includes("silent") || p.startsWith("/search/code"))).toBe(false);
  });
  it("a fixed sample of the others, at most five runs each, another draw each week; a find is read in full from then on", async () => {
    const all = [...wfs.slice(1), { repoId: 1, name: "writer", runs: 12, writes: true }];
    const touched = (g: { paths: string[] }) => new Set(g.paths.flatMap((p) => /\/repos\/an-org\/([^/]+)\/actions\/workflows/.exec(p)?.[1] ?? []));
    const a = fakeGitHub(all);
    const ra = await ingestRun({ ...OPTS, sample: 6 }, { gh: client(a), x });
    expect(ra.frame).toMatchObject({ org: 21, sampled: 6 });
    expect(touched(a).size).toBe(6);
    for (const w of ra.workflowRuns.filter((w) => w.group === "sample")) expect(w.processed).toBe(SAMPLE_RUNS);
    // The draw is the week's: the same week draws the same workflows, the next week others, from the same 20 silent ones.
    const draw = async (window: string) => {
      const g = fakeGitHub(wfs.slice(1));
      await ingestRun({ ...OPTS, window, sample: 6 }, { gh: client(g), x });
      return [...touched(g)].filter((n) => n !== "writer").sort();
    };
    expect(await draw(WINDOW)).toEqual(await draw(WINDOW));
    expect(await draw(NEXT)).not.toEqual(await draw(WINDOW));
    // A sample of everything finds the writer; its other runs of the week are read in the same run.
    const c = fakeGitHub(all);
    const rc = await ingestRun({ ...OPTS, sample: 21 }, { gh: client(c), x });
    expect(rc.frame.writers).toBe(1);
    expect((await stored()).map((s) => s.id)).toEqual(Array.from({ length: 12 }, (_, n) => entryIdOf(1000 + n)));
    // And with no sample at all the store itself now names it; what is stored is not read again.
    const d = fakeGitHub(all);
    const rd = await ingestRun({ ...OPTS, sample: 0 }, { gh: client(d), x });
    expect(rd).toMatchObject({ frame: { writers: 1 }, verdicts: { "entry already stored": 12 } });
    expect(d.paths).toHaveLength(1);
  });
  it("drops a repository that is a person's, or is not public, on the run's own answer, and reads nothing more of it", async () => {
    const moved: Wf[] = [
      { repoId: 1, name: "now-a-persons", runs: 3, writes: true, ownerType: "User", codeSearchOwnerType: "Organization" },
      { repoId: 2, name: "now-private", runs: 3, writes: true, private: true },
    ];
    const g = fakeGitHub(moved);
    const r = await ingestRun({ ...OPTS, sample: 5 }, { gh: client(g), x });
    expect(r.verdicts).toEqual({ "refused: person-owned repository": 3, "refused: not a public repository": 3 });
    expect(g.paths.filter((p) => !p.startsWith("/search/code"))).toHaveLength(2);
    expect(await stored()).toEqual([]);
  });
});

describe("what is kept of an answer", () => {
  it("only an entry's own fields: no text, no person's login, no other field, in the store, the report or the log", async () => {
    const wfs = [{ repoId: 1, name: "writer", runs: 3, writes: true }];
    const said: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, k).mockImplementation((...a) => void said.push(a.map(String).join(" ")));
    for (const s of ["stdout", "stderr"] as const) vi.spyOn(process[s], "write").mockImplementation((a) => (said.push(String(a)), true));
    const g = fakeGitHub(wfs, lookups(wfs));
    const r = await ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: client(g), x });
    vi.restoreAllMocks();
    expect(r.entriesWritten).toBe(3);
    expect(said).toEqual([]);
    const rows = await x("select * from public.nablaz_public_source_entries");
    for (const raw of RAW) {
      expect(JSON.stringify(rows), raw).not.toContain(raw);
      expect(JSON.stringify(r), raw).not.toContain(raw);
    }
    // The entry is still whole: the fingerprints are of the very text that was dropped, and the person is a class.
    const e = (await stored())[0]!.entry;
    expect(e.source.workflowRevision.sha256).toBe(sha256Hex(LOCK));
    expect(e.freeze.outputs).toEqual([{ url: "https://github.com/an-org/writer/issues/1000", sha256: sha256Hex(`${TEXT} https://github.com/an-org/writer/actions/runs/1000`) }]);
    expect(e.facts.requestedBy.value).toEqual({ class: PERSON, event: "issues" });
    expect(jcs(e)).not.toMatch(/person, not named/);
  });
  it("what the reader hands on is what was picked; an answer that cannot be read is named by its path alone", async () => {
    const wfs = [{ repoId: 1, name: "writer", runs: 1, writes: true }];
    const handed: string[] = [];
    const gh = client(fakeGitHub(wfs, lookups(wfs)));
    const spy: typeof gh = { cost: gh.cost, read: async (p, pick, o) => { const r = await gh.read(p, pick, o); handed.push(JSON.stringify(r)); return r; } };
    await ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: spy, x });
    expect(handed.length).toBeGreaterThan(4);
    for (const raw of RAW) expect(handed.join("\n"), raw).not.toContain(raw);
    const broken = client(fakeGitHub(wfs, (p) => (p.startsWith("/repos/an-org/writer?") || p === "/repos/an-org/writer" ? new Response(`<${TEXT}>`, { status: 200 }) : null)));
    const err = await ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: broken, x }).catch((e: Error) => e);
    expect(String((err as Error).stack)).toContain("not JSON on /repos/an-org/writer");
    expect(String((err as Error).stack)).not.toContain("SECRET");
  });
  it("no module of the ingester but its command line writes a file or a log, and that one writes the report", () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/public-source");
    const writes = readdirSync(dir).flatMap((f) => readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => /writeFile|appendFile|createWriteStream|console\.|process\.std/.test(l) && !l.startsWith("import")).map((l) => `${f}: ${l.trim()}`));
    expect(writes.filter((l) => !/^(ingest|fixtures)\.ts: /.test(l))).toEqual([]);
    expect(writes.filter((l) => l.startsWith("ingest.ts: ") && l.includes("writeFile"))).toEqual(["ingest.ts: if (out) writeFileSync(out, JSON.stringify(report, null, 1));"]);
  });
});

describe("removal", () => {
  it("a removed entry is not listed again, and only its fingerprint and the date are kept", async () => {
    const wfs = [{ repoId: 1, name: "writer", runs: 3, writes: true }];
    const run = () => ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: client(fakeGitHub(wfs, lookups(wfs))), x });
    await run();
    await remove(x, { scope: "run", run: entryIdOf(1001) });
    const again = await run();
    expect(again.verdicts).toEqual({ "entry already stored": 2, "refused: removed": 1 });
    expect((await stored()).map((s) => s.id)).toEqual([entryIdOf(1000), entryIdOf(1002)]);
    expect((await x("select * from public.nablaz_public_source_tombstones")).map((r) => Object.keys(r).sort())).toEqual([["key", "removed_at"]]);
  });
});

describe("removal by scope", () => {
  const FILE = (f: string) => `.github/workflows/${f}`;
  // An organization with a repository of two workflows and one more repository; another organization beside it.
  const world = (week: number, name = "an-org"): Wf[] => [
    { repoId: 1, name: "a", file: "one.lock.yml", runs: 2, writes: true, owner: name, first: week * 100 },
    { repoId: 1, name: "a", file: "two.lock.yml", runs: 2, writes: true, owner: name, first: week * 100 + 50 },
    { repoId: 2, name: "b", runs: 2, writes: true, owner: name, first: week * 100 },
    { repoId: 3, name: "c", runs: 2, writes: true, owner: "org-beside", ownerId: 78, first: week * 100 },
  ];
  const cases: { removal: Removal; keeps: number[]; notAsked: (p: string) => boolean }[] = [
    { removal: { scope: "workflow", repository: "an-org/a", path: FILE("one.lock.yml") }, keeps: [1050, 1051, 2000, 2001, 3000, 3001], notAsked: (p) => p.includes("one.lock.yml") },
    { removal: { scope: "repository", repository: "an-org/a" }, keeps: [2000, 2001, 3000, 3001], notAsked: (p) => /^\/repos\/[^/]+\/a(\/|$)/.test(p) },
    { removal: { scope: "organization", organization: "an-org" }, keeps: [3000, 3001], notAsked: (p) => /^\/repos\/(an-org|renamed-org)\//.test(p) },
  ];
  const ids = async () => (await stored()).map((s) => s.entry.run.id).sort((a, b) => a - b);
  for (const { removal, keeps, notAsked } of cases)
    it(`a removed ${removal.scope} is never listed again: not its later runs, not by the sample, not from a seed, not under a new name`, async () => {
      const first = fakeGitHub(world(0));
      await ingestRun({ ...OPTS, sample: 4 }, { gh: client(first), x });
      expect(await ids()).toHaveLength(8);
      await remove(x, removal);
      expect(await ids()).toEqual(keeps);
      // A week later there are new runs everywhere: known writers, the sample and a seed file all name the removed scope.
      const later = keeps.map((n) => n + 100);
      const g = fakeGitHub(world(1), lookups(world(1)));
      const r = await ingestRun({ ...OPTS, window: NEXT, sample: 4, seeds: [{ repository: "an-org/a", path: FILE("one.lock.yml") }] }, { gh: client(g), x });
      expect(await ids()).toEqual([...keeps, ...later].sort((a, b) => a - b));
      expect(r.verdicts["refused: removed"]).toBeGreaterThan(0);
      expect(g.paths.filter(notAsked)).toEqual([]); // not even asked for
      // Another week, and the organization has a new name: the ids still say what it is.
      const n = fakeGitHub(world(2, "renamed-org").map((w) => (w.owner === "renamed-org" ? { ...w, was: "an-org" } : w)));
      await ingestRun({ ...OPTS, sample: 4 }, { gh: client(n), x });
      expect(n.paths.filter(notAsked)).toEqual([]);
      expect(await ids()).toEqual([...keeps, ...later, ...keeps.map((k) => k + 200)].sort((a, b) => a - b));
    });
  it("the command line removes each scope, and says how many entries went", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ps-"));
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const run = (...args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", "scripts/public-source/ingest.ts", "remove", ...args, "--db", path.join(dir, "db")], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH! } });
    try {
      for (const args of [["run", "gh-aw-run-1"], ["workflow", "an-org/a", FILE("one.lock.yml")], ["repository", "an-org/a", "--id", "5"], ["organization", "an-org"]]) {
        const r = run(...args);
        expect(r.stderr.replace(/.*ExperimentalWarning.*|\(Use .node --trace-warnings.*/g, "").trim()).toBe("");
        expect(JSON.parse(r.stdout)).toEqual({ scope: args[0], entriesRemoved: 0 });
      }
      expect(run("gh-aw-run-1").stderr).toContain("remove run | workflow | repository | organization <what>");
      expect(run("workflow", "an-org/a").status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});

describe("the later check", () => {
  it("marks an entry whose run answers 404, by status alone", async () => {
    const wfs = [{ repoId: 1, name: "writer", runs: 2, writes: true }];
    await ingestRun({ ...OPTS, seeds: seed("writer") }, { gh: client(fakeGitHub(wfs, lookups(wfs))), x });
    const g = fakeGitHub(wfs, (p) => (p.endsWith("/actions/runs/1001") ? new Response(TEXT, { status: 404 }) : null));
    expect(await recheck({ gh: client(g), x })).toMatchObject({ checked: 2, gone: 1 });
    expect((await x("select id from public.nablaz_public_source_entries where source_status <> 'available'")).map((r) => r.id)).toEqual([entryIdOf(1001)]);
  });
});
