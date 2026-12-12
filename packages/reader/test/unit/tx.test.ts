// R-S219-6, R-S226-4: GET /read/:chainId/tx/:txHash, the any-hash door (src/api/tx.ts), against injected rows and
// chain lookups. The queries themselves need the tx_hash indexes of the next schema event; the door is off until then.

import { describe, expect, it } from "vitest";
import { NOT_READY, TX_ENV, TX_HASH, TX_RAILS_NOT_DETERMINABLE, TX_RECEIPT_SEARCHED, TX_SCOPE_NOTE, TX_SEARCHED, TX_SUBJECT_FIELD, railAuthorizers, readTx, subjectOf, txEnabled, type TxDeps, type TxRows } from "../../src/api/tx";
import { creditLineFacts, paymentFacts, permissionFacts, railFacts, recordFacts, redemptionFacts, vaultPaymentFacts } from "../../src/read";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import { withUtc } from "../../src/api/utc";
import type { NablaLabel } from "../../src/labels";
import { bannedHits } from "../../lib/wording";

const H = `0x${"ab".repeat(32)}`;
const HU = `0x${"AB".repeat(32)}`; // the same hash, upper case
const A = "0x00000000000000000000000000000000000000aa";
const W = "0x00000000000000000000000000000000000000bb";
const ev = (chainId: number, logIndex: number) => ({ chainId, blockNumber: 100n, blockTimestamp: 1_700_000_000n, txHash: H, logIndex, reproduce: "cast", reproduceGetLogs: "{}" });
const record = (l: number, writer: string) => ({ id: `r-${l}`, ...ev(42161, l), kindName: "PAY", subject: A, writer, kind: "0x01", writerAuth: "0x", counterparty: "0x", counterpartyAuth: "0x", policyHash: "0x", policyVersion: 1n, asset: "0x", amount: 7n, obligationRef: "0x", seq: 1n });
const vpay = (l: number) => ({ id: `v-${l}`, ...ev(42161, l), account: A, vault: "0x01", payee: "0x02", value: 9n, token: "0x03", nonce: "0x", submitter: "0x04", transferLogIndex: l + 1, fundingEntryId: null, settlements: 1, settlementOrdinalInTx: 0, settlementsInTx: 1, calls: null, callsStatus: "x", envelopeExpiry: 1_800_000_000n });
const perm = (l: number) => ({ id: "42161-spm-0xp1", ...ev(42161, l), source: "spm", subject: A, grantee: "0x05", permissionId: "0xp1", shape: "a", label: "(a) allowance, per period", terms: { start: 1_700_000_000, end: 1_800_000_000 }, status: "approved", useCount: 3 });
const xpay = (l: number, pid: string | null) => ({ id: `x-${l}`, ...ev(42161, l), source: "spm", payer: A, payee: "0x06", token: "0x07", amount: 11n, permissionId: pid, redemptionTx: null, redemptionLogIndex: null });
const red = (l: number) => ({ id: `d-${l}`, ...ev(42161, l), label: "(b) x", shape: "b", rootDelegator: A, redeemer: "0x08", delegate: "0x08", delegator: A, authority: "0x", hop: 0, delegationHash: "0x09", hadTransfer: false, enforcers: [] });
const credit = (l: number) => ({ id: `c-${l}`, ...ev(42161, l), label: "(e) lender", lender: "0x0a", agentId: 1n, loanId: 2n, kind: "Borrowed", party: A, principal: 5n, fee: 1n, dueAt: 1_800_000_000n });

const NONE: TxRows = { records: [], vaultPayments: [], permissions: [], payments: [], redemptions: [], creditLines: [], rails: [], paymentPermissions: new Map() };
const LABEL: NablaLabel = { shape: "a", label: "(a) NablaZ account, canonical", canonicalImpl: true };

/** Deps that record every call; `block` is the chain lookup's answer (an Error is thrown). */
function fake(o: { rows?: TxRows; asOf?: bigint | null; block?: bigint | "pending" | null | Error; label?: NablaLabel | null } = {}) {
  const calls: string[] = [];
  const deps: TxDeps = {
    asOfBlock: async () => (calls.push("asOf"), o.asOf === undefined ? 1_000n : o.asOf),
    rows: async (h, ceiling) => (calls.push(`rows ${h} <= ${ceiling}`), o.rows ?? NONE),
    labelOf: async (a, b) => (calls.push(`label ${a} ${b}`), o.label ?? null),
    txBlock: async (h) => {
      calls.push(`txBlock ${h}`);
      if (o.block instanceof Error) throw o.block;
      return o.block === undefined ? null : o.block;
    },
  };
  return { calls, deps };
}
const run = (f: ReturnType<typeof fake>, chainId = "42161", txHash = H, enabled = true) =>
  readTx({ chainId, txHash }, { enabled, chainIds: [42161, 8453, 137], deps: () => f.deps });
