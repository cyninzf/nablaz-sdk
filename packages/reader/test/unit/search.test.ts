// GET /search, record search (S254, src/api/search.ts): the parameters alone and combined, the bounds (31-day window,
// 6-character prefix, 1.25× amount range), no name parameter, the empty answer with the block each chain was checked at,
// facts that read exactly as on GET /read (an R11-lowered redemption and its payment included), the homepage example's
// Oct 25 2026 $0.01 payment, and an index under every arm. Run against PGlite with the DDL Ponder builds from
// ponder.schema.ts (test/unit/search-db.ts).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../ponder.schema";
import { STANDARD_TOKENS } from "../../src/standard-tokens";
import { paymentFacts, railFacts, recordFacts, redemptionFacts, R11_REASON, vaultPaymentFacts } from "../../src/api/read";
import {
  NOTHING_FOUND,
  REDEMPTIONS_NOT_BY_AMOUNT,
  SEARCH_LIMIT,
  SEARCH_PARAMS,
  SEARCH_SCOPE_NOTE,
  SEARCH_TABLES,
  UNITS_NOTE,
  parseSearch,
  parseUsd,
  parseUtc,
  prefixRange,
  runSearch,
  searchSql,
  usdNote,
  type SearchQuery,
} from "../../src/api/search";
import { withUtc } from "../../src/api/utc";
import type { NablaLabel } from "../../src/api/nabla-label";
import { addr, externalPaymentRow, hash, insert, openTestDb, railRow, readBack, recordRow, redemptionRow, testDeps, vaultPaymentRow, type TestDb } from "./search-db";

const SERVED = [42161, 8453, 137, 10, 59144];
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
const P = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [v]]));
const parse = (o: Record<string, string>) => parseSearch(P(o), SERVED);
const ok = (o: Record<string, string>) => {
  const q = parse(o);
  if ("error" in q) throw new Error(`expected a query, got: ${q.error}`);
  return q;
};
/** 31-day windows (S255: an amount or a prefix is matched only within one). */
const OCT = { from: "2026-10-01", to: "2026-10-31" };
const NOV = { from: "2026-11-01", to: "2026-11-30" };
const DEC = { from: "2026-12-01", to: "2026-12-31" };
const bad = (o: Record<string, string>) => {
  const q = parse(o);
  if (!("error" in q)) throw new Error(`expected an error for ${JSON.stringify(o)}`);
  return q.error;
};

// ── The homepage example (docs/runbooks/hosted-read.md, the featured test payment) ──
const HOME = {
  chainId: 42161,
  block: 518_234_369n,
  ts: utc("2026-10-25T20:00:58Z"),
  tx: "0x0ce09b201fd76ec8b439a23ef71b2204996c6ec57381d64495d77d7afb643ee0",
  log: 0,
};
const HOME_ACCOUNT = "0x8e65fa412e14c1859a9a278fdefde89a3c15b11c";
const HOME_VAULT = "0x46414cfb3f27735f2a9824abfb63699bf80ed001";
const HOME_PAYEE = "0x1633647e98534880807a4ea19862b9bb47a00645";
const homeRow = vaultPaymentRow(HOME, { token: ARB_USDC, vault: HOME_VAULT, account: HOME_ACCOUNT, payee: HOME_PAYEE, value: 10_000n, transferLogIndex: 1 });
const HOME_LABEL: NablaLabel = { label: "(a) within mandate by construction", shape: "a", canonicalImpl: true };

// ── An R11-lowered redemption and the Transfer beside it (Base, "last Tuesday", $12) ──
const TUE = { chainId: 8453, block: 39_100_000n, ts: utc("2026-12-08T15:00:00Z"), tx: hash(0xbeef) };
const R11_ROOT = "0xabcdef0000000000000000000000000000000011";
const R11_DELEGATE = "0x5e5e5e0000000000000000000000000000000013";
const R11_PAYEE = "0x7a7a7a0000000000000000000000000000000012";
const r11Redemption = redemptionRow({ ...TUE, log: 3 }, { rootDelegator: R11_ROOT, delegator: R11_ROOT, delegate: R11_DELEGATE, redeemer: R11_DELEGATE, rootCheck: "incomplete", windowTransfers: 1 });
const r11Payment = externalPaymentRow(
  { ...TUE, log: 2 },
  { payer: R11_ROOT, payee: R11_PAYEE, token: BASE_USDC, amount: 12_000_000n, redemptionTx: TUE.tx, assignment: "unverified-root", candidateRedemptions: [3], rootCheck: "incomplete" },
);

