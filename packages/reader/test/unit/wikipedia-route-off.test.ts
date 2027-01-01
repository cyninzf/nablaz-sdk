// NABLAZ_WIKIPEDIA_SOURCE not exactly "on": the reader's own app over a database that HOLDS Wikipedia entries serves
// none of them. The route is not there, /feed and /count have the bytes they have without it, and no statement is sent.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./wikipedia-app.ts")).wikipediaApi());

import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { statusFetch } from "./read-route-harness";
import { AS_OF, loadApp, sent, type App } from "./wikipedia-app";

type Row = Record<string, any>;
let app: App;
const KEYS = ["NABLAZ_WIKIPEDIA_SOURCE", "NABLAZ_FEED", "READER_END_BLOCK"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeAll(async () => {
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  delete process.env.NABLAZ_WIKIPEDIA_SOURCE;
  app = await loadApp({});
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
  return { status: r.status, headers: Object.fromEntries(r.headers), text, body: JSON.parse(text) as Row };
};
const counted = () => vi.waitFor(async () => {
  const r = await get("/count");
  expect(r.body.live.ready).toBe(true);
  return r;
}, 60_000);

for (const value of [undefined, "ON", "On", " on", "1", "true", "off"])
  describe(`the switch ${value === undefined ? "not set" : `= "${value}"`}`, () => {
    beforeAll(() => {
      if (value === undefined) delete process.env.NABLAZ_WIKIPEDIA_SOURCE;
      else process.env.NABLAZ_WIKIPEDIA_SOURCE = value;
      sent.length = 0;
    });
    afterAll(() => {
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.filter((s) => /wikipedia/i.test(s))).toEqual([]);
    });
    it("the route is not there: it answers as any other path of that shape", async () => {
      for (const q of ["", "?entry=103"]) {
        const r = await get(`/read/wikipedia/cluebot-ng${q}`);
        expect(r.status).toBe(404);
        const other = await get(`/read/some-other/cluebot-ng${q}`);
        expect(r.text).toBe(other.text.replace("some-other", "wikipedia"));
        expect(Object.keys(r.headers)).toEqual(Object.keys(other.headers));
      }
    });
    it("/feed and /count have the keys they had, current and dated", async () => {
      for (const dated of [false, true]) {
        const [feed, count] = [await get("/feed", dated), await get("/count", dated)];
        const own = dated ? ["current", "asOf"] : [];
        expect(Object.keys(feed.body)).toEqual([...own, "asOfBlock", "items", "nextBefore"]);
        expect(Object.keys(count.body)).toEqual([...own, "live", "dated"]);
        expect(feed.body.items).toHaveLength(4);
        for (const r of [feed, count]) expect(r.text).not.toMatch(/wikipedia|cluebot|everyday/i);
      }
    });
  });