/** A served fact without the door's subject fields: the GET /read fact (R-S231-8). */
const strip = ({ subject: _s, subjectField: _f, ...rest }: Record<string, unknown>) => rest;
const ser = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

describe("flag", () => {
  it("off unless NABLAZ_TX is exactly \"on\"", () => {
    expect(TX_ENV).toBe("NABLAZ_TX");
    expect(txEnabled({})).toBe(false);
    for (const v of ["", "off", "true", "1", "ON", " on"]) expect(txEnabled({ NABLAZ_TX: v }), v).toBe(false);
    expect(txEnabled({ NABLAZ_TX: "on" })).toBe(true);
  });

  it("off: 503 {\"ready\":false} for any chain or hash, before any query or chain lookup", async () => {
    for (const [chain, hash] of [["42161", H], ["1", H], ["42161", "nope"]] as const) {
      const f = fake({ rows: { ...NONE, records: [record(0, A)] } });
      expect(await run(f, chain, hash, false)).toEqual({ status: 503, body: NOT_READY });
      expect(f.calls).toEqual([]);
    }
    expect(JSON.stringify(NOT_READY)).toBe(`{"ready":false}`);
  });

  it("the route hands the door the env flag and the enabled chains (src/api/index.ts)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    const route = src.slice(src.indexOf('app.get("/read/:chainId/tx/:txHash"'));
    expect(route.slice(0, route.indexOf("\n});"))).toContain("{ enabled: txEnabled(), chainIds: enabledChains().map((x) => x.chainId), deps }");
    // Registered before the subject route.
    expect(src.indexOf('app.get("/read/:chainId/tx/:txHash"')).toBeLessThan(src.indexOf('app.get("/read/:chainId/:address"'));
  });
});