const ASOF = new Map<number, bigint>([
  [42161, 530_000_000n],
  [8453, 39_200_000n],
  [137, 80_000_000n],
  [10, 140_000_000n],
  [59144, 26_000_000n],
]);

let t: TestDb;
beforeAll(async () => {
  t = await openTestDb();
  await insert(t, "vault_payments", [homeRow]);
  // The reservation entry of the same flow (PAY_AUTHORIZED, amount 2 USDC), the account's own entry.
  await insert(t, "record_entries", [
    recordRow({ chainId: 42161, block: 518_233_895n, ts: utc("2026-10-25T19:57:00Z"), tx: hash(0x6f5a), log: 6 }, { subject: HOME_ACCOUNT, writer: HOME_ACCOUNT, counterparty: HOME_VAULT, asset: ARB_USDC, amount: 2_000_000n }),
  ]);
  await insert(t, "external_redemptions", [r11Redemption]);
  await insert(t, "external_payments", [r11Payment]);
  // A Base rail settlement on Oct 25 for $0.01 too (another chain, same day), and one the next day.
  await insert(t, "rail_settlements", [
    railRow({ chainId: 8453, block: 37_000_000n, ts: utc("2026-10-25T08:00:00Z"), tx: hash(0xa11), log: 4 }, { token: BASE_USDC, amount: 10_000n, authorizer: addr(0x21), intake: "0x1633640000000000000000000000000000000099", finalReceiver: addr(0x99) }),
    railRow({ chainId: 8453, block: 37_043_200n, ts: utc("2026-10-26T08:00:00Z"), tx: hash(0xa12), log: 4 }, { token: BASE_USDC, amount: 10_000n }),
  ]);
  // 25 Base delegation payments of $5 on Nov 2, one a self-transfer from a prefix-matched address, and one above the indexed block.
  await insert(t, "external_payments", [
    ...Array.from({ length: 25 }, (_, i) =>
      externalPaymentRow({ chainId: 8453, block: 38_000_000n + BigInt(i), ts: utc("2026-11-02T00:00:00Z") + BigInt(i * 2), tx: hash(0xc000 + i), log: 1 }, { token: BASE_USDC, amount: 5_000_000n }),
    ),
    externalPaymentRow({ chainId: 8453, block: 38_100_000n, ts: utc("2026-11-03T00:00:00Z"), tx: hash(0xd001), log: 1 }, { token: BASE_USDC, amount: 7_000_000n, payer: "0xfeed01000000000000000000000000000000beef", payee: "0xfeed01000000000000000000000000000000beef" }),
    externalPaymentRow({ chainId: 8453, block: 39_300_000n, ts: utc("2026-12-09T00:00:00Z"), tx: hash(0xd002), log: 1 }, { token: BASE_USDC, amount: 12_000_000n }),
    // A non-listed token on Polygon, matched in its smallest unit.
    externalPaymentRow({ chainId: 137, block: 79_000_000n, ts: utc("2026-11-20T00:00:00Z"), tx: hash(0xe001), log: 0 }, { token: addr(0x7777), amount: 123_456n }),
  ]);
});
afterAll(() => t?.close());

const search = (o: Record<string, string>, labels: Map<string, NablaLabel> = new Map()) => runSearch(ok(o), testDeps(t, ASOF, labels));
const ids = (body: { facts: { cite: { chainId: number; tx: string; logIndex: number } }[] }) => body.facts.map((f) => `${f.cite.chainId}-${f.cite.tx}-${f.cite.logIndex}`);
const strip = <T extends Record<string, unknown>>(f: T) => {
  const { subject: _s, subjectField: _f, subjectReason: _r, subjectForm: _sf, ownSubject: _o, ...rest } = f as Record<string, unknown>;
  return rest;
};

