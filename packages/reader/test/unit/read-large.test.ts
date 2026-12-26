// A full read of a very large record (src/api/read-page.ts, READ_FIRST_PAGE_ENV), through the reader's own app. With the
// switch off, every answer is today's. With it on, a read asked for without `limit` whose record holds more than
// READ_WHOLE_MAX_FACTS facts is answered with its first page, which says so at its top: partial, the total (or that it was
// not computed) and the address of the next page. A smaller record is served whole, byte for byte as with the switch off.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import * as page from "../../src/api/read-page";
import { SCHEMA, addr, genesisRow, hash, insert, recordRow, redemptionRow } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";
import { ACCOUNT, ARB, AS_OF, BASE, BIG, WRITER, insertAccount, insertBig, insertWriter } from "./read-fixtures";

const MAX = 10_000;
const OVER = addr(0xb16b16); // MAX + 1 redemptions
const EXACT = addr(0xb16b17); // MAX of them
const LARGE_KEY = `0x${"b2".repeat(32)}`; // a key with MAX + 1 entries
const PATH = { over: `/read/${BASE}/${OVER}`, exact: `/read/${BASE}/${EXACT}`, key: `/read/${ARB}/${LARGE_KEY}`, big: `/read/${BASE}/${BIG}`, writer: `/read/${ARB}/${WRITER}`, account: `/read/${ARB}/${ACCOUNT}` };
const TOTALS = /grouping sets \(\(\), /;
const COUNT = /limit 10001\) g$/;
type Body = { facts: any[]; notes: string[]; [k: string]: any };

let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const savedEnd = process.env.READER_END_BLOCK;
const ENV = "NABLAZ_READ_FIRST_PAGE";
const get = async (path: string, init?: RequestInit) => app.request(`http://localhost${path}`, init);
const body = async (path: string): Promise<Body> => {
  const r = await get(path);
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as Body;
};
const on = () => (process.env[ENV] = "on");
const off = () => delete process.env[ENV];
const key = (f: any) => `${f.cite.tx}:${f.cite.logIndex}:${f.source}`;
/** Follows nextPage, as it is given, to the end. */
const walk = async (path: string) => {
  const pages = [await body(path)];
  while (pages.at(-1)!.nextPage) pages.push(await body(pages.at(-1)!.nextPage));
  return pages;
};

beforeAll(async () => {
  off();
  process.env.READER_END_BLOCK = String(AS_OF);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  const t = harness.t!;
  await insertBig(t);
  await insertWriter(t);
  await insertAccount(t);
  const many = (table: string, id: string, set: string, n: number) =>
    t.pg.exec(`insert into "${SCHEMA}".${table} select (jsonb_populate_record(r, jsonb_build_object('id', '${set}-' || g, 'block_number', 20000000 + g, 'tx_hash', '0x' || lpad(to_hex(g), 64, '0'), ${set}))).* from "${SCHEMA}".${table} r, generate_series(1, ${n}) g where r.id = '${id}'`.replace(`'${set}-'`, `'${id}${n}-'`));
  const ev = { chainId: BASE, block: 1n, ts: 1_790_000_000n, tx: hash(77), log: 1 };
  await insert(t, "external_redemptions" as never, [redemptionRow(ev as never, { id: "seed-r" })]);
  await many("external_redemptions", "seed-r", `'delegate', '${OVER}'`, MAX + 1);
  await many("external_redemptions", "seed-r", `'delegate', '${EXACT}'`, MAX);
  const ek = { chainId: ARB, block: 1n, ts: 1_790_000_000n, tx: hash(78), log: 1 };
  await insert(t, "record_entries" as never, [recordRow(ek as never, { id: "seed-e", kindName: "ACTION_STATEMENT" })]);
  await many("record_entries", "seed-e", `'subject', '${LARGE_KEY}'`, MAX + 1);
  await insert(t, "subject_signers" as never, [genesisRow({ ...ek, subject: LARGE_KEY, emitter: addr(0x33) } as never)]);
}, 180_000);
afterEach(() => {
  off();
  harness.failStatement = null;
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (savedEnd === undefined) delete process.env.READER_END_BLOCK;
  else process.env.READER_END_BLOCK = savedEnd;
});

