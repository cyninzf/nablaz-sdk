// S255 search hardening (src/api/search.ts), before NABLAZ_SEARCH can be on: an amount or a prefix needs a time window
// of at most 31 days; every statement runs in one transaction under SET LOCAL statement_timeout, and a timeout is an
// error that says so, never an empty list; at most SEARCH_PROVIDER_CALLS provider calls for labels per search, each
// (chain, account, block) once, and a fact past the budget carries no label and says so; enrichment by group (one label
// history per chain and account, one cite and one signer query per chain); a fact whose key or set subject GET /read
// refuses (422) is withheld, with a note; 32-byte subjects kept with their form; at most SEARCH_MAX_CONCURRENT searches
// at once and one deadline over the statements and the enrichment. The per-caller rate limit is the front's
// (packages/mcp/test/unit/search-limit.test.ts). PGlite does not enforce statement_timeout (measured S255: a 200 ms
// limit, a 113 s statement, no cancel), so a timeout is Postgres's own error (57014) raised at the statement; the real
// limit is exercised on Postgres by scripts/search-preflight.ts's timed cases.

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHAINS } from "../../src/chains";
import { LABEL } from "../../src/labels";
import {
  LABEL_NOT_LOOKED_UP,
  SEARCH_BUSY_ERROR,
  SEARCH_CANONICAL_CALLS,
  SEARCH_DEADLINE_ERROR,
  SEARCH_DEADLINE_MS,
  SEARCH_MAX_CONCURRENT,
  SEARCH_PROVIDER_CALLS,
  SEARCH_REFUSALS,
  SearchDeadlineError,
  pastDeadline,
  planLabels,
  searchGate,
  searchSubjectOf,
  signerRefusal,
  withDeadline,
  SEARCH_MAX_WINDOW_DAYS,
  SEARCH_TIMEOUT_ERROR,
  SEARCH_TIMEOUT_HEADER,
  SEARCH_TIMEOUT_MARK,
  SEARCH_TIMEOUT_MS,
  SearchTimeoutError,
  WINDOW_REQUIRED,
  isStatementTimeout,
  parseSearch,
  runSearch,
  timeoutSql,
} from "../../src/api/search";
import { addr, genesisRow, hash, insert, openTestDb, recordRow, testDeps, vaultPaymentRow, type TestDb } from "./search-db";

const SERVED = [42161, 8453, 137, 10, 59144];
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
const P = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [v]]));
const parse = (o: Record<string, string>) => parseSearch(P(o), SERVED);
const ok = (o: Record<string, string>) => {
  const q = parse(o);
  if ("error" in q) throw new Error(`expected a query, got: ${q.error}`);
  return q;
};
const ASOF = new Map<number, bigint>([
  [42161, 530_000_000n],
  [8453, 39_200_000n],
  [137, 80_000_000n],
  [10, 140_000_000n],
  [59144, 26_000_000n],
]);
const timeoutError = () => {
  // As node-postgres throws it, wrapped as drizzle wraps a failed query.
  const pg = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014", severity: "ERROR" });
  return Object.assign(new Error("Failed query: select …"), { cause: pg });
};

// Seven vault payments on Arbitrum on Nov 10, each its own (account, block); before them, two record entries an account
// wrote about itself at one block (one lookup would serve both).
const NOV10 = utc("2026-11-10T12:00:00Z");
const ACCOUNTS = Array.from({ length: 7 }, (_, i) => addr(0xa000 + i));
const payments = ACCOUNTS.map((a, i) =>
  vaultPaymentRow({ chainId: 42161, block: 520_000_000n + BigInt(i), ts: NOV10 + BigInt(i), tx: hash(0xb000 + i), log: 0 }, { token: ARB_USDC, account: a, value: 3_000_000n }),
);
const SAME = addr(0xc0ffee);
const sameBlock = [1, 2].map((log) =>
  recordRow({ chainId: 42161, block: 519_999_900n, ts: NOV10 - 100n, tx: hash(0xd000), log }, { subject: SAME, writer: SAME, counterparty: addr(0x1), asset: ARB_USDC, amount: 4_000_000n }),
);
const A_LABEL = { label: "(a) within mandate by construction", shape: "a", canonicalImpl: true };

