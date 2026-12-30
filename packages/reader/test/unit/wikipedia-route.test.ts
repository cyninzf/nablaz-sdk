// NABLAZ_WIKIPEDIA_SOURCE=on: what the reader's own app answers of the Wikipedia entries, on the three routes. The
// website is built against this shape and these words.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./wikipedia-app.ts")).wikipediaApi());

import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { harness, statusFetch } from "./read-route-harness";
import { AS_OF, LATE, LISTED, REMOVED, loadApp, sent, type App } from "./wikipedia-app";

type Row = Record<string, any>;
let app: App;
const KEYS = ["NABLAZ_WIKIPEDIA_SOURCE", "NABLAZ_FEED", "READER_END_BLOCK"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeAll(async () => {
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = await loadApp({ NABLAZ_WIKIPEDIA_SOURCE: "on" });
  await counted();
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
});
const PATH = "/read/wikipedia/cluebot-ng";
const get = async (path: string, dated = false) => {
  const r = await app.request(`http://localhost${path}`, dated ? { headers: { [SERVE_HEADER]: SERVE_DATED } } : undefined);
  const text = await r.text();
  return { status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), text, body: JSON.parse(text) as Row };
};
const counted = () => vi.waitFor(async () => {
  const r = await get("/count");
  expect(r.body.live.ready && r.body.everydayAgentWork.ready).toBe(true);
  return r;
}, 60_000);
const idsOf = (es: Row[]) => es.map((e) => e.id);
const ALL = LISTED.map((e) => String(e.agentVersion));

describe("GET /read/wikipedia/cluebot-ng", () => {
  it("has exactly this shape and these words", async () => {
    const r = await get(PATH);
    expect(r).toMatchObject({ status: 200, type: "application/json" });
    expect(Object.keys(r.body)).toEqual(["source", "agent", "entries"]);
    expect([r.body.source, r.body.agent]).toEqual(["wikipedia", "cluebot-ng"]);
    const [e, l] = [r.body.entries[0], LISTED[0]!];
    const z = (t: string) => t.replace(".000Z", "Z");
    expect(e).toEqual({
      id: "103",
      article: "A “quoted” & <b>title</b>",
      undoneAt: z(l.undoneAt),
      readAt: z(l.checkedAt),
      secondsAfter: 4,
      latest: false,
      links: { change: "https://en.wikipedia.org/w/index.php?diff=103&oldid=102", approval: "https://en.wikipedia.org/w/index.php?oldid=1230350619" },
      versions: { before: 101, undone: 102, after: 103 },
      fingerprints: { before: l.beforeSha1, undone: l.undoneSha1, after: l.agentSha1 },
      sentences: {
        agent: "ClueBot NG, an AI agent that checks Wikipedia edits",
        action: "Undid an edit on “A “quoted” & <b>title</b>”",
        task: "Approved task: find vandalism on Wikipedia, and undo it.",
        approval: "Approved on Wikipedia, Dec 3 2010.",
        unknown: "NablaZ has not checked whether this edit was vandalism.",
        source: "Read from a public source. NablaZ has no signature from the agent’s operator, and is independent of Wikipedia.",
      },
    });
    for (const x of r.body.entries) {
      expect(x.id).toMatch(/^[A-Za-z0-9_-]+$/);
      for (const t of [x.undoneAt, x.readAt]) expect(t).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      for (const h of Object.values(x.fingerprints)) expect(h).toMatch(/^[0-9a-f]{40}$/);
      expect(new URL(x.links.change).searchParams.get("diff")).toBe(x.id);
    }
    expect(r.text).not.toMatch(/allowed|authorized|verified|vandalism by/i);
  });
  it("gives all entries in one answer, newest first, and may be cached five minutes at most", async () => {
    const r = await get(PATH);
    expect(idsOf(r.body.entries)).toEqual(ALL);
    expect(r.cache).toBe("public, max-age=300");
  });
  it("?entry= gives exactly that one, or 404; removed, never listed and no id at all are the same bytes", async () => {
    const one = await get(`${PATH}?entry=203`);
    expect(idsOf(one.body.entries)).toEqual(["203"]);
    expect(one.body.entries[0]).toEqual((await get(PATH)).body.entries[1]);
    const never = await get(`${PATH}?entry=424242`);
    expect(never).toMatchObject({ status: 404, body: { error: "not found" }, cache: "public, max-age=300" });
    for (const id of [String(REMOVED.agentVersion), String(LATE.agentVersion), "", "x", "0", "103'", "99999999999999999999"]) expect(await get(`${PATH}?entry=${encodeURIComponent(id)}`), id).toEqual(never);
  });
  it("an entry not read for 48 hours, and a removed one, are in no answer", async () => {
    for (const r of [await get(PATH), await get("/feed?limit=500"), await counted()])
      for (const e of [LATE, REMOVED]) {
        expect(r.text).not.toContain(e.articleTitle);
        expect(r.text).not.toContain(String(e.agentVersion));
      }
  });
  it("no route's statement names the removals table, which this database does not have", () => {
    expect(sent.some((s) => /nablaz_wikipedia_entries/.test(s))).toBe(true);
    expect(sent.filter((s) => /removal/i.test(s))).toEqual([]);
  });
});