describe("the switch is off unless it is exactly \"on\"", () => {
  it("off: a very large record is served whole, and no answer has the new fields", async () => {
    for (const v of [undefined, "", "true", "ON"]) {
      if (v === undefined) off();
      else process.env[ENV] = v;
      const b = await body(PATH.over);
      expect(b.facts).toHaveLength(MAX + 1);
      expect(b).not.toHaveProperty("partial");
    }
    off();
    expect(await body(`${PATH.over}?limit=5`)).not.toHaveProperty("partial");
  }, 120_000);
});

describe("on: a full read of more than 10,000 facts is answered with its first page", () => {
  it("and says so first: not the whole record, the total, the address of the next page", async () => {
    on();
    const b = await body(PATH.over);
    expect(Object.keys(b).slice(0, 5)).toEqual(["partial", "partialNote", "total", "shown", "nextPage"]);
    expect(b).toMatchObject({ partial: true, total: MAX + 1, shown: 200 });
    expect(b.partialNote).toMatch(/^This is not the whole record/);
    expect(b.partialNote).toContain("200 of 10001 facts");
    expect(b.facts).toHaveLength(200);
    expect(b.nextPage).toBe(`${PATH.over}?limit=200&cursor=${b.next}`.replace(OVER, b.subject));
    expect(b.totals.facts).toBe(MAX + 1);
  });
  it("following nextPage to the end gives every fact of the whole read, once, in its order", async () => {
    const whole = await body(PATH.over);
    on();
    const pages = await walk(PATH.over);
    expect(pages).toHaveLength(51);
    expect(pages.flatMap((p) => p.facts)).toEqual(whole.facts);
    // Every page says it is a part, the last one too, which has no next page.
    expect(pages.every((p) => p.partial === true && p.total === MAX + 1)).toBe(true);
    expect(pages.at(-1)).toMatchObject({ nextPage: null, next: null, shown: 1 });
  }, 180_000);
  it("a key or set id the same way, with its signers", async () => {
    const whole = await body(PATH.key);
    on();
    const b = await body(PATH.key);
    expect(b).toMatchObject({ partial: true, total: MAX + 1, shown: 200, signers: whole.signers });
    expect(b.facts).toEqual(whole.facts.slice(0, 200));
    const second = await body(b.nextPage);
    expect(second.facts).toEqual(whole.facts.slice(200, 400));
  }, 120_000);
  it("a dated answer is dated and a part", async () => {
    on();
    const b = (await (await get(PATH.over, { headers: { "x-nablaz-serve": "dated" } })).json()) as Body;
    expect(Object.keys(b).slice(0, 3)).toEqual(["current", "asOf", "partial"]);
  });
  it("loads the page's rows, not the record's", async () => {
    on();
    const pg = harness.t!.pg as any;
    const real = pg.query;
    let most = 0;
    pg.query = async (...a: unknown[]) => {
      const r = await real.apply(pg, a);
      most = Math.max(most, r.rows?.length ?? 0);
      return r;
    };
    try {
      await body(PATH.over);
      await body(`${PATH.over}?limit=50`);
      await body(PATH.key);
    } finally {
      pg.query = real;
    }
    expect(most).toBeLessThanOrEqual(200);
  });
  it("a figure of the whole record it did not compute is null and named in the notes, never the page's own", async () => {
    on();
    const b = await body(PATH.over);
    expect(b.cShare).toBeNull();
    expect(b.notes).toContain(page.READ_C_SHARE_NOT_COMPUTED);
    // What holds nothing is still said, from the totals.
    const whole = (off(), await body(PATH.over));
    const empty = (x: Body) => x.notes.filter((n) => /nothing indexed/.test(n));
    expect(empty(b)).toEqual(empty(whole));
  }, 60_000);
});

