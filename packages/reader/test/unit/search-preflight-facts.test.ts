// S257, the third check on the search preflight's route check (d) (scripts/search-preflight.ts): a picked row must be in
// GET /search's answer, from its table's source, with the label its row requires; a 200 alone passes nothing. Run here
// against the reader's own app (src/api/index.ts, its route and adapters) over PGlite, as test/unit/search-route.test.ts
// runs it, with the same parameters the preflight sends (one day, the row's party as the counterparty). Three classes:
// a NablaZ account's own entry and its vault payment (a NablaZ label (a)-(d)), and two V3 self-statements: a passkey
// subject's (32-byte id, the off-chain writer's case) and the account's own on V3 (exactly (f), never its NablaZ label).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./search-route-harness.ts")).ponderApi());

import { CHAINS } from "../../src/chains";
import { CURRENT_ACCOUNT_IMPL_LINEAGE, LABEL } from "../../src/labels";
import { checkFact, v3SelfStatementLabel, type PickedFact } from "../../scripts/search-preflight-facts";
import { SCHEMA, addr, hash, insert, recordRow, vaultPaymentRow } from "./search-db";
import { harness, provider, statusFetch } from "./search-route-harness";

const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const V4 = ARB.nabla.ConsumerAIMandateV4!.toLowerCase();
const V5 = ARB.nabla.ConsumerAIMandateV5!.toLowerCase();
const V3 = ARB.nabla.NablaRecordV3!.toLowerCase();
const ACCT = addr(0xacc7);
const PASSKEY = hash(0x5a55c0de); // a key subject's 32-byte id: an off-chain business's agent, signing with a passkey
const AS_OF = 600_000_000;
const DAY = "2026-07-10";
const D1 = BigInt(Date.parse(`${DAY}T12:00:00Z`) / 1000);
const ev = (block: number, log: number) => ({ chainId: 42161, block: BigInt(block), ts: D1 + BigInt(block - 1000), tx: hash(0x7000 + block), log });

let app: { request: (url: string) => Response | Promise<Response> };
const saved = { search: process.env.NABLAZ_SEARCH, end: process.env.READER_END_BLOCK };

beforeAll(async () => {
  process.env.NABLAZ_SEARCH = "on";
  process.env.READER_END_BLOCK = String(AS_OF);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  const t = harness.t!;
  provider.codes.set(V4, "0x6004");
  provider.codes.set(V5, "0x6005");
  provider.mandate = getAddress(V4);
  const S = await import("../../ponder.schema.ts");
  const evidence = (block: number) => ({ chainId: 42161, blockNumber: BigInt(block), blockTimestamp: D1 - 10_000n, txHash: hash(0x9000 + block), logIndex: 0, reproduce: "x", reproduceGetLogs: "x" });
  await t.db.insert(S.accounts).values({ id: `42161-${ACCT}`, ...evidence(10), account: ACCT, accountId: hash(1), owner: addr(9), viaFactory: true, viaRegistry: false });
  await t.db.insert(S.implementationHistory).values({ id: `42161-${ACCT}-up`, ...evidence(11), account: ACCT, source: "Upgraded", implementation: CURRENT_ACCOUNT_IMPL_LINEAGE[CURRENT_ACCOUNT_IMPL_LINEAGE.length - 1]!.toLowerCase() });
  await insert(t, "record_entries", [
    recordRow(ev(1000, 0), { subject: ACCT, writer: ACCT, counterparty: addr(0x51) }),
    recordRow(ev(1002, 1), { emitter: V3, subject: ACCT, writer: ACCT, digestAlg: 0, evidenceDigest: hash(0), occurredAt: 0n }),
    recordRow(ev(1003, 2), { emitter: V3, subject: PASSKEY, writer: PASSKEY, digestAlg: -16, evidenceDigest: hash(0xd16e57), occurredAt: 0n }),
  ]);
  await insert(t, "vault_payments", [vaultPaymentRow(ev(1001, 0), { account: ACCT })]);
}, 60_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of [["NABLAZ_SEARCH", saved.search], ["READER_END_BLOCK", saved.end]] as const) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