describe("parameters", () => {
  it("accepts exactly chain, from, to, amountMin, amountMax, token, counterparty", () => {
    expect([...SEARCH_PARAMS]).toEqual(["chain", "from", "to", "amountMin", "amountMax", "token", "counterparty"]);
  });

  it("accepts no name parameter, nor any other: a name is never matched", () => {
    for (const k of ["name", "q", "query", "company", "payeeName", "label", "text"]) {
      const e = bad({ [k]: "Acme Corp", from: "2026-10-25", to: "2026-10-25" });
      expect(e).toContain(`unknown parameter "${k}"`);
      expect(e).toContain("matches no name");
    }
  });

  it("a parameter given twice is refused", () => {
    expect(parseSearch({ from: ["2026-10-25", "2026-10-26"], to: ["2026-10-26"] }, SERVED)).toMatchObject({ error: 'parameter "from" given 2 times' });
  });

  it("needs at least one of a window, an amount or a counterparty: chain or token alone is not a search", () => {
    for (const o of [{}, { chain: "42161" }, { token: "USDC" }, { chain: "8453", token: BASE_USDC }] as Record<string, string>[]) expect(bad(o)).toMatch(/^give at least one of/);
  });

  it("chain alone narrows; an unserved chain is a 404", () => {
    expect(ok({ chain: "8453", from: "2026-10-25", to: "2026-10-25" }).chains).toEqual([8453]);
    expect(ok({ from: "2026-10-25", to: "2026-10-25" }).chains).toEqual(SERVED);
    expect(parse({ chain: "1", from: "2026-10-25", to: "2026-10-25" })).toEqual({ error: "chain 1 is not read here", status: 404 });
  });

  it("from and to: UTC dates are whole days, times are exact, both are required together", () => {
    expect(ok({ from: "2026-10-25", to: "2026-10-25" }).window).toEqual({ from: utc("2026-10-25T00:00:00Z"), to: utc("2026-10-25T23:59:59Z") });
    expect(ok({ from: "2026-10-25T19:00Z", to: "2026-10-25T20:30:15Z" }).window).toEqual({ from: utc("2026-10-25T19:00:00Z"), to: utc("2026-10-25T20:30:15Z") });
    expect(bad({ from: "2026-10-25" })).toMatch(/from and to go together/);
    expect(bad({ to: "2026-10-25" })).toMatch(/from and to go together/);
    expect(bad({ from: "2026-02-30", to: "2026-03-01" })).toMatch(/^from must be/);
    expect(bad({ from: "2026-10-25T10:00+02:00", to: "2026-10-26" })).toMatch(/^from must be/);
    expect(bad({ from: "last Tuesday", to: "2026-10-26" })).toMatch(/^from must be/);
    expect(bad({ from: "2026-10-26", to: "2026-10-25" })).toBe("to is before from");
    expect(parseUtc("2026-12-08", true)).toBe(utc("2026-12-08T23:59:59Z"));
  });

  it("the window is at most 31 days", () => {
    expect(ok({ from: "2026-10-01", to: "2026-10-31" }).window).not.toBeNull();
    expect(bad({ from: "2026-10-01", to: "2026-11-01" })).toBe("the time window may be at most 31 days");
    const from = "2026-10-01T00:00:00Z";
    const end = new Date(Date.parse(from) + 31 * 86_400_000 - 1000).toISOString().replace(".000", "");
    const over = new Date(Date.parse(from) + 31 * 86_400_000).toISOString().replace(".000", "");
    expect(ok({ from, to: end }).window).not.toBeNull();
    expect(bad({ from, to: over })).toBe("the time window may be at most 31 days");
  });

  it("amountMin and amountMax: dollars on the verified-standard list, both required, at most 1.25× apart", () => {
    const q = ok({ ...OCT, amountMin: "10", amountMax: "12.5" });
    expect(q.amount).toEqual({ min: 10_000_000n, max: 12_500_000n });
    expect(q.unit).toBe("usd");
    expect(q.chains).toEqual([42161, 8453]);
    expect(q.tokens).toEqual(new Map([[42161, [ARB_USDC]], [8453, [BASE_USDC]]]));
    expect(q.skipped.map((x) => x.chainId)).toEqual([137, 10, 59144]);
    expect(bad({ amountMin: "10", amountMax: "12.500001" })).toMatch(/^the amount range is too wide: amountMax may be at most 1.25 times amountMin/);
    expect(bad({ amountMin: "12", amountMax: "11" })).toBe("amountMax is below amountMin");
    expect(bad({ amountMin: "12" })).toMatch(/amountMin and amountMax go together/);
    expect(bad({ amountMin: "0.0000001", amountMax: "0.0000001" })).toMatch(/^amountMin must be dollars/);
    expect(bad({ amountMin: "$12", amountMax: "13" })).toMatch(/^amountMin must be dollars/);
    expect(bad({ chain: "137", amountMin: "12", amountMax: "13" })).toMatch(/^amounts without a token are in dollars/);
    expect(parseUsd("0.01")).toBe(10_000n);
    expect(parseUsd("12")).toBe(12_000_000n);
  });

  it("token: USDC by symbol where it is listed, a listed address on its own chain, any other address in its smallest unit", () => {
    // Dollars are read against native USDC (6 decimals) on Arbitrum One and Base; the other listed tokens are searched by address.
    expect(STANDARD_TOKENS.filter((e) => [ARB_USDC, BASE_USDC].includes(e.token.toLowerCase() as never)).map((e) => [e.chainId, e.symbol, e.decimals])).toEqual([[42161, "USDC", 6], [8453, "USDC", 6]]);
    expect(ok({ ...OCT, chain: "42161", token: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", amountMin: "5", amountMax: "5" }).unit).toBe("token-units");
    expect(ok({ token: "usdc", from: "2026-10-25", to: "2026-10-25" }).tokens).toEqual(new Map([[42161, [ARB_USDC]], [8453, [BASE_USDC]]]));
    // Bridged USDC.e calls itself USDC too; it is searched by its address, never as dollars.
    expect(ok({ ...OCT, chain: "42161", token: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", amountMin: "5", amountMax: "5" }).unit).toBe("token-units");
    expect(bad({ token: "DAI", from: "2026-10-25", to: "2026-10-25" })).toMatch(/^token DAI is not searched by symbol/);
    expect(bad({ chain: "137", token: "USDC", from: "2026-10-25", to: "2026-10-25" })).toMatch(/^USDC is searched by symbol only on chains 42161, 8453/);
    const listed = ok({ ...OCT, token: ARB_USDC.toUpperCase().replace("0X", "0x"), amountMin: "0.01", amountMax: "0.01" });
    expect([listed.chains, listed.unit]).toEqual([[42161], "usd"]);
    const raw = ok({ ...OCT, chain: "137", token: addr(0x7777), amountMin: "123456", amountMax: "123456" });
    expect([raw.unit, raw.amount]).toEqual(["token-units", { min: 123_456n, max: 123_456n }]);
    expect(bad({ chain: "137", token: addr(0x7777), amountMin: "1.5", amountMax: "1.5" })).toMatch(/smallest unit/);
    expect(bad({ token: "0x12", from: "2026-10-25", to: "2026-10-25" })).toMatch(/^token must be/);
  });

  it("counterparty: 0x and at least 6 hex characters; matched as the range [prefix, prefix + 1)", () => {
    expect(bad({ counterparty: "0x12345" })).toBe("counterparty must have at least 6 hex characters after 0x");
    expect(bad({ counterparty: "0x" })).toBe("counterparty must have at least 6 hex characters after 0x");
    expect(bad({ counterparty: "123456" })).toMatch(/^counterparty must be a hex prefix/);
    expect(bad({ counterparty: "0x12345g" })).toMatch(/^counterparty must be a hex prefix/);
    expect(bad({ counterparty: `0x${"1".repeat(65)}` })).toMatch(/^counterparty must be a hex prefix/);
    expect(ok({ ...OCT, counterparty: "0xABCDEF" }).counterparty).toEqual({ prefix: "0xabcdef", lo: "0xabcdef", hi: "0xabcdf0" });
    expect(prefixRange("0x12345f")).toEqual({ lo: "0x12345f", hi: "0x123460" });
    expect(prefixRange("0xffffff")).toEqual({ lo: "0xffffff", hi: null });
  });

  it("the SQL holds only validated literals", () => {
    const q = ok({ from: "2026-10-25", to: "2026-10-25", counterparty: "0xabcdef" });
    expect(() => searchSql(`x"; drop table y; --`, 42161, 1n, q)).toThrow(/not a schema name/);
    expect(() => searchSql("s", 42161, 1n, { ...q, counterparty: { prefix: "0x'", lo: "0x'", hi: null } } as SearchQuery)).toThrow(/not a lowercase hex literal/);
  });
});

describe("search over the test database", () => {
  it("the homepage example: from=to=2026-10-25, amountMin=amountMax=0.01 finds the Oct 25 2026 $0.01 payment, as GET /read serves it", async () => {
    const body = await search({ from: "2026-10-25", to: "2026-10-25", amountMin: "0.01", amountMax: "0.01" }, new Map([[homeRow.id, HOME_LABEL]]));
    expect(ids(body)).toEqual([`42161-${HOME.tx}-0`, `8453-${hash(0xa11)}-4`]);
    const f = body.facts[0]!;
    expect(f.cite).toMatchObject({ chainId: 42161, block: "518234369", tx: HOME.tx, logIndex: 0, time: String(HOME.ts) });
    expect(f.terms).toMatchObject({ value: "10000", token: ARB_USDC, payee: HOME_PAYEE, vault: HOME_VAULT });
    expect([f.subject, f.subjectField]).toEqual([HOME_ACCOUNT, "account"]);
    expect(f).toHaveProperty("ownSubject.label", "NablaZ's test account"); // src/api/own-subject.ts: this account is NablaZ's
    const [row] = await readBack(t, "vault_payments", [homeRow.id]);
    expect(strip(f)).toEqual(withUtc(vaultPaymentFacts([row], HOME_LABEL))[0]);
    expect(body.more).toBe(false);
    expect(body.notes).toEqual([SEARCH_SCOPE_NOTE, usdNote([42161, 8453]), REDEMPTIONS_NOT_BY_AMOUNT, ...[137, 10, 59144].map((c) => expect.stringContaining(`chain ${c} not searched`))]);
  });

  it("nothing found: an empty list with the block each chain was checked at, never a guess", async () => {
    const body = await search({ from: "2020-01-01", to: "2020-01-02" });
    expect(body.facts).toEqual([]);
    expect(body.more).toBe(false);
    expect(body.chains).toEqual(SERVED);
    expect(body.asOfBlock).toEqual({ "42161": "530000000", "8453": "39200000", "137": "80000000", "10": "140000000", "59144": "26000000" });
    expect(body.notes).toContain(NOTHING_FOUND);
  });

  it("an R11-lowered redemption is found by search and reads exactly as on GET /read, never upgraded", async () => {
    for (const o of [{ ...DEC, counterparty: "0xabcdef" }, { from: "2026-12-08", to: "2026-12-08" }, { ...DEC, counterparty: "0x5e5e5e", chain: "8453" }] as Record<string, string>[]) {
      const body = await search(o);
      const f = body.facts.find((x) => x.source === "metamask:redemption")!;
      expect(f, JSON.stringify(o)).toBeDefined();
      const [row] = await readBack(t, "external_redemptions", [r11Redemption.id]);
      expect(strip(f)).toEqual(withUtc(redemptionFacts([row]))[0]);
      expect(f.shape).toBe("c");
      expect(f.terms).toMatchObject({ rootCheck: "incomplete", enforcers: [] });
      expect(String(f.terms.reason)).toContain(R11_REASON.incomplete);
    }
  });

  it("the Transfer beside it ($12 last Tuesday) is found by amount and reads as on GET /read: no permission, the R11 reason", async () => {
    const body = await search({ from: "2026-12-08", to: "2026-12-08", amountMin: "11", amountMax: "13" });
    expect(ids(body)).toEqual([`8453-${TUE.tx}-2`]); // the redemption has no amount: not matched (the note says so)
    expect(body.notes).toContain(REDEMPTIONS_NOT_BY_AMOUNT);
    const [row] = await readBack(t, "external_payments", [r11Payment.id]);
    expect(strip(body.facts[0]!)).toEqual(withUtc(paymentFacts([row], new Map()))[0]);
    expect(body.facts[0]!.shape).toBe("c");
    expect(String(body.facts[0]!.terms.permission)).toContain("did not pass the verified-account check (R11)");
  });

  it("each parameter alone finds by its own column", async () => {
    // window alone: every kind on that day, newest first
    expect(ids(await search({ from: "2026-10-25", to: "2026-10-25" }))).toEqual([`42161-${HOME.tx}-0`, `42161-${hash(0x6f5a)}-6`, `8453-${hash(0xa11)}-4`]);
    // amount in a window (S255: an amount needs one): $0.01 on both listed chains, any day of October
    expect(ids(await search({ ...OCT, amountMin: "0.01", amountMax: "0.01" }))).toEqual([`8453-${hash(0xa12)}-4`, `42161-${HOME.tx}-0`, `8453-${hash(0xa11)}-4`]);
    // counterparty in a window (S255: a prefix needs one): either side, any kind (the vault is the record entry's counterparty and the payment's vault, not a party column of the payment)
    expect(ids(await search({ ...OCT, counterparty: "0x46414c" }))).toEqual([`42161-${hash(0x6f5a)}-6`]);
    expect(ids(await search({ ...OCT, counterparty: "0x163364" }))).toEqual([`42161-${HOME.tx}-0`, `8453-${hash(0xa11)}-4`]); // a payee, and a rail intake
    expect(ids(await search({ ...OCT, counterparty: "0x8e65fa" }))).toEqual([`42161-${HOME.tx}-0`, `42161-${hash(0x6f5a)}-6`]); // the account: payer and subject
  });

  it("combined: chain, window, token, amount and counterparty narrow together", async () => {
    expect(ids(await search({ chain: "42161", from: "2026-10-25", to: "2026-10-25", token: "USDC", amountMin: "0.01", amountMax: "0.01", counterparty: "0x8e65fa" }))).toEqual([`42161-${HOME.tx}-0`]);
    expect(ids(await search({ chain: "8453", from: "2026-10-25", to: "2026-10-25", token: "USDC", amountMin: "0.01", amountMax: "0.01", counterparty: "0x8e65fa" }))).toEqual([]);
    expect(ids(await search({ token: "USDC", from: "2026-10-25", to: "2026-10-25" }))).toEqual([`42161-${HOME.tx}-0`, `42161-${hash(0x6f5a)}-6`, `8453-${hash(0xa11)}-4`]);
    const raw = await search({ ...NOV, chain: "137", token: addr(0x7777), amountMin: "123456", amountMax: "123456" });
    expect(ids(raw)).toEqual([`137-${hash(0xe001)}-0`]);
    expect(raw.notes).toContain(UNITS_NOTE);
  });

  it("a long prefix never matches a shorter value that only sorts inside its range", async () => {
    // A 64-hex prefix p; the 20-byte address v is a proper prefix of p + 1, so p <= v < p + 1 without starting with p.
    const p = `0x${"ab".repeat(20)}${"ff".repeat(12)}`;
    const v = `0x${"ab".repeat(19)}ac`;
    expect(prefixRange(p).hi!.startsWith(v)).toBe(true);
    const row = recordRow({ chainId: 42161, block: 518_000_000n, ts: utc("2026-10-20T00:00:00Z"), tx: hash(0xf00d), log: 0 }, { subject: v, writer: v, counterparty: v });
    await insert(t, "record_entries", [row]);
    expect(ids(await search({ ...OCT, counterparty: p }))).toEqual([]);
    expect(ids(await search({ ...OCT, counterparty: v.slice(0, 10) }))).toEqual([`42161-${hash(0xf00d)}-0`]);
  });

  it("a row matching both sides is served once", async () => {
    const body = await search({ ...NOV, counterparty: "0xfeed01" });
    expect(ids(body)).toEqual([`8453-${hash(0xd001)}-1`]);
  });

  it("newest first, at most 20, more: true when cut; nothing above the indexed block", async () => {
    const body = await search({ from: "2026-11-02", to: "2026-11-02", amountMin: "5", amountMax: "5" });
    expect(body.facts).toHaveLength(SEARCH_LIMIT);
    expect(body.more).toBe(true);
    const times = body.facts.map((f) => BigInt(f.cite.time!));
    expect(times).toEqual([...times].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0)));
    expect(body.facts[0]!.cite.tx).toBe(hash(0xc000 + 24));
    // $12 on Dec 9 is at block 39,300,000, above Base's indexed 39,200,000
    expect(ids(await search({ from: "2026-12-09", to: "2026-12-09" }))).toEqual([]);
  });

  it("every fact kind reads as its GET /read builder makes it", async () => {
    const body = await search({ from: "2026-10-25", to: "2026-10-26" });
    const byTx = (tx: string) => body.facts.find((f) => f.cite.tx === tx)!;
    const [rail] = await readBack(t, "rail_settlements", [`8453-${hash(0xa12)}-4`]);
    expect(strip(byTx(hash(0xa12)))).toEqual(withUtc(railFacts([rail]))[0]);
    const [rec] = await readBack(t, "record_entries", [`42161-${hash(0x6f5a)}-6`]);
    // No label given here: the account's own entry reads as GET /read reads it for a subject that is not a NablaZ account.
    expect(strip(byTx(hash(0x6f5a)))).toEqual(withUtc(recordFacts([rec], null))[0]);
    expect(byTx(hash(0x6f5a))).toHaveProperty("ownSubject.label", "NablaZ's test account");
    expect(byTx(hash(0xa12))).not.toHaveProperty("ownSubject");
  });
});

describe("indexes: every arm of the statement has one", () => {
  const COLUMNS = Symbol.for("drizzle:Columns");
  const EXTRA_BUILDER = Symbol.for("drizzle:ExtraConfigBuilder");
  const EXTRA_COLUMNS = Symbol.for("drizzle:ExtraConfigColumns");
  // drizzle keeps a table's index builder under symbols its types do not declare: read them with Reflect.get (any).
  type Table = object;
  const indexesOf = (table: Table): string[][] => {
    const build: (c: unknown) => Record<string, { config: { columns: { name: string }[] } }> = Reflect.get(table, EXTRA_BUILDER);
    return Object.values(build(Reflect.get(table, EXTRA_COLUMNS))).map((i) => i.config.columns.map((c) => c.name));
  };
  /** An index whose first columns are exactly `lead` (as a set): equality on chain_id and a range on one more. */
  const led = (table: Table, lead: string[]) => indexesOf(table).some((ix) => ix.length >= lead.length && ix.slice(0, lead.length).every((n) => lead.includes(n)));
  const DRIZZLE: Record<string, Table> = {
    record_entries: s.recordEntries,
    vault_payments: s.vaultPayments,
    external_payments: s.externalPayments,
    rail_settlements: s.railSettlements,
    external_redemptions: s.externalRedemptions,
  };

  for (const [name, t] of Object.entries(SEARCH_TABLES)) {
    it(`${name}: time, amount and each party column`, () => {
      const table = DRIZZLE[name]!;
      expect(led(table, ["chain_id", "block_timestamp"]), `${name} time`).toBe(true);
      if (t.amount) expect(led(table, ["chain_id", t.token!, t.amount]), `${name} amount`).toBe(true);
      for (const side of t.sides) expect(led(table, ["chain_id", side]), `${name} ${side}`).toBe(true);
    });
  }

  it("the planner can serve each arm from an index alone (PGlite, sequential scans off)", async () => {
    await t.pg.exec("set enable_seqscan = off");
    try {
      for (const o of [
        { from: "2026-10-25", to: "2026-10-25" },
        { ...OCT, amountMin: "0.01", amountMax: "0.01" },
        { ...OCT, counterparty: "0x8e65fa" },
        { chain: "8453", from: "2026-12-01", to: "2026-12-31", token: "USDC", amountMin: "10", amountMax: "12.5", counterparty: "0x7a7a7a" },
      ] as Record<string, string>[]) {
        const q = ok(o);
        for (const c of q.chains) {
          const plan = (await t.pg.query<{ "QUERY PLAN": string }>(`explain ${searchSql("reader_search_test", c, ASOF.get(c)!, q)}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
          expect(plan, `${JSON.stringify(o)} chain ${c}\n${plan}`).not.toMatch(/Seq Scan/);
        }
      }
    } finally {
      await t.pg.exec("set enable_seqscan = on");
    }
  });
});
