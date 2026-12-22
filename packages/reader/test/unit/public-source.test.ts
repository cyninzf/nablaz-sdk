// Public-source entries (src/api/public-source*.ts, scripts/public-source/store-write.ts). Fixtures: the measure's full gh-aw runs
// (test/fixtures/s263-public-source-gh-aw.json, scripts/public-source/fixtures.ts): ids, public URLs, facts and
// fingerprints; persons reduced to a class; no output text.

import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  ASKED_BY_WORKFLOW,
  FACTS_NOTE,
  GH_AW_LABEL,
  INDEPENDENCE,
  MATCHED,
  MERGED_BY_PERSON,
  MERGED_THROUGH_AGENT,
  NOT_OWNER_SIGNED,
  PERSON,
  PERSON_ACCOUNT,
  PUBLIC_SOURCE_ENV,
  REMOVAL_CONTACT,
  SOURCE_GONE,
  buildEntry,
  jcs,
  parseLock,
  publicSourceEnabled,
  readView,
  sha256Hex,
  visitorText,
  type PublicSourceEntry,
  type RunObs,
} from "../../src/api/public-source";
import { counts, entriesOf, entryById, type Exec } from "../../src/api/public-source-store";
import { PUBLIC_SOURCE_DDL, SCOPES, fingerprints, migrate, placeOf, putEntry, remove, removedScope, setSourceStatus, type Removal, type Scope } from "../../scripts/public-source/store-write";
import { feedPublicSource, publicSourceCounter, publicSourceRead } from "../../src/api/public-source-routes";

const fx = JSON.parse(readFileSync(new URL("../fixtures/s263-public-source-gh-aw.json", import.meta.url), "utf8")) as {
  personOwnedFull: number;
  missing: number[];
  org: RunObs[];
};

async function store(): Promise<{ x: Exec; pg: PGlite }> {
  const pg = new PGlite();
  const x: Exec = async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[];
  await migrate(x);
  return { x, pg };
}
const on = () => true;
const off = () => false;
const built = (o: RunObs): PublicSourceEntry => {
  const b = buildEntry(o);
  if (!b.ok) throw new Error(`run ${o.run.id} refused: ${b.reason}`);
  return b.entry;
};
/** A person's login never in an entry: every account in the fixtures that is a person reads "(person, not named)". */
const PERSON_PLACEHOLDER = PERSON_ACCOUNT.login;

describe("the flag", () => {
  it("is off unless NABLAZ_PUBLIC_SOURCE is exactly on", () => {
    expect(PUBLIC_SOURCE_ENV).toBe("NABLAZ_PUBLIC_SOURCE");
    expect(publicSourceEnabled({})).toBe(false);
    for (const v of ["1", "true", "ON", "yes", ""]) expect(publicSourceEnabled({ NABLAZ_PUBLIC_SOURCE: v })).toBe(false);
    expect(publicSourceEnabled({ NABLAZ_PUBLIC_SOURCE: "on" })).toBe(true);
  });
  it("off: there is no read (null: the route passes the request on) and no statement; /feed and /count carry nothing", async () => {
    let calls = 0;
    const exec: Exec = async () => {
      calls++;
      return [];
    };
    expect(await publicSourceRead({ enabled: off, exec }, "github", {})).toBeNull();
    expect(await feedPublicSource({ enabled: off, exec }, 20)).toBeUndefined();
    const c = publicSourceCounter({ enabled: off, exec });
    await c.refresh();
    expect(c.snapshot()).toBeNull();
    expect(calls).toBe(0);
  });
});

