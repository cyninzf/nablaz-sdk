// S256: GET /read and the tx door at any size, through the reader's own app (src/api/index.ts) over PGlite with
// Ponder's DDL (test/unit/read-route-harness.ts), on fixtures shaped like the two production answers measured Dec 17
// (test/unit/read-fixtures.ts: 3,210 facts on a Base subject, 203 on one transaction) and like an off-chain writer's V3
// statements (no token, no amount).
//
// 1. No limit: the answer is main's, byte for byte, once `totals` (its last key) and each fact's `timestampUtc` (each
//    fact's last key) are taken out. GOLDEN holds the sha256 of main's own answers to the same fixtures, captured with this
//    harness at sdk 47e44682 (origin/main, S256): the reader's serializer (JSON.stringify, 2 spaces) is applied again to
//    the stripped answer, so the comparison is of bytes, not of a normalised form.
// 2. totals equal what the full list itself sums to, derived here from the facts (not from SQL).
// 3. Paging walks the whole list with no gap and no duplicate, at several limits, grouped or not, and by permission.
// 4. Errors, and the time limit (as GET /search's, S255): a stopped page is a marked 503, never a partial page; stopped
//    totals leave a no-limit read's facts served with totals null.

import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import {
  READ_MAX_LIMIT,
  READ_STATEMENT_TIMEOUT_MS,
  READ_TIMEOUT_ERROR,
  READ_TIMEOUT_HEADER,
  READ_TIMEOUT_MARK,
  READ_TOTALS_STOPPED,
  decimalOf,
  decodeReadCursor,
  encodeReadCursor,
  parseReadPaging,
  timeoutSql,
} from "../../src/api/read-page";
import { utcOf } from "../../src/api/utc";
import { SCHEMA } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";
import { ACCOUNT, ARB, AS_OF, BASE, BIG, BIG_SUM, CONSENTED, POLICY, TX, WRITER, insertAccount, insertBig, insertTx, insertWriter } from "./read-fixtures";

/** sha256 of main's raw answers to the fixtures (47e44682, this harness). */
const GOLDEN = {
  big: "a00026eb4bd2c6c12a8e5535123a87a09ff4578b09d7a4acc820a36690abb78a",
  tx: "3e1f8abc71cee5427e0e9c6b1fcaf53469c80284e16bd1af92bfc529fb8fdcd9",
  writer: "ed44f91a0737241f5b16805cd5eaa1e98f8bbaccbc0fb017cb5c781dd486a1a8",
  account: "c1f8f31dbd1e1f65290360ccdcd60be4dedb9d70f6e013fc0ec7df176d6e4ff6",
} as const;
const PATH = { big: `/read/${BASE}/${BIG}`, tx: `/read/${BASE}/tx/${TX}`, writer: `/read/${ARB}/${WRITER}`, account: `/read/${ARB}/${ACCOUNT}` } as const;

type Fact = { source: string; label: string; shape: string; terms: Record<string, any>; cite: { block: string; time?: string; tx: string; logIndex: number }; subject?: string; timestampUtc?: string | null };
type Body = { facts: Fact[]; totals?: any; next?: string | null; groups?: any[]; notes: string[]; [k: string]: unknown };

let app: { request: (url: string) => Response | Promise<Response> };
const saved = { tx: process.env.NABLAZ_TX, end: process.env.READER_END_BLOCK };
const get = async (path: string) => app.request(`http://localhost${path}`);
const body = async (path: string): Promise<Body> => {
  const r = await get(path);
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as Body;
};
const full: Record<keyof typeof PATH, Body> = {} as never;