/** As the preflight asks: one day, the row's party as the counterparty. */
const search = async (party: string) => {
  const r = await app.request(`http://reader.test/search?chain=42161&from=${DAY}&to=${DAY}&counterparty=${party}`);
  expect(r.status).toBe(200);
  return (await r.json()) as { facts: any[] };
};
const OWN: PickedFact = { chainId: 42161, tx: ev(1000, 0).tx, logIndex: 0, source: "nablaz:record", subject: ACCT, expect: "nablaz-label" };
const VAULT: PickedFact = { chainId: 42161, tx: ev(1001, 0).tx, logIndex: 0, source: "nablaz:vault_payment", expect: "nablaz-label" };
const V3_ACCT: PickedFact = { chainId: 42161, tx: ev(1002, 1).tx, logIndex: 1, source: "nablaz:record", subject: ACCT, expect: "v3-self-statement", writer: ACCT, emitter: ARB.nabla.NablaRecordV3! };
const V3_KEY: PickedFact = { chainId: 42161, tx: ev(1003, 2).tx, logIndex: 2, source: "nablaz:record", subject: PASSKEY, expect: "v3-self-statement", writer: PASSKEY, emitter: ARB.nabla.NablaRecordV3! };

describe("search preflight (d), S257: each picked fact is found and its source and label checked", () => {
  it("an account's own entry and its vault payment: found by chain, tx and log; a NablaZ label", async () => {
    const b = await search(ACCT);
    for (const p of [OWN, VAULT]) expect(checkFact(b, p)).not.toMatch(/^FAIL/);
  });

  it("a V3 self-statement, the off-chain writer's case (a passkey subject): exactly (f), from NablaRecordV3", async () => {
    const b = await search(PASSKEY);
    expect(checkFact(b, V3_KEY)).toMatch(/^the fact at .*label "\(f\) self-statement — written by 0x[0-9a-f]{64} about itself"/);
  });

  it("a NablaZ account's own V3 entry: (f), never the account's label", async () => {
    const b = await search(ACCT);
    expect(checkFact(b, V3_ACCT)).not.toMatch(/^FAIL/);
    expect(b.facts.find((f) => f.cite.tx === V3_ACCT.tx).label).toBe(v3SelfStatementLabel(ACCT));
  });

  it("FAIL when the picked fact is not in the answer (another log index, another chain)", async () => {
    const b = await search(ACCT);
    expect(checkFact(b, { ...OWN, logIndex: 9 })).toMatch(/^FAIL: the selected fact .* is not in the answer/);
    expect(checkFact(b, { ...OWN, chainId: 8453 })).toMatch(/^FAIL: the selected fact/);
  });

  it("FAIL when it is served from another source, or names another subject", async () => {
    const b = await search(ACCT);
    expect(checkFact(b, { ...VAULT, source: "nablaz:record" })).toMatch(/^FAIL: .* served from nablaz:vault_payment, not nablaz:record/);
    expect(checkFact(b, { ...OWN, subject: addr(0xbad) })).toMatch(/^FAIL: .* names subject/);
  });

  it("FAIL on the wrong label: a V3 entry with a NablaZ label, an account fact with (f) or (e), a missing label", async () => {
    const b = await search(PASSKEY);
    const k = b.facts.find((f) => f.cite.tx === V3_KEY.tx);
    const as = (o: object) => ({ facts: [{ ...k, ...o }] });
    expect(checkFact(as({ label: LABEL.withinMandate, shape: "a" }), V3_KEY)).toMatch(/^FAIL: the V3 self-statement .* labelled "\(a\)/);
    expect(checkFact(as({ terms: { ...k.terms, emitter: ARB.nabla.NablaRecordV2 } }), V3_KEY)).toMatch(/^FAIL: .* names emitter/);
    const a = (await search(ACCT)).facts.find((f) => f.cite.tx === OWN.tx);
    const own = (o: object) => ({ facts: [{ ...a, ...o }] });
    expect(checkFact(own({ label: v3SelfStatementLabel(ACCT), shape: "f" }), OWN)).toMatch(/^FAIL: the account's fact .* not a NablaZ label/);
    expect(checkFact(own({ label: `${LABEL.e}: ${ACCT}`, shape: "e" }), OWN)).toMatch(/^FAIL: the account's fact/);
    expect(checkFact(own({ label: null, shape: null, labelNote: "budget" }), OWN)).toMatch(/^FAIL: .* carries no label \(budget\): nothing was verified/);
  });
});