// Key and set subjects (record-v3.md R5) on Arbitrum (NablaRecordV3) on Sep 10: BAD's genesis preimage does not hash to its id (GET
// /read answers 422), GOOD's does, BARE has no signer rows (GET /read answers 200 with a note).
const SEP10 = utc("2026-09-10T12:00:00Z");
const [BAD, GOOD, BARE] = [hash(0x4b1), hash(0x4b2), hash(0x4b3)];
const V3 = Object.values(CHAINS).find((c) => c.chainId === 42161)!.nabla.NablaRecordV3!.toLowerCase();
const keyEntries = [BAD, GOOD, BARE].map((subject, i) =>
  recordRow({ chainId: 42161, block: 380_000_000n + BigInt(i), ts: SEP10 + BigInt(i), tx: hash(0xe000 + i), log: 0 }, { emitter: V3, subject, writer: addr(0x77), asset: addr(1), amount: 5n }),
);
const genesis = [
  genesisRow({ chainId: 42161, block: 379_000_000n, ts: SEP10 - 1000n, tx: hash(0xf001), log: 0, subject: BAD, emitter: V3 }, { idMatches: false }),
  genesisRow({ chainId: 42161, block: 379_000_001n, ts: SEP10 - 999n, tx: hash(0xf002), log: 0, subject: GOOD, emitter: V3 }),
];
// One account on Base on Oct 10: three vault payments at two blocks and two record entries it wrote about itself.
const OCT10 = utc("2026-10-10T12:00:00Z");
const ONE = addr(0x0e);
const oneAccount = [
  ...[0, 1, 2].map((i) =>
    vaultPaymentRow({ chainId: 8453, block: 36_000_000n + BigInt(i >> 1), ts: OCT10 + BigInt(i), tx: hash(0xa100 + i), log: i }, { token: addr(0x833), account: ONE, value: 7n }),
  ),
];
const oneAccountRecords = [0, 1].map((i) =>
  recordRow({ chainId: 8453, block: 36_000_000n, ts: OCT10, tx: hash(0xa200), log: 10 + i }, { subject: ONE, writer: ONE, counterparty: addr(0x1), asset: addr(0x833), amount: 7n }),
);

let t: TestDb;
beforeAll(async () => {
  t = await openTestDb();
  await insert(t, "vault_payments", [...payments, ...oneAccount]);
  await insert(t, "record_entries", [...sameBlock, ...keyEntries, ...oneAccountRecords]);
  await insert(t, "subject_signers", genesis);
});
afterAll(() => t?.close());

describe("1. a window is required with an amount or a prefix (S255)", () => {
  it("an amount alone, a prefix alone, or both without a window: refused, with the plain message", () => {
    for (const o of [
      { amountMin: "1", amountMax: "1.25" },
      { counterparty: "0xabcdef" },
      { amountMin: "1", amountMax: "1", counterparty: "0xabcdef" },
      { chain: "42161", token: "USDC", amountMin: "1", amountMax: "1" },
      { token: "USDC", counterparty: "0xabcdef" },
    ] as Record<string, string>[])
      expect(parse(o), JSON.stringify(o)).toEqual({ error: WINDOW_REQUIRED, status: 400 });
    expect(WINDOW_REQUIRED).toBe("an amount (amountMin, amountMax) or a counterparty prefix needs a time window: give from and to as well, at most 31 days apart");
  });
  it("with a window of at most 31 days they are searched; a longer one is refused as before", () => {
    expect(ok({ from: "2026-11-01", to: "2026-12-01", amountMin: "1", amountMax: "1.25" }).amount).not.toBeNull();
    expect(ok({ from: "2026-11-01", to: "2026-12-01", counterparty: "0xabcdef" }).counterparty).not.toBeNull();
    expect(parse({ from: "2026-11-01", to: "2026-12-02", counterparty: "0xabcdef" })).toEqual({ error: `the time window may be at most ${SEARCH_MAX_WINDOW_DAYS} days`, status: 400 });
  });
  it("a window alone, with or without chain and token, needs nothing more", () => {
    expect(ok({ from: "2026-11-01", to: "2026-12-01" }).window).not.toBeNull();
    expect(ok({ chain: "8453", token: "USDC", from: "2026-11-01", to: "2026-12-01" }).window).not.toBeNull();
  });
});