describe("on: a record of 10,000 facts or fewer is served whole, byte for byte as with the switch off", () => {
  for (const k of ["exact", "big", "writer", "account"] as const)
    it(k, async () => {
      const was = await (await get(PATH[k])).text();
      on();
      expect(await (await get(PATH[k])).text()).toBe(was);
    }, 60_000);
  it("also when the totals were stopped, as long as the record can be counted", async () => {
    harness.failStatement = TOTALS;
    const was = await (await get(PATH.big)).text();
    on();
    expect(await (await get(PATH.big)).text()).toBe(was);
  });
});

describe("on: the total could not be computed", () => {
  it("the page is served, total is null, and it says it was not computed; nothing says the facts are complete", async () => {
    on();
    harness.failStatement = new RegExp(`${TOTALS.source}|${COUNT.source}`);
    for (const k of ["over", "key"] as const) {
      const b = await body(PATH[k]);
      expect(Object.keys(b).slice(0, 6)).toEqual(["partial", "partialNote", "total", "totalNote", "shown", "nextPage"]);
      expect(b).toMatchObject({ total: null, totals: null, totalNote: expect.stringMatching(/^not computed/) });
      expect(b.partialNote).toContain("not computed");
      expect(JSON.stringify(b.notes)).not.toMatch(/facts below are complete/);
      expect(b.partial).toBe(true);
      expect(typeof b.nextPage).toBe("string");
    }
    // One page that holds everything has counted it.
    expect(await body(PATH.account)).toMatchObject({ partial: false, total: 33, shown: 33, nextPage: null });
  }, 60_000);
  it("no source is said to hold nothing on the strength of a page", async () => {
    on();
    harness.failStatement = new RegExp(`${TOTALS.source}|${COUNT.source}`);
    const b = await body(PATH.over);
    expect(b.notes.filter((n) => /payments|permissions and spends|redemptions naming/.test(n) && /nothing indexed/.test(n))).toEqual([]);
    expect(b.notes).toContain(page.READ_SOURCES_NOT_CHECKED);
  });
  it("a NablaZ account keeps its own exposure and self-dealing, computed from all of its entries", async () => {
    const whole = await body(PATH.account);
    on();
    harness.failStatement = TOTALS;
    const b = await body(`${PATH.account}?limit=4`);
    expect(b.facts).toEqual(whole.facts.slice(0, 4));
    expect(b.exposure).toEqual(whole.exposure);
    expect(b.selfDealing).toEqual(whole.selfDealing);
  });
  it("a page that is itself stopped is a marked 503, never a part without its fields", async () => {
    on();
    harness.failStatement = /\nlimit 201$/;
    const r = await get(PATH.over);
    expect([r.status, r.headers.get(page.READ_TIMEOUT_HEADER)]).toEqual([503, page.READ_TIMEOUT_MARK]);
  });
});

describe("on: a page asked for with limit carries the same fields", () => {
  it("nextPage keeps the limit, the group and the permission asked for; a page that is everything says so", async () => {
    on();
    const g = await body(`${PATH.big}?limit=50&group=permission`);
    expect(g).toMatchObject({ partial: true, total: 3210, shown: 50 });
    expect(g.nextPage).toContain("?limit=50&group=permission&cursor=");
    expect((await body(g.nextPage)).facts.map(key)).not.toEqual(g.facts.map(key));
    const id = g.totals.byPermission[0].permissionId;
    const p = await body(`${PATH.big}?limit=200&permission=${id}`);
    expect(p.partial).toBe(true);
    expect(p.partialNote).toContain("only facts under permission");
    const all = await body(`${PATH.writer}?limit=200`);
    expect(all).toMatchObject({ partial: false, partialNote: "This is the whole record.", total: 45, shown: 45, nextPage: null });
  });
});