describe("the measure's full runs (fixtures)", () => {
  it("covers the measure: 59 organization-owned full runs observed again, 104 person-owned counted", () => {
    expect(fx.org.length + fx.missing.length).toBe(59);
    expect(fx.personOwnedFull).toBe(104);
  });
  it("keeps no person's login and no output text in the fixtures", () => {
    const s = JSON.stringify(fx.org);
    for (const o of fx.org) {
      for (const a of [o.run.triggeringActor, ...(o.outputs ?? []).map((x) => x.author), o.pr?.mergedBy ?? null])
        if (a && a.type === "User") expect(a.login).toBe(PERSON_PLACEHOLDER);
      expect(o.lock && "text" in o.lock).toBe(false);
    }
    expect(s).not.toMatch(/"body"\s*:/);
  });
  it("every organization-owned full run still observable builds a full entry, labelled and not owner-signed", () => {
    const outcomes: Record<string, number> = {};
    let entries = 0;
    for (const o of fx.org) {
      const b = buildEntry(o);
      if (!b.ok) {
        outcomes[b.reason] = (outcomes[b.reason] ?? 0) + 1;
        continue;
      }
      entries++;
      const e = b.entry;
      expect(e.label).toBe(GH_AW_LABEL);
      expect(e.ownerSigned).toBe(false);
      expect(e.ownerSignedNote).toBe(NOT_OWNER_SIGNED);
      expect(e.id).toBe(`gh-aw-run-${o.run.id}`);
      for (const f of [e.facts.requestedBy, e.facts.agent, e.facts.permission, ...e.facts.actions, e.facts.outcome]) {
        expect(f.evidence).toBe(MATCHED);
        expect(f.cite).toMatch(/^https:\/\/github\.com\//);
      }
      expect(e.facts.permission.value.shape).toBe("published permission");
      expect(e.freeze.lockFile.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(e.freeze.outputs.length).toBe(e.facts.actions.length);
      expect(JSON.stringify(e)).not.toContain("merged by the agent itself");
    }
    // The measure read these 59 as full in Dec; a re-observation can lose an output (deleted, edited) — counted, not hidden.
    expect(entries).toBeGreaterThanOrEqual(Math.floor(fx.org.length * 0.9));
  });
  it("refuses each distinct person-owned full run of the committed rows for its owner alone", () => {
    // The rows keep no id of a person-owned run, only how each answer was read, so the 104 rows hold 12 distinct ones.
    // Each becomes a run of its own event and outcome kind: an entry when an organization owns the repository, else refused.
    type Row = { ownerClass: string } & Record<"a" | "b" | "c" | "d" | "e", { status: string; how: string }>;
    const rows = JSON.parse(readFileSync(new URL("../../../../docs/measurements/s263-public-source/rows-gh-aw.json", import.meta.url), "utf8")) as Row[];
    const person = rows.filter((r) => r.ownerClass !== "org" && (["a", "b", "c", "d", "e"] as const).every((k) => r[k].status === "read"));
    expect(person).toHaveLength(fx.personOwnedFull);
    const distinct = [...new Map(person.map((r) => [JSON.stringify(r), r])).values()];
    expect(distinct).toHaveLength(12);
    const full = fx.org.filter((o) => buildEntry(o).ok);
    const withPr = full.find((o) => o.pr)!;
    const noPr = full.find((o) => !(o.outputs ?? []).some((y) => y.kind === "pull request opened"))!;
    const seen = new Set<string>();
    for (const r of distinct) {
      const event = r.a.how.startsWith("scheduled run") ? "schedule" : /\((\w+)\)$/.exec(r.a.how)![1]!;
      const pr = r.e.how === MATCHED;
      const t = pr ? withPr : noPr;
      const o: RunObs = { ...t, run: { ...t.run, event, triggeringActor: PERSON_ACCOUNT } };
      const b = buildEntry(o);
      expect(b.ok, `${event}, organization-owned`).toBe(true);
      if (b.ok) {
        expect(b.entry.run.event).toBe(event);
        expect(b.entry.facts.outcome.value.prNumber === null).toBe(!pr);
      }
      expect(buildEntry({ ...o, repo: { ...o.repo, ownerType: "User" } }), `${event}, person-owned`).toEqual({ ok: false, refused: "person-owned", reason: "person-owned repository: never an entry" });
      seen.add(`${event} ${pr}`);
    }
    expect(seen.size).toBeGreaterThan(5);
  });
  it("writes them all to the store and reads them back byte-for-byte", async () => {
    const { x, pg } = await store();
    const es = fx.org.map(buildEntry).filter((b) => b.ok).map((b) => (b as { entry: PublicSourceEntry }).entry);
    for (const e of es) expect(await putEntry(x, e)).toBe("written");
    for (const e of es) expect(await putEntry(x, e)).toBe("unchanged");
    const n = await counts(x);
    expect(n.entries).toBe(es.length);
    expect(n.actions).toBe(es.reduce((s, e) => s + e.facts.actions.length, 0));
    for (const e of es.slice(0, 10)) {
      const s = (await entryById(x, e.id))!;
      expect(s.body).toBe(jcs(e));
      expect(s.bodySha256).toBe(sha256Hex(jcs(e)));
    }
    await pg.close();
  }, 30_000);
});

describe("who asked, freeze, merge wording", () => {
  const sched = fx.org.find((o) => o.run.event === "schedule" && buildEntry(o).ok);
  it("a scheduled run: asked by the organization through its committed workflow, citing the lock file at the run's commit", () => {
    expect(sched).toBeDefined();
    const e = built(sched!);
    expect(e.facts.requestedBy.value.class).toBe(ASKED_BY_WORKFLOW);
    expect(e.facts.requestedBy.value.login).toBe(sched!.repo.owner);
    expect(e.facts.requestedBy.cite).toBe(sched!.lock!.url);
    expect(e.facts.requestedBy.cite).toContain(`/blob/${sched!.run.headSha}/`);
    // Never the account that last set the schedule, even when GitHub names one.
    const withActor = built({ ...sched!, run: { ...sched!.run, triggeringActor: { login: "someone", type: "User" } } });
    expect(JSON.stringify(withActor)).not.toContain("someone");
    expect(withActor.facts.requestedBy.value.class).toBe(ASKED_BY_WORKFLOW);
  });
  it("a person-triggered run names the class, not the person", () => {
    const o = fx.org.find((x) => x.run.event !== "schedule" && x.run.triggeringActor?.type === "User" && buildEntry(x).ok);
    if (!o) return;
    const e = built({ ...o, run: { ...o.run, triggeringActor: { login: "someone", type: "User" } } });
    expect(e.facts.requestedBy.value.class).toBe(PERSON);
    expect(JSON.stringify(e)).not.toContain("someone");
  });
  it("a person is 'a person's account', with nothing beside it", () => {
    expect(PERSON).toBe("a person's account");
    expect(MERGED_BY_PERSON).toBe("a person's account with merge rights");
    for (const o of fx.org) {
      const b = buildEntry(o);
      if (b.ok) expect(jcs(b.entry)).not.toContain(PERSON_ACCOUNT.login);
    }
  });
  it("says its source, when it was read (UTC), that NablaZ is independent of GitHub, and where to ask for removal", () => {
    for (const o of fx.org) {
      const b = buildEntry({ ...o, readAt: "2026-12-22T01:02:03+02:00" });
      if (!b.ok) continue;
      const e = b.entry;
      expect(e.source).toMatchObject({
        repository: `${o.repo.owner}/${o.repo.name}`,
        run: { id: o.run.id, url: o.run.url },
        workflowRevision: { path: o.run.path, commit: o.run.headSha, url: o.lock!.url, sha256: o.lock!.sha256 },
      });
      expect(e.readAt).toBe("2026-12-21T23:02:03.000Z");
      expect(e).toMatchObject({ note: FACTS_NOTE, independence: INDEPENDENCE, removalContact: REMOVAL_CONTACT });
      for (const s of [FACTS_NOTE, INDEPENDENCE, REMOVAL_CONTACT, o.run.headSha, e.readAt]) expect(visitorText(e)).toContain(s);
    }
    expect(FACTS_NOTE).toBe("Each fact matched on a public source; not signed by the owner");
    expect(INDEPENDENCE).toBe("NablaZ is independent of GitHub and is not endorsed by GitHub");
    expect(REMOVAL_CONTACT).toBe("support@nablaz.io");
  });
  it("freeze at write: ids, URLs and SHA-256 fingerprints with the time read; no content", () => {
    const o = fx.org.find((x) => buildEntry(x).ok)!;
    const e = built(o);
    expect(e.freeze.readAt).toBe(o.readAt);
    expect(e.freeze.lockFile).toEqual({ url: o.lock!.url, sha256: o.lock!.sha256, bytes: o.lock!.bytes });
    expect(e.freeze.outputs).toEqual((o.outputs ?? []).map((x) => ({ url: x.url, sha256: x.bodySha256 })));
  });
  it("a PR merged through the agent's own account reads 'merged through the agent's account'", () => {
    const o = fx.org.find((x) => buildEntry(x).ok && (x.outputs ?? []).some((y) => y.kind === "pull request opened"))!;
    const agent = (o.outputs ?? []).find((y) => y.kind === "pull request opened")!.author!;
    const e = built({ ...o, pr: { ...o.pr!, state: "merged", mergedBy: agent } });
    expect(e.facts.outcome.value.acceptedBy).toBe(MERGED_THROUGH_AGENT);
    const p = built({ ...o, pr: { ...o.pr!, state: "merged", mergedBy: { login: "someone", type: "User" } } });
    expect(p.facts.outcome.value.acceptedBy).toBe(MERGED_BY_PERSON);
    expect(JSON.stringify(p)).not.toContain("someone");
  });
  it("refuses a run with any of (a)-(e) not read (phase 1: full entries only)", () => {
    const o = fx.org.find((x) => buildEntry(x).ok)!;
    expect(buildEntry({ ...o, outputs: [] })).toMatchObject({ ok: false, refused: "not-full" });
    expect(buildEntry({ ...o, lock: null })).toMatchObject({ ok: false, refused: "not-full" });
    expect(buildEntry({ ...o, outputs: (o.outputs ?? []).map((y) => ({ ...y, author: { login: "x", type: "User" } })) })).toMatchObject({ ok: false, refused: "not-full" });
  });
});

describe("the frozen fingerprint", () => {
  it("is stable: the same observation builds the same bytes, and a re-ingest keeps the first write", async () => {
    const o = fx.org.find((x) => buildEntry(x).ok)!;
    expect(jcs(built(o))).toBe(jcs(built(JSON.parse(JSON.stringify(o)) as RunObs)));
    const { x, pg } = await store();
    const first = built(o);
    await putEntry(x, first);
    const later = built({ ...o, readAt: "2027-01-01T00:00:00.000Z", lock: { ...o.lock!, sha256: "0".repeat(64) } });
    expect(await putEntry(x, later)).toBe("unchanged");
    const s = (await entryById(x, first.id))!;
    expect(s.bodySha256).toBe(sha256Hex(jcs(first)));
    expect(readView(s).entry.freeze).toEqual(first.freeze);
    await pg.close();
  });
  it("a run that never reached its agent is refused with that reason", () => {
    const o = fx.org[0]!;
    expect(buildEntry({ ...o, run: { ...o.run, conclusion: "skipped" }, lock: null, outputs: [] })).toEqual({ ok: false, refused: "not-full", reason: "the run never reached its agent (skipped)" });
  });
});

describe("a run whose source is gone", () => {
  it("shows 'source no longer available' and keeps its fingerprints", async () => {
    const { x, pg } = await store();
    const e = built(fx.org.find((o) => buildEntry(o).ok)!);
    await putEntry(x, e);
    await setSourceStatus(x, e.id, true, "2026-12-22T00:00:00.000Z");
    const s = (await entryById(x, e.id))!;
    const v = readView(s);
    expect(v.sourceStatus).toBe(SOURCE_GONE);
    expect(v.sourceStatusNote).toContain("2026-12-22T00:00:00.000Z");
    expect(v.entry.freeze).toEqual(e.freeze);
    expect(v.entrySha256).toBe(sha256Hex(jcs(e)));
    expect(visitorText(v.entry, v.sourceStatus)).toContain(SOURCE_GONE);
    await pg.close();
  });
});

describe("removal", () => {
  it("an entry id in: the entry gone from every read, a tombstone kept with no facts, re-ingest refused", async () => {
    const { x, pg } = await store();
    const e = built(fx.org.find((o) => buildEntry(o).ok)!);
    await putEntry(x, e);
    const d = { enabled: on, exec: x };
    expect((await publicSourceRead(d, e.subject.owner, {}))!.body).toMatchObject({ entries: [{ entry: { id: e.id } }] });
    expect(await remove(x, { scope: "run", run: e.id })).toEqual({ scope: "run", entriesRemoved: 1 });
    expect(await entryById(x, e.id)).toBeNull();
    expect(await entriesOf(x, e.subject.owner, null)).toEqual([]);
    expect((await publicSourceRead(d, e.subject.owner, { entry: e.id }))!.status).toBe(404);
    expect((await feedPublicSource(d, 50))!.items).toEqual([]);
    const tomb = await x("select * from public.nablaz_public_source_tombstones");
    expect(tomb).toHaveLength(1);
    expect(Object.keys(tomb[0]!).sort()).toEqual(["key", "removed_at"]);
    expect(JSON.stringify(tomb)).not.toContain(e.subject.owner);
    expect(JSON.stringify(tomb)).not.toContain(String(e.run.id));
    expect(await removedScope(x, placeOf(e))).toBe("run");
    expect(await putEntry(x, e)).toBe("removed");
    expect(await counts(x)).toEqual({ entries: 0, actions: 0, outcomes: 0 });
    await pg.close();
  });
});

describe("removal by scope", () => {
  // One entry, and the same run moved about: another run of the workflow, another workflow of the repository, another
  // repository of the organization, another organization.
  const base = built(fx.org.find((o) => buildEntry(o).ok)!);
  const at = (n: number, p: { path?: string; repo?: string; repoId?: number; owner?: string; ownerId?: number } = {}): PublicSourceEntry => {
    const e = structuredClone(base);
    e.id = `gh-aw-run-${n}`;
    e.run.id = n;
    e.run.workflowPath = p.path ?? ".github/workflows/one.lock.yml";
    Object.assign(e.subject, { owner: p.owner ?? "Org-A", ownerId: p.ownerId ?? 11, repo: p.repo ?? "Repo-A", repoId: p.repoId ?? 21 });
    return e;
  };
  const two = ".github/workflows/two.lock.yml";
  const world = () => [at(1), at(2), at(3, { path: two }), at(4, { repo: "Repo-B", repoId: 22 }), at(5, { owner: "Org-B", ownerId: 12, repo: "Repo-A", repoId: 23 })];
  const ASKED: Record<Scope, { r: Removal; left: number[]; later: PublicSourceEntry[]; renamed: PublicSourceEntry | null; beside: PublicSourceEntry }> = {
    run: { r: { scope: "run", run: "gh-aw-run-1" }, left: [2, 3, 4, 5], later: [at(1)], renamed: at(1, { owner: "New", repo: "New" }), beside: at(12) },
    workflow: { r: { scope: "workflow", repository: "org-a/repo-a", path: ".github/workflows/one.lock.yml" }, left: [3, 4, 5], later: [at(11)], renamed: at(12, { owner: "New", repo: "New" }), beside: at(13, { path: two }) },
    repository: { r: { scope: "repository", repository: "org-a/repo-a" }, left: [4, 5], later: [at(11), at(12, { path: two })], renamed: at(13, { owner: "Other", ownerId: 99, repo: "New" }), beside: at(14, { repo: "Repo-B", repoId: 22 }) },
    organization: { r: { scope: "organization", organization: "org-a" }, left: [5], later: [at(11), at(12, { path: two }), at(13, { repo: "Repo-C", repoId: 33 })], renamed: at(14, { owner: "New", repo: "Repo-C", repoId: 33 }), beside: at(15, { owner: "Org-B", ownerId: 12, repo: "Repo-A", repoId: 23 }) },
  };
  const ids = async (x: Exec) => (await x("select run_id from public.nablaz_public_source_entries order by run_id")).map((r) => Number(r.run_id));
  for (const scope of SCOPES)
    it(`${scope}: what is inside goes and never comes back, later runs and a new name included; what is beside it stays`, async () => {
      const { r, left, later, renamed, beside } = ASKED[scope];
      const { x, pg } = await store();
      for (const e of world()) await putEntry(x, e);
      expect(await remove(x, r)).toEqual({ scope, entriesRemoved: 5 - left.length });
      expect(await ids(x)).toEqual(left);
      for (const e of [...later, renamed!]) {
        expect(await removedScope(x, placeOf(e)), e.id).toBe(scope);
        expect(await putEntry(x, e), e.id).toBe("removed");
      }
      expect(await ids(x)).toEqual(left);
      expect(await putEntry(x, beside)).toBe("written");
      const kept = await x("select * from public.nablaz_public_source_tombstones");
      expect(kept.map((k) => Object.keys(k).sort())).toEqual(kept.map(() => ["key", "removed_at"]));
      expect(kept.map((k) => k.key)).toEqual(expect.arrayContaining(fingerprints(scope, placeOf(at(1)))));
      await pg.close();
    });
  for (const scope of ["workflow", "repository", "organization"] as const)
    it(`${scope}: asked for before anything of it was listed, or by a name its entries do not hold, it still holds once GitHub gives the id`, async () => {
      const { x, pg } = await store();
      for (const e of world()) await putEntry(x, e);
      const asked: Record<typeof scope, Removal> = {
        workflow: { scope: "workflow", repository: "New-Name/Moved", path: ".github/workflows/one.lock.yml" },
        repository: { scope: "repository", repository: "New-Name/Moved" },
        organization: { scope: "organization", organization: "New-Name" },
      };
      expect(await remove(x, asked[scope])).toEqual({ scope, entriesRemoved: 0 });
      expect(await ids(x)).toHaveLength(5);
      // The next run of it, under the new name, brings the id: refused, and what was stored under the old name goes too.
      expect(await putEntry(x, at(50, { owner: "New-Name", repo: "Moved" }))).toBe("removed");
      expect(await ids(x)).toEqual(ASKED[scope].left);
      expect(await putEntry(x, at(51))).toBe("removed");
      // With GitHub's id given, at once.
      const again = await store();
      for (const e of world()) await putEntry(again.x, e);
      expect(await remove(again.x, { ...asked[scope], id: scope === "organization" ? 11 : 21 } as Removal)).toEqual({ scope, entriesRemoved: 5 - ASKED[scope].left.length });
      await pg.close();
      await again.pg.close();
    });
  it("refuses a request that names nothing it could remove, and leaves everything as it was", async () => {
    const { x, pg } = await store();
    await putEntry(x, at(1));
    const bad: Removal[] = [
      { scope: "run", run: "1" },
      { scope: "organization", organization: "" },
      { scope: "organization", organization: "a/b" },
      { scope: "repository", repository: "org-a" },
      { scope: "workflow", repository: "org-a/repo-a", path: "" },
      { scope: "workflow", repository: "org-a/repo-a", path: "one.lock.yml" },
      { scope: "organization", organization: "org-a", id: 0 },
    ];
    for (const r of bad) await expect(remove(x, r), JSON.stringify(r)).rejects.toThrow(/^(not a|--id)/);
    expect(await ids(x)).toEqual([1]);
    expect(await x("select * from public.nablaz_public_source_tombstones")).toEqual([]);
    await pg.close();
  });
});

describe("reads with the flag on", () => {
  it("/read carries the label on every answer; /feed gives its own block; /count its own population", async () => {
    const { x, pg } = await store();
    const es = fx.org.map(buildEntry).filter((b) => b.ok).map((b) => (b as { entry: PublicSourceEntry }).entry);
    for (const e of es) await putEntry(x, e);
    const d = { enabled: on, exec: x };
    const e = es[0]!;
    const r = (await publicSourceRead(d, e.subject.owner, { repo: e.subject.repo }))!;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ label: GH_AW_LABEL, ownerSigned: false });
    for (const v of (r.body as { entries: { label: string }[] }).entries) expect(v.label).toBe(GH_AW_LABEL);
    expect((await publicSourceRead(d, "bad/owner", {}))!.status).toBe(400);
    expect((await publicSourceRead(d, e.subject.owner, { entry: "x" }))!.status).toBe(400);
    const f = (await feedPublicSource(d, 20))!;
    expect(f.label).toBe(GH_AW_LABEL);
    expect(f.items.length).toBe(Math.min(20, es.length));
    for (const i of f.items) expect(i).toMatchObject({ kind: "public-source entry", label: GH_AW_LABEL });
    const c = publicSourceCounter(d);
    await c.refresh();
    expect(c.snapshot()).toMatchObject({ kind: "public-source entry", entries: es.length });
    await pg.close();
  });
  it("an unmigrated database answers 503 not ready, not a 500", async () => {
    const pg = new PGlite();
    const x: Exec = async (t, p) => (await pg.query(t, p as unknown[])).rows as Record<string, unknown>[];
    expect(await publicSourceRead({ enabled: on, exec: x }, "github", {})).toMatchObject({ status: 503, body: { ready: false } });
    await pg.close();
  });
});

