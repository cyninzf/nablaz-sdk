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
    expect(Object.keys(b).slice(0, 6)).toEqual(["partial", "partialNote", "total", "shown", "order", "nextPage"]);
    expect(b).toMatchObject({ partial: true, total: MAX + 1, shown: 200, order: "newest" });
    expect(b.partialNote).toMatch(/^This is not the whole record/);
    expect(b.partialNote).toContain("200 of 10001 facts, newest first");
    expect(b.partialNote).toContain("goes back in time");
    expect(b.facts).toHaveLength(200);
    expect(b.nextPage).toBe(`${PATH.over}?limit=200&order=newest&cursor=${b.next}`.replace(OVER, b.subject));
    expect(b.totals.facts).toBe(MAX + 1);
  });
  it("following nextPage to the end gives every fact of the whole read, once, newest first", async () => {
    const whole = await body(PATH.over);
    on();
    const pages = await walk(PATH.over);
    expect(pages).toHaveLength(51);
    expect(pages.flatMap((p) => p.facts)).toEqual([...whole.facts].reverse());
    // Every page says it is a part, the last one too, which has no next page. Only page one gives the total.
    expect(pages.every((p) => p.partial === true && p.order === "newest")).toBe(true);
    expect(pages.map((p) => p.total)).toEqual([MAX + 1, ...Array(50).fill(null)]);
    expect(pages.at(-1)).toMatchObject({ nextPage: null, next: null, shown: 1 });
  }, 180_000);
  it("a key or set id the same way, with its signers", async () => {
    const whole = await body(PATH.key);
    on();
    const b = await body(PATH.key);
    expect(b).toMatchObject({ partial: true, total: MAX + 1, shown: 200, signers: whole.signers });
    const back = [...whole.facts].reverse();
    expect(b.facts).toEqual(back.slice(0, 200));
    const second = await body(b.nextPage);
    expect(second.facts).toEqual(back.slice(200, 400));
    expect(second.signers).toEqual(whole.signers);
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
      expect(Object.keys(b).slice(0, 7)).toEqual(["partial", "partialNote", "total", "totalNote", "shown", "order", "nextPage"]);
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

describe("the record is counted once, on page one", () => {
  const statements = async (f: () => Promise<Body>) => {
    const seen: string[] = [];
    harness.failStatement = { test: (q: string) => (seen.push(q), false) } as unknown as RegExp;
    const b = await f();
    harness.failStatement = null;
    return { b, counts: seen.filter((q) => TOTALS.test(q) || COUNT.test(q)).length };
  };
  it("a later page runs no count, and says that page one gives the total", async () => {
    on();
    for (const path of [PATH.over, PATH.key, `${PATH.big}?limit=50`, `${PATH.big}?limit=50&order=newest`]) {
      const one = await statements(() => body(path));
      expect(one.counts, path).toBe(1);
      const two = await statements(() => body(one.b.nextPage));
      expect(two.counts, path).toBe(0);
      expect(two.b).toMatchObject({ partial: true, total: null, totals: null, totalNote: page.READ_TOTAL_ON_PAGE_ONE });
      expect(two.b.partialNote).toContain("Page one says how many");
      expect(two.b.notes).toContain(page.READ_TOTALS_ON_PAGE_ONE);
      expect(JSON.stringify([two.b.totalNote, two.b.notes])).not.toMatch(/was stopped|are complete/);
    }
  }, 60_000);
  it("off: every page carries the totals, as today", async () => {
    const one = await body(`${PATH.big}?limit=50`);
    expect((await body(`${PATH.big}?limit=50&cursor=${one.next}`)).totals).toEqual(one.totals);
  });
  it("page one's totals are the ones served with the switch off", async () => {
    for (const k of ["over", "key", "big", "writer", "account"] as const) {
      off();
      const was = (await body(PATH[k])).totals;
      on();
      expect((await body(PATH[k])).totals, k).toEqual(was);
      expect((await body(`${PATH[k]}?limit=200&order=newest`)).totals, k).toEqual(was);
    }
  }, 120_000);
});

describe("the order of a paged read", () => {
  const cursorWalk = async (path: string, q: string) => {
    const pages = [await body(`${path}?${q}`)];
    while (pages.at(-1)!.next) pages.push(await body(`${path}?${q}&cursor=${pages.at(-1)!.next}`));
    return pages.flatMap((p) => p.facts);
  };
  for (const v of ["off", "on"] as const) {
    it(`switch ${v}: limit alone and order=oldest are today's order, order=newest is its exact reverse`, async () => {
      for (const [k, limit] of [["big", 173], ["writer", 7], ["account", 4]] as const) {
        off();
        const whole = (await body(PATH[k])).facts;
        if (v === "on") on();
        expect(await cursorWalk(PATH[k], `limit=${limit}`), k).toEqual(whole);
        expect(await cursorWalk(PATH[k], `limit=${limit}&order=oldest`), k).toEqual(whole);
        expect(await cursorWalk(PATH[k], `limit=${limit}&order=newest`), k).toEqual([...whole].reverse());
      }
    }, 120_000);
  }
  it("order=newest with group and permission: the same groups, newest first in each", async () => {
    const old = await cursorWalk(PATH.big, "limit=200&group=permission");
    const now = await cursorWalk(PATH.big, "limit=200&group=permission&order=newest");
    const idOf = (f: any) => String(f.terms.delegationHash ?? f.terms.permissionId ?? "~").toLowerCase();
    const runs = (fs: any[]) => fs.reduce((a: any[][], f) => (a.length && idOf(a.at(-1)![0]) === idOf(f) ? a.at(-1)!.push(f) : a.push([f]), a), []);
    expect(now).toEqual(runs(old).flatMap((r) => [...r].reverse()));
    const id = (await body(`${PATH.big}?limit=1`)).totals.byPermission[0].permissionId;
    const under = await cursorWalk(PATH.big, `limit=50&permission=${id}`);
    expect(await cursorWalk(PATH.big, `limit=50&permission=${id}&order=newest`)).toEqual([...under].reverse());
    expect(await cursorWalk(PATH.big, "limit=200&group=date&order=newest")).toEqual((await body(PATH.big)).facts.reverse());
  }, 120_000);
  it("a cursor keeps its order when order is left out, and is refused with another", async () => {
    const one = await body(`${PATH.writer}?limit=5&order=newest`);
    const two = await body(`${PATH.writer}?limit=5&cursor=${one.next}`);
    expect(two.facts).toEqual((await body(PATH.writer)).facts.reverse().slice(5, 10));
    expect((await get(`${PATH.writer}?limit=5&order=oldest&cursor=${one.next}`)).status).toBe(400);
    const old = await body(`${PATH.writer}?limit=5`);
    expect((await get(`${PATH.writer}?limit=5&order=newest&cursor=${old.next}`)).status).toBe(400);
    for (const q of ["order=newest", "limit=5&order=down", "limit=5&order=newest&order=newest"]) expect((await get(`${PATH.writer}?${q}`)).status, q).toBe(400);
  });
});

describe("facts that arrive between two pages: no gap and no repeat", () => {
  const GROW = `0x${"b3".repeat(32)}`;
  const entry = (block: number, log: number, i: number, subject = GROW) =>
    recordRow({ chainId: ARB, block: BigInt(block), ts: 1_790_000_000n + BigInt(block), tx: hash(0x660000 + block), log } as never, { subject, writer: subject, kindName: "ACTION_STATEMENT", seq: BigInt(i) });
  const drop = (from: number, subject: string) => harness.t!.pg.exec(`delete from "${SCHEMA}".record_entries where subject = '${subject}' and seq >= ${from}`);
  const grow = async (path: string, more: Record<string, unknown>[], subject: string) => {
    const pages = [await body(path), null as unknown as Body];
    pages[1] = await body(pages[0]!.nextPage);
    await insert(harness.t!, "record_entries" as never, more);
    try {
      while (pages.at(-1)!.nextPage && pages.length < 60) pages.push(await body(pages.at(-1)!.nextPage));
    } finally {
      await drop(900_000, subject);
    }
    return pages.flatMap((p) => p.facts);
  };
  // Three to a block, so pages end inside one. The new ones: in the newest block itself, and after it.
  const seed = Array.from({ length: 31 }, (_, i) => entry(540_000_000 + Math.floor(i / 3), i % 3, i));
  const later = [entry(540_000_010, 7, 900_000), entry(540_000_011, 0, 900_001), entry(540_000_012, 0, 900_002)];

  it("newest first: every fact there was when page one was read, once; the new ones are newer than page one", async () => {
    await insert(harness.t!, "record_entries" as never, seed);
    on();
    const before = (await body(`/read/${ARB}/${GROW}`)).facts;
    expect(before).toHaveLength(31);
    for (const limit of [1, 4, 7]) expect(await grow(`/read/${ARB}/${GROW}?limit=${limit}&order=newest`, later, GROW)).toEqual([...before].reverse());
  }, 60_000);
  it("oldest first: every fact, once, the new ones at the end", async () => {
    on();
    const before = (await body(`/read/${ARB}/${GROW}`)).facts;
    const all = await grow(`/read/${ARB}/${GROW}?limit=4`, later, GROW);
    expect(all.slice(0, 31)).toEqual(before);
    expect(all).toHaveLength(34);
    expect(new Set(all.map(key)).size).toBe(34);
  }, 60_000);
  it("a very large full read, whose first page was never asked for", async () => {
    const before = (await body(PATH.key)).facts;
    on();
    const all = await grow(PATH.key, [entry(541_000_000, 0, 900_000, LARGE_KEY), entry(541_000_001, 0, 900_001, LARGE_KEY)], LARGE_KEY);
    expect(all).toEqual([...before].reverse());
  }, 180_000);
});