describe("GET /feed", () => {
  for (const dated of [false, true])
    it(`has the entries in a block of their own, on the first page only${dated ? ", dated too" : ""}`, async () => {
      const r = await get("/feed", dated);
      expect(r.status).toBe(200);
      const { everydayAgentWork: block, ...rest } = r.body;
      expect(block).toMatchObject({ label: "everyday agent work", source: "wikipedia", agent: "cluebot-ng" });
      expect(idsOf(block.entries)).toEqual(ALL.slice(0, 50));
      expect(rest.items).toHaveLength(4);
      process.env.NABLAZ_WIKIPEDIA_SOURCE = "off";
      try {
        expect((await get("/feed", dated)).body).toEqual(rest);
      } finally {
        process.env.NABLAZ_WIKIPEDIA_SOURCE = "on";
      }
      const first = await get("/feed?limit=2", dated);
      expect(first.body.everydayAgentWork.entries).toHaveLength(2);
      const second = await get(`/feed?limit=2&before=${encodeURIComponent(first.body.nextBefore)}`, dated);
      expect(second.body.items).toHaveLength(2);
      expect(second.body).not.toHaveProperty("everydayAgentWork");
    });
});

describe("GET /count", () => {
  it("has them as a group of their own, never in the live or dated totals", async () => {
    const r = await counted();
    expect(r.body.everydayAgentWork).toEqual({ label: "everyday agent work", population: "counted apart, never in live or dated", ready: true, entries: 60, bySource: { wikipedia: 60 } });
    expect(r.body.live.feedItems.total).toBe(4);
    expect((await get("/count", true)).body.everydayAgentWork.entries).toBe(60);
    const { everydayAgentWork: _, ...rest } = r.body;
    process.env.NABLAZ_WIKIPEDIA_SOURCE = "off";
    try {
      expect((await get("/count")).body).toEqual(rest);
    } finally {
      process.env.NABLAZ_WIKIPEDIA_SOURCE = "on";
    }
  });
});

describe("the tables not there, or the database failing", () => {
  it("the read says not ready, the feed and the count still answer, and the log has the code only", async () => {
    const said: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => void said.push(a.map(String).join(" ")));
    await harness.t!.pg.exec("alter table public.nablaz_wikipedia_entries rename to nablaz_away");
    try {
      const r = await get(PATH);
      expect(r).toMatchObject({ status: 503, cache: "no-store", body: { ready: false } });
      const feed = await get("/feed");
      expect(feed.status).toBe(200);
      expect(feed.body.items).toHaveLength(4);
      expect(feed.body.everydayAgentWork).toMatchObject({ ready: false, entries: [] });
      expect((await get("/count")).status).toBe(200);
      const mine = said.filter((x) => /wikipedia/.test(x));
      expect(mine.length).toBeGreaterThan(0);
      for (const x of mine) expect(x).toMatch(/^wikipedia source: (read|feed|count) failed: [A-Za-z0-9 ]+$/);
    } finally {
      await harness.t!.pg.exec("alter table public.nablaz_away rename to nablaz_wikipedia_entries");
      spy.mockRestore();
    }
  });
});