describe("2. a time limit on every statement (S255)", () => {
  it(`opens one transaction, bounds it first with SET LOCAL statement_timeout = ${SEARCH_TIMEOUT_MS}, and runs every search statement inside it`, async () => {
    const d = testDeps(t, ASOF);
    await runSearch(ok({ from: "2026-11-10", to: "2026-11-10", amountMin: "3", amountMax: "3" }), d);
    expect(d.transactions).toBe(1);
    expect(d.statements[0]).toBe("set local statement_timeout = 3000");
    expect(d.statements.length).toBeGreaterThan(1); // one per chain searched, after the bound
    expect(d.statements.slice(1).every((s) => s.startsWith("(select "))).toBe(true);
    expect(SEARCH_TIMEOUT_MS).toBe(3_000);
    expect(() => timeoutSql(0)).toThrow(/not a timeout/);
    expect(() => timeoutSql(1.5)).toThrow(/not a timeout/);
  });
  it("a statement stopped by the limit is the timeout error, never an empty answer", async () => {
    let n = 0;
    const d = testDeps(t, ASOF, new Map(), {
      onStatement: () => {
        if (++n === 3) throw timeoutError(); // the second chain's statement
      },
    });
    const run = runSearch(ok({ from: "2026-11-10", to: "2026-11-10" }), d);
    await expect(run).rejects.toBeInstanceOf(SearchTimeoutError);
    await expect(run).rejects.toThrow(SEARCH_TIMEOUT_ERROR);
  });
  it("the message says it took too long and to narrow the dates; it reports nothing", () => {
    expect(SEARCH_TIMEOUT_ERROR).toBe(
      "the search took too long (more than 3 s) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again",
    );
    expect([SEARCH_TIMEOUT_HEADER, SEARCH_TIMEOUT_MARK]).toEqual(["x-nablaz-search", "timeout"]);
    expect(SEARCH_REFUSALS).toEqual({ timeout: SEARCH_TIMEOUT_ERROR, deadline: SEARCH_DEADLINE_ERROR, busy: SEARCH_BUSY_ERROR });
  });
  it("only Postgres's query_canceled is a timeout; any other error passes through unchanged", async () => {
    expect(isStatementTimeout(timeoutError())).toBe(true);
    expect(isStatementTimeout({ code: "57014" })).toBe(true);
    expect(isStatementTimeout(new Error("canceling statement due to statement timeout"))).toBe(true);
    expect(isStatementTimeout(Object.assign(new Error("relation does not exist"), { code: "42P01" }))).toBe(false);
    expect(isStatementTimeout(undefined)).toBe(false);
    const boom = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const d = testDeps(t, ASOF, new Map(), { onStatement: (s) => { if (s.startsWith("(select")) throw boom; } });
    await expect(runSearch(ok({ from: "2026-11-10", to: "2026-11-10" }), d)).rejects.toBe(boom);
  });
  it("the front answers the reader's refusals with the same words (packages/mcp/src/search-limits.ts)", () => {
    const front = readFileSync(new URL("../../../mcp/src/search-limits.ts", import.meta.url), "utf8");
    for (const w of Object.values(SEARCH_REFUSALS)) expect(front).toContain(JSON.stringify(w));
    expect(front).toContain(`SEARCH_TIMEOUT_HEADER = "${SEARCH_TIMEOUT_HEADER}"`);
    expect(front).toContain(`SEARCH_TIMEOUT_MARK = "${SEARCH_TIMEOUT_MARK}"`);
  });
});