describe("the migration", () => {
  it("is the store's DDL, statement for statement", () => {
    const file = readFileSync(new URL("../../migrations/s263-0001-public-source.sql", import.meta.url), "utf8");
    const norm = (s: string) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
    const stmts = norm(file).split(";").map((s) => s.trim()).filter(Boolean);
    expect(stmts).toEqual(PUBLIC_SOURCE_DDL.map(norm));
  });
});

describe("parseLock", () => {
  it("reads the metadata, each job's permissions and the safe-outputs config, and keeps no expression or value list", () => {
    const lock = [
      '# gh-aw-metadata: {"schema_version":"v1","agent_id":"copilot","compiler_version":"v0.92.6","strict":true}',
      "name: x",
      "jobs:",
      "  agent:",
      "    permissions:",
      "      contents: read # comment",
      "      issues: read",
      "  safe_outputs:",
      "    permissions: write-all",
      "    env:",
      '      GH_AW_SAFE_OUTPUTS_CONFIG: "{\\"create_issue\\":{\\"max\\":1,\\"allowed\\":[\\"a\\",\\"b\\"],\\"target\\":\\"${{ github.event.issue.number }}\\"},\\"noop\\":{}}"',
      "",
    ].join("\n");
    const l = parseLock(lock);
    expect(l.engine).toBe("copilot");
    expect(l.compiler).toBe("v0.92.6");
    expect(l.strict).toBe(true);
    expect(l.jobs).toEqual({ agent: { contents: "read", issues: "read" }, safe_outputs: "write-all" });
    expect(l.safeOutputs).toEqual({ create_issue: { max: 1, allowed: 2, target: "an expression" }, noop: {} });
  });
});
