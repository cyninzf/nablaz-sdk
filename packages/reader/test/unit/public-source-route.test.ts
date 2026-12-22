// NABLAZ_PUBLIC_SOURCE=on: the three routes that serve public-source entries, called through the reader's own app
// (public-source-app.ts): GET /read/public-source/:owner, GET /feed and GET /count.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./public-source-app.ts")).publicSourceApi());

import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { FACTS_NOTE, GH_AW_LABEL, INDEPENDENCE, REMOVAL_CONTACT, jcs, sha256Hex } from "../../src/api/public-source";
import { statusFetch } from "./read-route-harness";
import { AS_OF, ENTRIES, LISTED, REMOVED_ALONE, REMOVED_ONE, WIDER, loadApp, newestFirst, sent, type App } from "./public-source-app";

type Row = Record<string, any>;
let app: App;
const KEYS = ["NABLAZ_PUBLIC_SOURCE", "NABLAZ_FEED", "READER_END_BLOCK"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeAll(async () => {
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  delete process.env.NABLAZ_PUBLIC_SOURCE;
  app = await loadApp({ NABLAZ_PUBLIC_SOURCE: "on" });
  await counted();
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
});
const get = async (path: string, dated = false) => {
  const r = await app.request(`http://localhost${path}`, dated ? { headers: { [SERVE_HEADER]: SERVE_DATED } } : undefined);
  const text = await r.text();
  return { status: r.status, type: r.headers.get("content-type"), text, body: JSON.parse(text) as Row };
};
/** /count's numbers, once its background count has reached the cutoff. */
const counted = () => vi.waitFor(async () => {
  const r = await get("/count");
  expect(r.body.live.ready).toBe(true);
  return r;
}, 60_000);

const NOTICES = { note: FACTS_NOTE, independence: INDEPENDENCE, removalContact: REMOVAL_CONTACT };
const own = REMOVED_ONE.subject.owner; // keeps other entries

describe("GET /read/public-source/:owner", () => {
  it("serves an organization's entries, each with its source, its UTC read time and the notices", async () => {
    const mine = LISTED.filter((e) => e.subject.owner === own);
    const r = await get(`/read/public-source/${own}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ label: GH_AW_LABEL, ownerSigned: false, ...NOTICES, subject: { owner: own, repo: null }, more: false });
    expect(r.body.entries.map((v: Row) => v.entry.id)).toEqual(newestFirst(mine));
    for (const v of r.body.entries) {
      const e = mine.find((m) => m.id === v.entry.id)!;
      expect(v.entry).toEqual(JSON.parse(jcs(e)));
      expect(v.entrySha256).toBe(sha256Hex(jcs(e)));
      expect(v.entry).toMatchObject(NOTICES);
      expect(v.entry.readAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
      expect(v.entry.source).toMatchObject({ repository: `${e.subject.owner}/${e.subject.repo}`, run: { id: e.run.id, url: e.run.url }, workflowRevision: { path: e.run.workflowPath, commit: e.run.headSha } });
    }
  });
  it("serves one repository's, and one entry; refuses what is not a name or an id", async () => {
    const e = LISTED.find((x) => x.subject.owner === own)!;
    const repo = await get(`/read/public-source/${own.toUpperCase()}?repo=${e.subject.repo}`);
    expect(repo.body.entries.map((v: Row) => v.entry.id)).toEqual(newestFirst(LISTED.filter((x) => x.subject.owner === own && x.subject.repo === e.subject.repo)));
    expect((await get(`/read/public-source/${own}?entry=${e.id}`)).body.entries.map((v: Row) => v.entry.id)).toEqual([e.id]);
    for (const bad of ["/read/public-source/a_b", `/read/public-source/${own}?repo=a%2Fb`, `/read/public-source/${own}?entry=1`]) expect((await get(bad)).status, bad).toBe(400);
  });
  it("answers a removed entry with the very bytes of one never listed", async () => {
    const never = "gh-aw-run-1";
    expect(ENTRIES.some((e) => e.id === never)).toBe(false);
    for (const e of [REMOVED_ONE, REMOVED_ALONE]) {
      const removed = await get(`/read/public-source/${e.subject.owner}?entry=${e.id}`);
      const unknown = await get(`/read/public-source/${e.subject.owner}?entry=${never}`);
      expect(removed).toEqual(unknown);
      expect(removed).toMatchObject({ status: 404, body: { error: "not found" } });
      expect(Object.keys(removed.body)).toEqual(["error"]);
    }
    // An organization whose only entry was removed reads as one that never had any.
    const gone = await get(`/read/public-source/${REMOVED_ALONE.subject.owner}`);
    const none = await get("/read/public-source/no-such-organization");
    expect(gone.status).toBe(200);
    expect(gone.text.replaceAll(REMOVED_ALONE.subject.owner, "X")).toBe(none.text.replaceAll("no-such-organization", "X"));
  });
  for (const { removal, inside } of WIDER)
    it(`a removed ${removal.scope}: nothing inside it is in any answer, with the bytes of one never listed; what is beside it stays`, async () => {
      const gone = ENTRIES.filter(inside);
      const { owner, repo } = gone[0]!.subject;
      expect(gone.length).toBeGreaterThan(0);
      const never = "gh-aw-run-1";
      for (const e of gone) {
        const r = await get(`/read/public-source/${owner}?entry=${e.id}`);
        expect(r.status).toBe(404);
        expect(r).toEqual(await get(`/read/public-source/${owner}?entry=${never}`));
        expect(await get(`/read/public-source/${owner}?repo=${e.subject.repo}&entry=${e.id}`)).toEqual(r);
      }
      const page = await get(`/read/public-source/${owner}`);
      const repoPage = await get(`/read/public-source/${owner}?repo=${repo}`);
      const feed = await get("/feed?limit=50");
      const count = await counted();
      expect(feed.body.publicSource.items).toHaveLength(Math.min(50, LISTED.length));
      expect(count.body.publicSource.entries).toBe(LISTED.length);
      for (const e of gone) for (const r of [page, repoPage, feed, count]) expect(r.text).not.toContain(String(e.run.id));
      const same = (r: { text: string }, name: string) => r.text.replaceAll(`"${name}"`, "X");
      const beside = LISTED.filter((e) => e.subject.owner === owner);
      expect(page.body.entries.map((v: Row) => v.entry.id)).toEqual(newestFirst(beside));
      if (removal.scope === "organization") {
        expect(beside).toEqual([]);
        expect(same(page, owner)).toBe(same(await get("/read/public-source/no-such-organization"), "no-such-organization"));
      } else expect(beside.length).toBeGreaterThan(0);
      if (removal.scope === "workflow") expect(repoPage.body.entries).toHaveLength(1);
      else expect(same(repoPage, repo)).toBe(same(await get(`/read/public-source/${owner}?repo=no-such-repository`), "no-such-repository"));
    });
  it("no route's statement names the removals table, which this database does not have", async () => {
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((s) => /tombstone|removal/i.test(s))).toEqual([]);
  });
});

describe("GET /feed", () => {
  for (const dated of [false, true])
    it(`gives the entries a block of their own on the first page, and leaves the record's items as they are${dated ? ", dated too" : ""}`, async () => {
      const r = await get("/feed", dated);
      expect(r.status).toBe(200);
      const block = r.body.publicSource;
      expect(block).toMatchObject({ label: GH_AW_LABEL, ...NOTICES });
      expect(block.items.map((i: Row) => i.id)).toEqual(newestFirst(LISTED).slice(0, block.items.length));
      expect(block.items.length).toBeGreaterThan(5);
      for (const i of block.items) {
        const e = LISTED.find((x) => x.id === i.id)!;
        expect(i).toMatchObject({ ...NOTICES, readAt: e.readAt, source: { repository: `${e.subject.owner}/${e.subject.repo}`, run: { id: e.run.id }, workflowRevision: { commit: e.run.headSha } } });
      }
      const { publicSource: _, ...rest } = r.body;
      process.env.NABLAZ_PUBLIC_SOURCE = "off";
      try {
        expect((await get("/feed", dated)).body).toEqual(rest);
      } finally {
        process.env.NABLAZ_PUBLIC_SOURCE = "on";
      }
      expect(rest.items).toHaveLength(4);
      const first = await get("/feed?limit=2", dated);
      expect(first.body).toHaveProperty("publicSource");
      const second = await get(`/feed?limit=2&before=${encodeURIComponent(first.body.nextBefore)}`, dated);
      expect(second.status).toBe(200);
      expect(second.body.items).toHaveLength(2);
      expect(second.body).not.toHaveProperty("publicSource");
    });
});

describe("GET /count", () => {
  it("counts them as a population of their own, never in live or dated, and says nothing of removals", async () => {
    const r = await counted();
    expect(r.body.live.feedItems.total).toBe(4);
    expect(r.body.publicSource).toEqual({
      kind: "public-source entry",
      label: GH_AW_LABEL,
      ...NOTICES,
      population: expect.stringContaining("counted apart"),
      entries: LISTED.length,
      facts: { REQUESTED_BY: LISTED.length, AGENT: LISTED.length, PUBLISHED_PERMISSION: LISTED.length, ACTION: LISTED.reduce((n, e) => n + e.facts.actions.length, 0), OUTCOME: LISTED.length },
    });
    expect(r.text).not.toMatch(/remov(ed|als)\b/i);
    expect((await get("/count", true)).body.publicSource.entries).toBe(LISTED.length);
  });
});