describe(`4. at most ${SEARCH_PROVIDER_CALLS} provider calls for labels, each (chain, account, block) once (S255)`, () => {
  const need = (i: number, block = BigInt(i), chainId = 42161) => ({ row: { id: `r${i}-${chainId}` }, chainId, account: addr(i) as never, block });

  it(`a chain's first label costs its ${SEARCH_CANONICAL_CALLS} canonical reads and one; each new (account, block) one; a repeat none`, () => {
    const needs = Array.from({ length: 8 }, (_, i) => need(i));
    const p = planLabels(needs);
    expect(p.calls).toBe(5);
    expect(p.take.map((n) => n.row)).toEqual(needs.slice(0, 3).map((n) => n.row));
    expect(p.skip.map((n) => n.row)).toEqual(needs.slice(3).map((n) => n.row));
    const same = planLabels([need(1, 10n), { ...need(1, 10n), row: { id: "again" } }, need(1, 11n)]);
    expect([same.calls, same.take.length, same.skip.length]).toEqual([4, 3, 0]);
    // A second chain's first label needs its own canonical reads: 3 + 3 > 5, so it is past the budget.
    const two = planLabels([need(1, 10n, 42161), need(2, 20n, 8453)]);
    expect([two.calls, two.take.length, two.skip.length]).toEqual([3, 1, 1]);
  });
  it("over the test database: the 3 newest accounts are labelled, the 4 older carry no label and the note, never (c)", async () => {
    const asked: string[] = [];
    const d = testDeps(t, ASOF, new Map(), { enrich: { labelHistory: async (c, a, rs) => (asked.push(`${c}-${a}-${rs.map((r) => r.blockNumber)}`), () => A_LABEL as never) } });
    const body = await runSearch(ok({ chain: "42161", from: "2026-11-10", to: "2026-11-10", amountMin: "3", amountMax: "3" }), d);
    expect(body.facts.map((f) => f.cite.tx)).toEqual([6, 5, 4, 3, 2, 1, 0].map((i) => hash(0xb000 + i)));
    expect(asked).toEqual([6, 5, 4].map((i) => `42161-${ACCOUNTS[i]}-${520_000_000 + i}`));
    expect(body.facts.slice(0, 3).map((f) => [f.label, f.shape])).toEqual(Array(3).fill([A_LABEL.label, "a"]));
    for (const f of body.facts.slice(3)) {
      expect([f.label, f.shape]).toEqual([null, null]);
      expect((f as { labelNote?: string }).labelNote).toBe(LABEL_NOT_LOOKED_UP);
      expect(f.label).not.toBe(LABEL.c);
    }
    expect(body.notes).toContain(`4 facts without a label: ${LABEL_NOT_LOOKED_UP}`);
    // No (c) "not determinable" note is written for a fact whose label was not looked up.
    expect(body.notes.some((n) => n.includes(LABEL.c))).toBe(false);
  });
  it("an account's own record entries past the budget are not read as self-statements (f)", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: { labelHistory: async () => () => A_LABEL as never } });
    // Newest first: the seven payments (three labelled, four past the budget), then the two entries (past it).
    const body = await runSearch(ok({ chain: "42161", from: "2026-11-10", to: "2026-11-10" }), d);
    const unl = body.facts.filter((f) => f.label === null);
    expect(unl.map((f) => f.source)).toEqual([...Array(4).fill("nablaz:vault_payment"), "nablaz:record", "nablaz:record"]);
    for (const f of unl) expect([f.shape, (f as { labelNote?: string }).labelNote]).toEqual([null, LABEL_NOT_LOOKED_UP]);
    expect(body.facts.filter((f) => f.shape === "f")).toEqual([]);
    expect(body.notes).toContain(`6 facts without a label: ${LABEL_NOT_LOOKED_UP}`);
  });
  it("the label note names the budget and where the label is given", () => {
    expect(LABEL_NOT_LOOKED_UP).toBe("label not looked up: a search makes at most 5 provider calls for NablaZ labels; GET /read/:chainId/:address gives this subject's label");
  });
  it("the route's provider client counts every call and refuses one past the budget (src/api/index.ts)", () => {
    const route = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    expect(route).toMatch(/if \(\+\+calls > SEARCH_PROVIDER_CALLS\) throw/);
    expect(route).toMatch(/cache\.set\(k, real\.getCode\(a\)\)/);
  });
});