describe("hit", () => {
  it("every searched table's rows become the subject page's facts, citations and one-liners unchanged, in log order", async () => {
    const p = perm(1);
    const rows: TxRows = {
      records: [record(5, W)], // another writer's entry: an attestation, no label read
      vaultPayments: [vpay(3)],
      permissions: [p],
      payments: [xpay(2, "0xp1")],
      redemptions: [red(4)],
      creditLines: [credit(0)],
      rails: [],
      paymentPermissions: new Map([[p.id, p]]),
    };
    const f = fake({ rows, label: LABEL });
    const a = await run(f, "42161", HU);
    expect(a.status).toBe(200);
    const body = a.body as { txHash: string; chainId: number; asOfBlock: string; facts: { cite: { logIndex: number } }[]; notes: string[] };
    expect([body.txHash, body.chainId, body.asOfBlock]).toEqual([H, 42161, "1000"]);
    const expected = withUtc([
      ...creditLineFacts(rows.creditLines),
      ...permissionFacts(rows.permissions),
      ...paymentFacts(rows.payments, rows.paymentPermissions),
      ...vaultPaymentFacts(rows.vaultPayments, LABEL),
      ...redemptionFacts(rows.redemptions),
      ...recordFacts(rows.records, null),
    ]);
    // The GET /read facts unchanged; the door adds only subject and subjectField (R-S231-8).
    expect(ser(body.facts).map(strip)).toEqual(ser(expected));
    expect(body.facts.map((x) => x.cite.logIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const x of body.facts as unknown as { cite: { tx: string; block: string; chainId: number } }[]) expect(x.cite).toMatchObject({ tx: H, block: "100", chainId: 42161 });
    // UTC siblings as on the subject page (R-S205-5).
    expect(JSON.stringify(ser(body.facts))).toContain("dueAtUtc");
    expect(body.notes[0]).toBe(TX_SCOPE_NOTE);
    // The hash is looked up lower-case; the label read only for the account whose own row it is; no chain lookup on a hit.
    expect(f.calls).toEqual(["asOf", `rows ${H} <= 1000`, `label ${A} 1000`]);
  });

  it("an account's own record entry carries its NablaZ label, as on the subject page; a (c) label is noted", async () => {
    const c: NablaLabel = { shape: "c", label: "(c) not determinable", canonicalImpl: false, reason: "no Upgraded event seen for the account" };
    const rows = { ...NONE, records: [record(0, A)] };
    const a = await run(fake({ rows, label: c }));
    const body = a.body as { facts: unknown[]; notes: string[] };
    expect(ser(body.facts).map(strip)).toEqual(ser(withUtc(recordFacts(rows.records, c))));
    expect(ser(body.facts)[0]).toMatchObject({ subject: A, subjectField: "subject" });
    expect(body.notes).toContain(`NablaZ label for 0x00000000000000000000000000000000000000AA: (c) not determinable (no Upgraded event seen for the account)`);
  });
});

// R-S231-8: each kind's subject is a column of its own cited row, lower-case; always present.
const M = "0x00000000000000000000000000000000000000Cc"; // mixed case: served lower-case
const R = "0x00000000000000000000000000000000000000dd"; // a root delegator that is not this hop's delegator
describe("subject (R-S231-8)", () => {
  const p = { ...perm(1), subject: M };
  const rows: TxRows = {
    records: [{ ...record(5, W), subject: M }],
    vaultPayments: [{ ...vpay(3), account: M }],
    permissions: [p],
    payments: [{ ...xpay(2, "0xp1"), payer: M }],
    redemptions: [{ ...red(4), rootDelegator: R, delegator: M }],
    creditLines: [{ ...credit(0), party: M }],
    rails: [],
    paymentPermissions: new Map([[p.id, p]]),
  };
  const served = async () => ((await run(fake({ rows, label: LABEL }))).body as { facts: Record<string, unknown>[] }).facts;

  it("every kind: subject is the ruled column, lower-case, and subjectField names it", async () => {
    const want: Record<string, string> = {
      agent_credit_lines: "party",
      "coinbase:spend_permission": "subject",
      "coinbase:spend_permission_payment": "payer",
      "nablaz:vault_payment": "account",
      "metamask:redemption": "delegator",
      "nablaz:record": "subject",
    };
    const facts = await served();
    expect(facts.map((f) => [f.source, f.subject, f.subjectField])).toEqual(facts.map((f) => [f.source, M.toLowerCase(), want[f.source as string]]));
    expect(facts).toHaveLength(6);
  });

  it("redemption: this hop's delegator, never the root delegator (R-S231-4)", async () => {
    const red = (await served()).find((f) => f.source === "metamask:redemption")!;
    expect(red.subject).toBe(M.toLowerCase());
    expect(red.subject).not.toBe(R);
    expect(TX_SUBJECT_FIELD.redemptions).toBe("delegator");
  });

  it("two-party kinds take /feed's choice (src/api/feed.ts): permission subject, payment payer", () => {
    expect([TX_SUBJECT_FIELD.permissions, TX_SUBJECT_FIELD.payments, TX_SUBJECT_FIELD.records, TX_SUBJECT_FIELD.vaultPayments]).toEqual(["subject", "payer", "subject", "account"]);
  });

  it("a kind without a subject column: null for both fields and a reason, never an absent field", () => {
    expect(subjectOf({ x: 1 }, null, "the feedback names an agentId, not an account")).toEqual({ subject: null, subjectField: null, subjectReason: "the feedback names an agentId, not an account" });
    expect(subjectOf({}, null)).toEqual({ subject: null, subjectField: null, subjectReason: "this kind names no subject account" });
    expect(subjectOf({ party: null }, "party")).toEqual({ subject: null, subjectField: null, subjectReason: "the cited row has no party address" });
    expect(subjectOf({ party: "0x05" }, "party")).toMatchObject({ subject: null, subjectField: null });
    // Serialized, the null keys stay: JSON keeps null, unlike undefined.
    expect(JSON.stringify(subjectOf({}, null))).toContain('"subject":null');
  });
});

describe("a hash the record does not hold: 404, the body says why (S222)", () => {
  const body404 = async (o: Parameters<typeof fake>[0]) => {
    const f = fake(o);
    const a = await run(f);
    expect(a.status).toBe(404);
    return { body: a.body as Record<string, unknown>, calls: f.calls };
  };

  it("unknown-hash: the chain has no such transaction", async () => {
    const { body, calls } = await body404({ block: null });
    expect(body).toEqual({ error: `chain 42161 has no transaction ${H}`, reason: "unknown-hash", txBlock: null, txHash: H, chainId: 42161, asOfBlock: "1000", notes: [TX_SCOPE_NOTE] });
    expect(calls).toEqual(["asOf", `rows ${H} <= 1000`, `txBlock ${H}`]);
  });

  it("not-indexed: above the indexed block, or pending", async () => {
    expect((await body404({ block: 1_001n })).body).toMatchObject({ error: `tx ${H} is at block 1001; chain 42161 is indexed up to 1000`, reason: "not-indexed", txBlock: "1001" });
    expect((await body404({ block: "pending" })).body).toMatchObject({ error: `tx ${H} is pending, in no block yet`, reason: "not-indexed", txBlock: null });
  });

  it("no-fact: at or below the indexed block, anchoring no fact the record holds", async () => {
    expect((await body404({ block: 1_000n })).body).toMatchObject({ error: `the record holds no fact anchored by tx ${H} (block 1000, indexed up to 1000)`, reason: "no-fact", txBlock: "1000" });
  });

  it("not-determinable: the chain lookup failed; no RPC text reaches the body", async () => {
    const { body } = await body404({ block: new Error("HTTP request failed. URL: https://rpc.example/key-123") });
    expect(body.reason).toBe("not-determinable");
    expect(JSON.stringify(body)).not.toMatch(/rpc\.example|key-123|HTTP request/);
  });

  it("the four reasons are distinct, and no body uses a banned word", async () => {
    const bodies = await Promise.all([null, 1_001n, 1_000n, new Error("x")].map(async (block) => (await body404({ block })).body));
    expect(new Set(bodies.map((b) => b.reason))).toEqual(new Set(["unknown-hash", "not-indexed", "no-fact", "not-determinable"]));
    expect(bannedHits(JSON.stringify(bodies) + TX_SCOPE_NOTE)).toEqual([]);
  });
});

describe("other answers", () => {
  it("an unread chain: GET /read's own {\"error\":\"chain N is not read here\"}, byte for byte, nothing queried", async () => {
    const f = fake();
    const a = await run(f, "1");
    expect([a.status, JSON.stringify(a.body)]).toEqual([404, `{"error":"chain 1 is not read here"}`]);
    expect(JSON.stringify((await run(fake(), "abc")).body)).toBe(`{"error":"chain abc is not read here"}`);
    expect(f.calls).toEqual([]);
  });

  it("not a hash: 400, nothing queried", async () => {
    for (const h of ["0x12", `${H}00`, H.slice(2), `0x${"zz".repeat(32)}`, ""]) {
      const f = fake();
      expect(await run(f, "42161", h), h).toEqual({ status: 400, body: { error: "not a transaction hash" } });
      expect(f.calls).toEqual([]);
    }
    expect(TX_HASH.test(H) && TX_HASH.test(HU)).toBe(true);
  });

  it("no checkpoint yet: 503, as GET /read", async () => {
    const f = fake({ asOf: null });
    expect(await run(f)).toEqual({ status: 503, body: { error: "indexer has no checkpoint for this chain yet" } });
    expect(f.calls).toEqual(["asOf"]);
  });

  it("the searched tables are the six the subject page renders from rows alone (the next schema event's tx_hash indexes)", () => {
    expect([...TX_SEARCHED]).toEqual(["record_entries", "vault_payments", "external_permissions", "external_payments", "external_redemptions", "credit_line_events"]);
  });
});

describe("S251 finding 9: the block ceiling", () => {
  it("the rows query gets the read's block, and a row above it is never served, whatever the database returned", async () => {
    const above = { ...record(5, A), id: "r-above", blockNumber: 1_001n };
    const f = fake({ asOf: 1_000n, rows: { ...NONE, records: [record(0, A), above], vaultPayments: [{ ...vpay(1), blockNumber: 1_001n }] } });
    const a = await run(f);
    expect(f.calls).toContain(`rows ${H} <= 1000`);
    expect(a.status).toBe(200);
    const facts = (a.body as { facts: { cite: { block: string } }[] }).facts;
    expect(facts.map((x) => x.cite.block)).toEqual(["100"]);
    expect(facts.every((x) => BigInt(x.cite.block) <= 1_000n)).toBe(true);
  });

  it("a hash whose only rows are above the read's block answers as not indexed yet, never with those rows", async () => {
    const f = fake({ asOf: 1_000n, block: 1_001n, rows: { ...NONE, records: [{ ...record(0, A), blockNumber: 1_001n }] } });
    const a = await run(f);
    expect(a.status).toBe(404);
    expect(a.body).toMatchObject({ reason: "not-indexed", txBlock: "1001" });
  });

  it("every row query of GET /read and of the tx door carries the ceiling (source)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    const part = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from) + from.length));
    const scoped = [
      part("async function controllerInput(", "/** The NablaZ label of an account"),
      part('app.get("/read/:chainId/tx/:txHash"', "// P-GTM-4: a read served at a door"),
      part('app.get("/read/:chainId/:address"', "\napp.get(") || src.slice(src.indexOf('app.get("/read/:chainId/:address"')),
    ];
    let n = 0;
    for (const body of scoped) {
      expect(body.length).toBeGreaterThan(100);
      // Each query: from its .from( to the end of its statement (the next ";" or the next query).
      for (const m of body.matchAll(/\.from\(([A-Za-z]+)\)/g)) {
        const rest = body.slice(m.index!);
        const end = Math.min(...[rest.indexOf(";"), rest.indexOf(".from(", 1)].filter((i) => i > 0));
        expect(rest.slice(0, end), `${m[1]} at ${src.indexOf(rest.slice(0, 80))}`).toMatch(/atOrBelow\(|inRead\(/);
        n++;
      }
    }
    expect(n).toBeGreaterThanOrEqual(25);
  });
});

describe("S251 finding 23: the tx door finds rail settlements, as the subject page does", () => {
  const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const AUTH = "0x00000000000000000000000000000000000000Ee";
  const rail = (l: number) => ({
    id: `rail-${l}`, chainId: 8453, blockNumber: 100n, blockTimestamp: 1_700_000_000n, txHash: H, logIndex: l, token: USDC_BASE.toLowerCase(), authorizer: AUTH.toLowerCase(),
    nonce: `0x${"0c".repeat(32)}`, amount: 1_000_000n, intake: "0x00000000000000000000000000000000000000f1", transferLogIndex: l + 1, finalReceiver: null, finalLogIndex: null,
    forwardHops: 0, executor: "0x00000000000000000000000000000000000000f2", executorKind: "tx.from", executorLogIndex: null,
  });

  it("the receipt's AuthorizationUsed logs on the rail token name the authorizers, each once, lower-case", () => {
    const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as `0x${string}`;
    const logs = [
      { address: USDC_BASE, topics: [AUTHORIZATION_USED_TOPIC, pad(AUTH), pad("0x01")] },
      { address: USDC_BASE.toLowerCase(), topics: [AUTHORIZATION_USED_TOPIC, pad(AUTH), pad("0x02")] },
      { address: "0x00000000000000000000000000000000000000aa", topics: [AUTHORIZATION_USED_TOPIC, pad(W), pad("0x03")] }, // another token
      { address: USDC_BASE, topics: [`0x${"dd".repeat(32)}`, pad(W)] }, // another event
    ] as { address: string; topics: `0x${string}`[] }[];
    expect(railAuthorizers(logs, USDC_BASE)).toEqual([AUTH.toLowerCase()]);
    expect(TX_RECEIPT_SEARCHED).toEqual(["rail_settlements"]);
  });

  it("a rail settlement in the tx is served as the subject page's fact, its subject the authorizer", async () => {
    const f = fake({ rows: { ...NONE, rails: [rail(7)] } });
    const a = await run(f, "8453");
    expect(a.status).toBe(200);
    const body = a.body as { facts: Record<string, unknown>[]; notes: string[] };
    expect(body.facts.map(strip)).toEqual(ser(withUtc(railFacts([rail(7)]))));
    expect(body.facts[0]).toMatchObject({ subject: AUTH.toLowerCase(), subjectField: "authorizer" });
    expect(TX_SUBJECT_FIELD.rails).toBe("authorizer");
    expect(body.notes[0]).toBe(TX_SCOPE_NOTE);
    expect(TX_SCOPE_NOTE).toContain("EIP-3009 rail settlements");
  });

  it("an unreadable receipt is said, never read as no rail settlement; a rail above the read's block is dropped", async () => {
    const hit = await run(fake({ rows: { ...NONE, records: [record(0, W)], rails: null } }));
    expect((hit.body as { notes: string[] }).notes).toContain(TX_RAILS_NOT_DETERMINABLE);
    const miss = await run(fake({ rows: { ...NONE, rails: null }, block: 50n }));
    expect(miss.status).toBe(404);
    expect((miss.body as { notes: string[] }).notes).toEqual([TX_SCOPE_NOTE, TX_RAILS_NOT_DETERMINABLE]);
    const above = await run(fake({ asOf: 99n, block: 100n, rows: { ...NONE, rails: [rail(7)] } }), "8453");
    expect(above.status).toBe(404);
  });

  it("the door reads rails by (chain, authorizer from the receipt, tx), under the ceiling (source)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    const door = src.slice(src.indexOf('app.get("/read/:chainId/tx/:txHash"'), src.indexOf("// P-GTM-4: a read served at a door"));
    expect(door).toMatch(/getTransactionReceipt\(\{ hash: h \}\)/);
    expect(door).toMatch(/inArray\(railSettlements\.authorizer, authorizers\), eq\(railSettlements\.txHash, h\), atOrBelow\(railSettlements, ceiling\)/);
  });
});
