// NABLAZ_PUBLIC_SOURCE not on: the reader's own app over a database that HOLDS public-source entries (public-source-app.ts)
// serves none of them. The read route is absent, /feed and /count have the keys they had, and no statement is sent.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./public-source-app.ts")).publicSourceApi());

import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { statusFetch } from "./read-route-harness";
import { AS_OF, LISTED, loadApp, sent, type App } from "./public-source-app";

type Row = Record<string, any>;
let app: App;
const KEYS = ["NABLAZ_PUBLIC_SOURCE", "NABLAZ_FEED", "READER_END_BLOCK"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeAll(async () => {
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  delete process.env.NABLAZ_PUBLIC_SOURCE;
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
  return { status: r.status, type: r.headers.get("content-type"), text, body: JSON.parse(text) as Row };
};
/** /count's numbers, once its background count has reached the cutoff. */
const counted = () => vi.waitFor(async () => {
  const r = await get("/count");
  expect(r.body.live.ready).toBe(true);
  return r;
}, 60_000);

const none = (r: { text: string }) => expect(r.text).not.toMatch(/public.?source|gh-aw/i);

for (const value of [undefined, "ON", "1", "true", "off"])
  describe(`NABLAZ_PUBLIC_SOURCE ${value === undefined ? "unset" : `= "${value}"`}`, () => {
    beforeAll(() => {
      if (value === undefined) delete process.env.NABLAZ_PUBLIC_SOURCE;
      else process.env.NABLAZ_PUBLIC_SOURCE = value;
      sent.length = 0;
    });
    afterAll(() => {
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.filter((s) => /public_source/.test(s))).toEqual([]);
    });
    it("GET /read/public-source/:owner is not there: it answers as any other path of that shape", async () => {
      const e = LISTED[0]!;
      for (const path of [e.subject.owner, `${e.subject.owner}?entry=${e.id}`]) {
        const r = await get(`/read/public-source/${path}`);
        const other = await get(`/read/some-other-word/${path}`);
        expect(r.status).toBe(404);
        expect({ ...r, text: r.text.replace("public-source", "W"), body: null }).toEqual({ ...other, text: other.text.replace("some-other-word", "W"), body: null });
      }
    });
    it("GET /feed has the keys it had, current and dated", async () => {
      const now = await get("/feed");
      expect(now.status).toBe(200);
      expect(Object.keys(now.body)).toEqual(["asOfBlock", "items", "nextBefore"]);
      expect(now.body.items).toHaveLength(4);
      none(now);
      none(await get("/feed", true));
    });
    it("GET /count has the keys it had, current and dated", async () => {
      const r = await counted();
      expect(Object.keys(r.body)).toEqual(["live", "dated"]);
      expect(r.body.live.feedItems.total).toBe(4);
      none(r);
      none(await get("/count", true));
    });
  });