describe("5. enrichment by group: queries per search (S255)", () => {
  it("one account's five rows at two blocks: one label history, one account query, the canonical reads once", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: {} });
    const body = await runSearch(ok({ chain: "8453", from: "2026-10-10", to: "2026-10-10" }), d);
    expect(body.facts).toHaveLength(5);
    expect(d.calls).toEqual({ rowsById: 2, nablaAccounts: 1, canonical: 1, labelHistory: 1 });
    // 2 canonical + 2 blocks = 4 provider calls, within the budget: nothing unlabelled.
    expect(body.facts.every((f) => !("labelNote" in f))).toBe(true);
    // SQL statements: the bound, then one per chain searched.
    expect(d.statements).toHaveLength(2);
  });
  it("five chains with rows: per chain at most one account query, one signer query and one cite query", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: { cites: async () => new Map() } });
    // Sep 10 on Arbitrum: three V3 entries about three key or set ids, two citing nothing.
    await runSearch(ok({ from: "2026-09-10", to: "2026-09-10" }), d);
    expect(d.calls.signerRows).toBe(1);
    expect(d.calls.nablaAccounts ?? 0).toBe(0); // key or set subjects carry no NablaZ account label
    expect(d.calls.labelHistory ?? 0).toBe(0);
  });
});

describe("6. a key or set subject GET /read refuses is withheld (S255, R5)", () => {
  it("signerRefusal is GET /read's 422: signer rows present and not displayable; none present is not refused", () => {
    expect(signerRefusal([])).toBeNull();
    const g = (x: Record<string, unknown>) => ({ ...genesisRow({ chainId: 10, block: 1n, ts: 1n, tx: hash(1), log: 0, subject: BAD, emitter: V3 }), ...x });
    expect(signerRefusal([g({ idMatches: false })])).toBe("the genesis preimage does not hash to this id; not displayed (R5)");
    expect(signerRefusal([g({ idMatches: null })])).toBe("the genesis preimage does not hash to this id; not displayed (R5)");
    expect(signerRefusal([g({}), g({ id: "second", logIndex: 1 })])).toBe("more than one SubjectGenesis for this id");
    expect(signerRefusal([g({ event: "CHANGED", seq: 1n })])).toBe("no SubjectGenesis indexed for this id");
    expect(signerRefusal([g({})])).toBeNull();
  });
  it("a genesis with idMatches false: its fact is withheld and a note says so; the others are served", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: {} });
    const body = await runSearch(ok({ chain: "42161", from: "2026-09-10", to: "2026-09-10" }), d);
    expect(body.facts.map((f) => f.subject)).toEqual([BARE, GOOD]);
    expect(body.facts.some((f) => f.subject === BAD)).toBe(false);
    expect(body.notes).toContain(
      `withheld: a fact about key or set subject 42161-${BAD}: the genesis preimage does not hash to this id; not displayed (R5); GET /read refuses this subject (422), so search does not serve its facts`,
    );
    expect(body.notes.some((n) => n.startsWith("nothing found"))).toBe(false);
  });
  it("only withheld facts: no 'nothing found' note, the withheld note alone says why", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: {} });
    const body = await runSearch(ok({ chain: "42161", from: "2026-09-10T12:00:00Z", to: "2026-09-10T12:00:00Z" }), d);
    expect(body.facts).toEqual([]);
    expect(body.notes.filter((n) => n.startsWith("withheld:"))).toHaveLength(1);
  });
});

describe("7. 32-byte subjects are kept, with their form (S255)", () => {
  it("a key or set id is the subject, named key-or-set, so it links to GET /read/:chainId/:id", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: {} });
    const body = await runSearch(ok({ chain: "42161", from: "2026-09-10", to: "2026-09-10" }), d);
    for (const f of body.facts) expect([f.subject, f.subjectField, (f as { subjectForm?: string }).subjectForm]).toEqual([f.subject, "subject", "key-or-set"]);
    expect(body.facts[0]!.subject).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it("an address is named address; anything else is no subject, with the reason", () => {
    expect(searchSubjectOf({ subject: GOOD.toUpperCase().replace("0X", "0x") }, "subject")).toEqual({ subject: GOOD, subjectField: "subject", subjectForm: "key-or-set" });
    expect(searchSubjectOf({ payer: ONE }, "payer")).toEqual({ subject: ONE, subjectField: "payer", subjectForm: "address" });
    expect(searchSubjectOf({ payer: "0x1234" }, "payer")).toEqual({ subject: null, subjectField: null, subjectReason: "the cited row has no payer address" });
  });
});