beforeAll(async () => {
  process.env.NABLAZ_TX = "on";
  process.env.READER_END_BLOCK = String(AS_OF); // a bounded index: no background head reads
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  await insertBig(harness.t!);
  await insertTx(harness.t!);
  await insertWriter(harness.t!);
  await insertAccount(harness.t!);
  for (const k of Object.keys(PATH) as (keyof typeof PATH)[]) full[k] = await body(PATH[k]);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of [["NABLAZ_TX", saved.tx], ["READER_END_BLOCK", saved.end]] as const) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

// ── 1. No limit: main's answer, plus totals and timestampUtc ─────────

describe("no limit: today's answer, unchanged", () => {
  for (const k of Object.keys(PATH) as (keyof typeof PATH)[]) {
    it(`${k}: byte for byte main's once totals, timestampUtc and (S257 P4) terms.permissionTerms are taken out; totals last, timestampUtc last in each fact`, async () => {
      const raw = await (await get(PATH[k])).text();
      const b = JSON.parse(raw) as Body;
      // The reader's serializer, applied again, is the identity on its own output: the bytes below are the answer's.
      expect(JSON.stringify(b, null, 2)).toBe(raw);
      expect(Object.keys(b).at(-1)).toBe("totals");
      for (const f of b.facts) {
        expect(Object.keys(f).at(-1)).toBe("timestampUtc");
        expect(f.timestampUtc).toBe(utcOf(f.cite.time));
        expect(f.timestampUtc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
      const { totals: _t, ...rest } = b;
      // S257 P4: a permission entry's terms gain permissionTerms, additive and last; everything else is main's.
      // G18 (S261): a V3 entry's terms gain counterpartyForm, additive; with it taken out the bytes are main's.
      const noTerms = (f0: any) => {
        const f = f0.terms && "counterpartyForm" in f0.terms ? { ...f0, terms: (({ counterpartyForm: _c, ...t }) => t)(f0.terms) } : f0;
        if (!f.terms || !("permissionTerms" in f.terms)) return f;
        expect(Object.keys(f.terms).at(-1)).toBe("permissionTerms");
        const { permissionTerms: _p, ...terms } = f.terms;
        return { ...f, terms };
      };
      const stripped = { ...rest, facts: b.facts.map(({ timestampUtc: _u, ...f }) => noTerms(f)) };
      expect(createHash("sha256").update(JSON.stringify(stripped, null, 2)).digest("hex")).toBe(GOLDEN[k]);
    });
  }
  it("the measured sizes: 3,210 facts, 203 facts, the writer's 45 and the account's 33", () => {
    expect([full.big.facts.length, full.tx.facts.length, full.writer.facts.length, full.account.facts.length]).toEqual([3210, 203, 45, 33]);
  });
});

// ── 2. totals equal the full list ────────────────────────────────────

const KIND: Record<string, string> = {
  "nablaz:record": "entry",
  "nablaz:vault_payment": "payment",
  "coinbase:spend_permission": "permission",
  "metamask:delegation": "permission",
  "coinbase:spend_permission_approval": "permission_event",
  "coinbase:spend_permission_revocation": "permission_event",
  "coinbase:spend_permission_payment": "payment",
  "metamask:delegation_payment": "payment",
  "metamask:redemption": "redemption",
  agent_credit_lines: "credit",
  "eip3009:authorized_transfer": "payment",
  "erc8004:feedback_grounding": "feedback",
};
const zero = (x: unknown) => typeof x !== "string" || /^0x0*$/.test(x);
const lc = (x: unknown) => (typeof x === "string" ? x.toLowerCase() : null);
/** The permission a fact is under, read off the fact itself. */
function permissionOf(f: Fact): string | null {
  const t = f.terms;
  if (f.source === "nablaz:record") return zero(t.policyHash) ? null : lc(t.policyHash);
  if (f.source === "nablaz:vault_payment") return zero(t.authorization?.grantIdFromLogs) ? null : lc(t.authorization.grantIdFromLogs);
  if (f.source === "metamask:redemption") return lc(t.delegationHash);
  if (["permission", "permission_event", "payment"].includes(KIND[f.source]!) && f.source !== "eip3009:authorized_transfer") return zero(t.permissionId) ? null : lc(t.permissionId);
  return null;
}
/** The other party of a fact, against `me` (the read's subject, or on the tx door the fact's own). */
function counterpartyOf(f: Fact, me: string): string | null {
  const t = f.terms;
  const other = (...xs: unknown[]) => xs.map(lc).find((x) => x !== null && !zero(x) && x !== me) ?? null;
  switch (f.source) {
    case "nablaz:record": return other(t.counterparty, t.writer);
    case "nablaz:vault_payment": return zero(t.payee) ? null : lc(t.payee);
    case "metamask:redemption": return other(t.delegator, t.delegate);
    case "coinbase:spend_permission_payment": case "metamask:delegation_payment": return other(t.payer, t.payee);
    case "agent_credit_lines": return lc(t.lender);
    case "eip3009:authorized_transfer": return lc(t.finalReceiver) ?? lc(t.intake);
    case "erc8004:feedback_grounding": return other(t.rater);
    default: return other(t.subject, t.grantee);
  }
}
function expectedTotals(b: Body, me: (f: Fact) => string) {
  const count = (key: (f: Fact) => string | null) => {
    const m: Record<string, number> = {};
    for (const f of b.facts) {
      const k = key(f);
      if (k !== null) m[k] = (m[k] ?? 0) + 1;
    }
    return m;
  };
  const sums = new Map<string, { count: number; sum: bigint }>();
  for (const f of b.facts.filter((x) => KIND[x.source] === "payment")) {
    const tok = lc(f.terms.token)!;
    const e = sums.get(tok) ?? { count: 0, sum: 0n };
    e.count++;
    e.sum += BigInt(String(f.terms.value ?? f.terms.amount ?? 0));
    sums.set(tok, e);
  }
  const blocks = b.facts.map((f) => BigInt(f.cite.block));
  return {
    facts: b.facts.length,
    byKind: count((f) => KIND[f.source]!),
    bySource: count((f) => f.source),
    byPermission: count(permissionOf),
    sums,
    counterparties: new Set(b.facts.map((f) => counterpartyOf(f, me(f))).filter((x) => x !== null)).size,
    first: blocks.reduce((a, x) => (x < a ? x : a)).toString(),
    last: blocks.reduce((a, x) => (x > a ? x : a)).toString(),
  };
}
function expectTotals(b: Body, me: (f: Fact) => string) {
  const e = expectedTotals(b, me);
  const t = b.totals;
  expect(t.facts).toBe(e.facts);
  expect(t.byKind).toEqual(e.byKind);
  expect(t.bySource).toEqual(e.bySource);
  expect(t.permissions).toBe(Object.keys(e.byPermission).length);
  expect(Object.fromEntries(t.byPermission.map((p: any) => [p.permissionId, p.count]))).toEqual(e.byPermission);
  expect(t.tokens).toBe(e.sums.size);
  expect(Object.fromEntries(t.byToken.map((x: any) => [x.token.toLowerCase(), { count: x.count, sum: BigInt(x.sum) }]))).toEqual(Object.fromEntries(e.sums));
  expect(t.counterparties).toBe(e.counterparties);
  expect([t.first.block, t.last.block]).toEqual([e.first, e.last]);
  expect(t.first.timestampUtc).toBe(b.facts.find((f) => f.cite.block === e.first)!.timestampUtc);
  expect(t.last.timestampUtc).toBe([...b.facts].reverse().find((f) => f.cite.block === e.last)!.timestampUtc);
  // Per permission and token: the payments under it.
  for (const p of t.byPermission) {
    const mine = b.facts.filter((f) => permissionOf(f) === p.permissionId && KIND[f.source] === "payment");
    const want = mine.reduce((a, f) => a + BigInt(String(f.terms.value ?? f.terms.amount)), 0n);
    expect(p.byToken.reduce((a: bigint, x: any) => a + BigInt(x.sum), 0n)).toBe(want);
    expect(p.byToken.reduce((a: number, x: any) => a + x.count, 0)).toBe(mine.length);
  }
}

describe("totals: what the full list sums to, computed in SQL", () => {
  it("the Base subject: 25 delegations, 25 redemptions, 3,160 payments, $19,240.11 USDC, 3,090 accounts", () => {
    expectTotals(full.big, () => BIG);
    const t = full.big.totals;
    expect(t.byKind).toEqual({ payment: 3160, permission: 25, redemption: 25 });
    expect(t.byToken).toEqual([{ token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, symbol: "USDC", count: 3160, sum: BIG_SUM.toString(), amount: "19240.11" }]);
    expect(t.counterparties).toBe(3090);
    expect(t.permissions).toBe(25);
  });
  it("a NablaZ account: its entries and vault payments, each grant a permission", () => {
    expectTotals(full.account, () => ACCOUNT);
    expect(full.account.totals.byKind).toEqual({ entry: 3, payment: 30 });
    expect(full.account.totals.permissions).toBe(2);
  });
  it("the transaction: 203 facts, each counted against its own subject", () => {
    expectTotals(full.tx, (f) => f.subject!);
    expect(full.tx.totals.byKind).toEqual({ payment: 101, permission: 1, redemption: 101 });
  });
  it("an off-chain writer's V3 statements: by kind, source, permission and counterparty, and no token at all", () => {
    expectTotals(full.writer, () => WRITER);
    const t = full.writer.totals;
    expect(t.byKind).toEqual({ entry: 45 });
    expect(t.bySource).toEqual({ "nablaz:record": 45 });
    expect([t.tokens, t.byToken]).toEqual([0, []]);
    expect(t.byPermission.map((p: any) => p.permissionId).sort()).toEqual([...POLICY].sort());
    expect(t.byPermission.every((p: any) => p.byToken.length === 0)).toBe(true);
    // The consented writer is a counterparty of the entries it wrote without one of their own.
    expect(t.counterparties).toBeGreaterThan(0);
    expect(full.writer.facts.filter((f) => f.terms.writer === CONSENTED).every((f) => f.shape === "e")).toBe(true);
    expect(full.writer.facts.filter((f) => f.terms.writer === WRITER).every((f) => f.shape === "f")).toBe(true);
  });
});

// ── 3. Paging ───────────────────────────────────────────────────────

async function walk(path: string, q: string): Promise<Body[]> {
  const pages: Body[] = [];
  let cursor: string | null = null;
  do {
    pages.push(await body(`${path}?${q}${cursor ? `&cursor=${cursor}` : ""}`));
    cursor = pages.at(-1)!.next ?? null;
    if (pages.length > 5000) throw new Error("no end");
  } while (cursor);
  return pages;
}
const key = (f: Fact) => `${f.cite.tx}:${f.cite.logIndex}:${f.source}`;

describe("paging: the whole list, no gap, no duplicate", () => {
  for (const [k, limit] of [["big", 200], ["big", 37], ["tx", 50], ["tx", 1], ["writer", 7], ["account", 4]] as const) {
    it(`${k} at limit=${limit}: the pages, put end to end, are the no-limit list`, async () => {
      const pages = await walk(PATH[k], `limit=${limit}`);
      const facts = pages.flatMap((p) => p.facts);
      expect(facts).toEqual(full[k].facts);
      expect(new Set(facts.map(key)).size).toBe(facts.length);
      expect(pages.every((p) => p.facts.length <= limit)).toBe(true);
      expect(pages.slice(0, -1).every((p) => p.facts.length === limit && typeof p.next === "string")).toBe(true);
      expect(pages.at(-1)!.next).toBeNull();
      for (const p of pages) {
        expect(Object.keys(p).indexOf("totals")).toBeLessThan(Object.keys(p).indexOf("facts"));
        expect(p.totals).toEqual(full[k].totals);
      }
    }, 120_000);
  }
  for (const [k, limit] of [["big", 200], ["account", 4]] as const)
    it(`${k}: a first page carries the subject-level blocks as the full read has them; a later page carries none`, async () => {
      const ps = await walk(PATH[k], `limit=${limit}`);
      const p1 = ps[0]!;
      const p2 = ps[1]!;
      for (const x of ["selfDealing", "exposure", "cShare"]) {
        expect(p1[x]).toEqual(full[k][x]);
        expect(x in p2).toBe(false);
      }
      if (k === "account") expect(full.account.selfDealing).not.toBeNull();
    });
  it("group=permission: permission by permission, each in log order, the unpermissioned last; groups give each one's whole size", async () => {
    const pages = await walk(PATH.big, "limit=200&group=permission");
    const facts = pages.flatMap((p) => p.facts);
    expect(facts.map(key).sort()).toEqual(full.big.facts.map(key).sort());
    const perms = facts.map(permissionOf);
    const seen: (string | null)[] = [];
    for (const p of perms) if (seen.at(-1) !== p) seen.push(p);
    expect(new Set(seen).size).toBe(seen.length); // each permission is one run
    expect(seen.at(-1)).toBeNull();
    expect(seen.slice(0, -1)).toEqual([...seen.slice(0, -1)].sort());
    const whole = Object.fromEntries(full.big.totals.byPermission.map((p: any) => [p.permissionId, p.count]));
    for (const p of pages) {
      expect(p.groups!.reduce((a, g) => a + g.onPage, 0)).toBe(p.facts.length);
      for (const g of p.groups!) {
        if (g.key !== null) expect(g.count).toBe(whole[g.key]);
        else expect(g.count).toBe(perms.filter((x) => x === null).length);
      }
    }
  }, 120_000);
  it("permission=<id>: exactly the facts under it, in log order, with its group", async () => {
    const id = full.big.totals.byPermission[3].permissionId as string;
    const pages = await walk(PATH.big, `limit=50&permission=${id.toUpperCase().replace("0X", "0x")}`);
    const facts = pages.flatMap((p) => p.facts);
    expect(facts).toEqual(full.big.facts.filter((f) => permissionOf(f) === id));
    expect(pages[0]!.groups![0]).toMatchObject({ by: "permission", key: id, count: facts.length });
  });
  it("group=date: the read's own order, each UTC day with its whole count", async () => {
    const pages = await walk(PATH.big, "limit=200&group=date");
    expect(pages.flatMap((p) => p.facts)).toEqual(full.big.facts);
    const days: Record<string, number> = {};
    for (const f of full.big.facts) days[f.timestampUtc!.slice(0, 10)] = (days[f.timestampUtc!.slice(0, 10)] ?? 0) + 1;
    for (const p of pages) for (const g of p.groups!) expect(g.count).toBe(days[g.key]);
  }, 120_000);
});

// ── 4. Errors and the time limit ─────────────────────────────────────

describe("parameters", () => {
  it("limit, cursor, group and permission are checked; without limit the others are refused", async () => {
    for (const q of ["limit=0", `limit=${READ_MAX_LIMIT + 1}`, "limit=1.5", "limit=abc", "limit=1&limit=2", "cursor=abc", "group=permission", "permission=0x01", "limit=5&cursor=@@", "limit=5&group=token", "limit=5&permission=xyz"])
      expect([q, (await get(`${PATH.big}?${q}`)).status]).toEqual([q, 400]);
    const c = (await body(`${PATH.big}?limit=5&group=permission`)).next!;
    expect((await get(`${PATH.big}?limit=5&cursor=${c}`)).status).toBe(400);
    expect((await get(`${PATH.tx}?limit=0`)).status).toBe(400);
  });
  it("parseReadPaging and the cursor", () => {
    expect(parseReadPaging({})).toBeNull();
    expect(parseReadPaging({ limit: ["200"] })).toEqual({ limit: 200, cursor: null, group: null, permission: null });
    const c = { mode: "p" as const, noPermission: 0 as const, permission: "0xab", block: 123n, logIndex: 4, rank: 5 };
    expect(decodeReadCursor(encodeReadCursor(c))).toEqual(c);
    expect(decodeReadCursor(Buffer.from("r1.c.0..1.2.9").toString("base64url"))).toBeNull();
    expect(decodeReadCursor(Buffer.from("r1.c.1..1.2.3").toString("base64url"))).toBeNull();
  });
  it("decimals: the verified-standard list's only", () => {
    expect([decimalOf("19240110000", 6), decimalOf("10000", 6), decimalOf("0", 6), decimalOf("1234567", 6)]).toEqual(["19240.11", "0.01", "0.00", "1.234567"]);
  });
});

describe("time limit (as GET /search's): every statement under statement_timeout; stopped is never partial", () => {
  it("the totals and page statements run in one transaction after SET LOCAL statement_timeout", async () => {
    harness.statements.length = 0;
    await body(`${PATH.big}?limit=10&group=permission`);
    expect(harness.statements[0]).toBe(timeoutSql(READ_STATEMENT_TIMEOUT_MS));
    expect(harness.statements.slice(1).map((s) => /grouping sets \(\(\), /.test(s) ? "totals" : /\nlimit 11$/.test(s) ? "page" : "groups")).toEqual(["totals", "page", "groups"]);
  });
  it("totals stopped on a no-limit read: the facts as before, totals null, and the note", async () => {
    harness.failStatement = /grouping sets \(\(\), /;
    try {
      for (const k of Object.keys(PATH) as (keyof typeof PATH)[]) {
        const b = await body(PATH[k]);
        expect(b.totals).toBeNull();
        expect(b.facts).toEqual(full[k].facts);
        expect(b.notes.at(-1)).toBe(READ_TOTALS_STOPPED);
      }
    } finally {
      harness.failStatement = null;
    }
  });
  for (const [what, re] of [["totals", /grouping sets \(\(\), /], ["page", /\nlimit \d+$/]] as const) {
    it(`${what} stopped on a page: 503, marked, no facts`, async () => {
      harness.failStatement = re;
      try {
        for (const path of [PATH.big, PATH.tx, PATH.writer]) {
          const r = await get(`${path}?limit=10`);
          expect(r.status).toBe(503);
          expect(r.headers.get(READ_TIMEOUT_HEADER)).toBe(READ_TIMEOUT_MARK);
          expect(await r.json()).toEqual({ error: READ_TIMEOUT_ERROR });
        }
      } finally {
        harness.failStatement = null;
      }
    });
  }
});