describe("8. one deadline over the statements and the enrichment; at most a few searches at once (S255)", () => {
  it(`the deadline is ${SEARCH_DEADLINE_MS / 1000} s; its refusal says to narrow the dates`, () => {
    expect(SEARCH_DEADLINE_MS).toBe(10_000);
    expect(SEARCH_DEADLINE_ERROR).toBe(
      "the search took too long (more than 10 s in all) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again",
    );
  });
  it("the statement limit never runs past the deadline", async () => {
    const d = testDeps(t, ASOF);
    await runSearch(ok({ chain: "42161", from: "2026-11-10", to: "2026-11-10" }), d, SEARCH_TIMEOUT_MS, Date.now() + 1_000);
    expect(Number(d.statements[0]!.split("= ")[1])).toBeLessThanOrEqual(1_000);
  });
  it("enrichment past the deadline: the deadline error, never a partial answer", async () => {
    const d = testDeps(t, ASOF, new Map(), { enrich: { labelHistory: async () => (await new Promise((r) => setTimeout(r, 120)), () => A_LABEL as never) } });
    await expect(runSearch(ok({ chain: "42161", from: "2026-11-10", to: "2026-11-10" }), d, SEARCH_TIMEOUT_MS, Date.now() + 60)).rejects.toBeInstanceOf(SearchDeadlineError);
  });
  it("a deadline already past stops before any search statement", async () => {
    const d = testDeps(t, ASOF);
    await expect(runSearch(ok({ chain: "42161", from: "2026-11-10", to: "2026-11-10" }), d, SEARCH_TIMEOUT_MS, Date.now() - 1)).rejects.toThrow(SEARCH_DEADLINE_ERROR);
    expect(d.statements.filter((s) => s.startsWith("(select"))).toEqual([]);
    expect(() => pastDeadline(10, 11)).toThrow(SearchDeadlineError);
    expect(() => pastDeadline(10, 10)).not.toThrow();
  });
  it("withDeadline rejects work that never ends, at the deadline", async () => {
    const s = Date.now();
    await expect(withDeadline(new Promise(() => {}), s + 30)).rejects.toBeInstanceOf(SearchDeadlineError);
    expect(Date.now() - s).toBeLessThan(1_000);
    await expect(withDeadline(Promise.resolve(7), s + 30_000)).resolves.toBe(7);
  });
  it(`at most ${SEARCH_MAX_CONCURRENT} at once; one more is refused, not queued; a slot frees on leave, once`, () => {
    expect(SEARCH_MAX_CONCURRENT).toBe(2);
    const g = searchGate();
    const a = g.tryEnter();
    const b = g.tryEnter();
    expect([!!a, !!b, g.tryEnter()]).toEqual([true, true, null]);
    a!();
    a!();
    expect(g.running).toBe(1);
    expect(g.tryEnter()).not.toBeNull();
    expect(g.tryEnter()).toBeNull();
    expect(SEARCH_BUSY_ERROR).toBe("search is busy (too many searches at once), so nothing was searched: try again in a few seconds");
  });
  it("the route refuses busy, timeout and deadline as marked 503s and frees its slot when the search ends", () => {
    const route = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    expect(route).toMatch(/const leave = searchSlots\.tryEnter\(\);\s*if \(!leave\) return refuse\("busy"\);/);
    expect(route).toMatch(/\)\.finally\(leave\);\s*body = await withDeadline\(work, deadline\);/);
    expect(route).toContain('if (e instanceof SearchTimeoutError) return refuse("timeout");');
    expect(route).toContain('if (e instanceof SearchDeadlineError) return refuse("deadline");');
  });
});
