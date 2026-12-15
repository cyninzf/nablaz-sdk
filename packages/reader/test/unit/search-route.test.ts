// S255 round 2, items 1 and 4: GET /search through the reader's own app (src/api/index.ts, so its route and its
// adapters, src/api/search-route.ts and src/api/label-history.ts), over PGlite with Ponder's DDL and a fake provider that
// counts every call (test/unit/search-route-harness.ts). Each searched fact of a NablaZ account, its own record entry or
// its vault payment, answers 200 with its label, equal to GET /read's fact for the same row, from the same app. The
// provider calls are counted as made: a same-block mandate change is two lookups, a V3 or authority-ignored row none,
// and past the budget a row carries no label and the note, never a 500.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getAddress, type Hex } from "viem";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./search-route-harness.ts")).ponderApi());

import { CHAINS } from "../../src/chains";
import { DEPENDENCY_FIELD_MANDATE } from "../../src/derive";
import { CURRENT_ACCOUNT_IMPL_LINEAGE, LABEL, initialMandateOf } from "../../src/labels";
import { LABEL_NOT_LOOKED_UP, SEARCH_CANONICAL_CALLS, SEARCH_PROVIDER_CALLS, SEARCH_TIMEOUT_HEADER } from "../../src/api/search";
import { SCHEMA, addr, hash, insert, recordRow, vaultPaymentRow } from "./search-db";
import { harness, provider, statusFetch } from "./search-route-harness";

const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const V4 = ARB.nabla.ConsumerAIMandateV4!.toLowerCase();
const V5 = ARB.nabla.ConsumerAIMandateV5!.toLowerCase();
const V3 = ARB.nabla.NablaRecordV3!.toLowerCase();
const ACCT = addr(0xacc7);
const OTHER = addr(0x0e7);
const M2 = addr(0x3a2d);
const CODE = { [V4]: "0x6004", [V5]: "0x6005", [M2]: "0x60aa" } as Record<string, Hex>;
const AS_OF = 600_000_000;
const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
const D1 = utc("2026-07-10T12:00:00Z");
const D2 = utc("2026-07-11T12:00:00Z");
const D3 = utc("2026-07-12T12:00:00Z");
const ev = (block: number, ts: bigint, log: number, tx = hash(0x7000 + block * 100 + log)) => ({ chainId: 42161, block: BigInt(block), ts, tx, log });

let app: { request: (url: string) => Response | Promise<Response> };
const saved = { search: process.env.NABLAZ_SEARCH, end: process.env.READER_END_BLOCK };

beforeAll(async () => {
  process.env.NABLAZ_SEARCH = "on";
  process.env.READER_END_BLOCK = String(AS_OF); // a bounded index: no background head reads
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  const t = harness.t!;
  for (const [a, c] of Object.entries(CODE)) provider.codes.set(a, c);
  provider.mandate = getAddress(V4);
  const evidence = (block: number, log: number) => ({ chainId: 42161, blockNumber: BigInt(block), blockTimestamp: D1 - 10_000n, txHash: hash(0x9000 + block), logIndex: log, reproduce: "x", reproduceGetLogs: "x" });
  await t.db.insert((await import("../../ponder.schema.ts")).accounts).values({ id: `42161-${ACCT}`, ...evidence(10, 0), account: ACCT, accountId: hash(1), owner: addr(9), viaFactory: true, viaRegistry: false });
  await t.db.insert((await import("../../ponder.schema.ts")).implementationHistory).values({
    id: `42161-${ACCT}-up`,
    ...evidence(11, 0),
    account: ACCT,
    source: "Upgraded",
    implementation: CURRENT_ACCOUNT_IMPL_LINEAGE[CURRENT_ACCOUNT_IMPL_LINEAGE.length - 1]!.toLowerCase(),
  });
  // D1: the account's own entry and its vault payment (each labelled), a V3 self-statement and an authority-ignored
  // entry of the same account (the self-statement label, no lookup), and another subject's entry about itself (no account).
  await insert(t, "record_entries", [
    recordRow(ev(1000, D1, 0), { subject: ACCT, writer: ACCT, counterparty: addr(0x51) }),
    recordRow(ev(1002, D1 + 2n, 0), { emitter: V3, subject: ACCT, writer: ACCT, digestAlg: 0, evidenceDigest: hash(0), occurredAt: 0n }),
    recordRow(ev(1003, D1 + 3n, 0), { subject: ACCT, writer: ACCT, authorityIgnored: true }),
    recordRow(ev(1004, D1 + 4n, 0), { subject: OTHER, writer: OTHER }),
    // D2: the mandate changes inside block 2000, between two payments of that block.
    recordRow(ev(2000, D2, 5), { subject: ACCT, writer: ACCT, kindName: "DEPENDENCY_SET", writerAuth: DEPENDENCY_FIELD_MANDATE, counterparty: M2 }),
  ]);
  await insert(t, "vault_payments", [
    vaultPaymentRow(ev(1001, D1 + 1n, 0), { account: ACCT }),
    vaultPaymentRow(ev(2000, D2, 3), { account: ACCT }),
    vaultPaymentRow(ev(2000, D2, 7), { account: ACCT }),
    // D3: four payments at four blocks: 2 canonical + 4 code hashes would pass the budget of 5.
    ...[0, 1, 2, 3].map((i) => vaultPaymentRow(ev(3000 + i, D3 + BigInt(i), 0), { account: ACCT })),
  ]);
}, 60_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of [["NABLAZ_SEARCH", saved.search], ["READER_END_BLOCK", saved.end]] as const) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

type Fact = { cite: { tx: string; logIndex: number }; label: string | null; shape: string | null; source: string; labelNote?: string; subject?: unknown; subjectField?: unknown; subjectForm?: unknown };
const get = async (path: string) => {
  const r = await app.request(`http://reader.test${path}`);
  return { status: r.status, mark: r.headers.get(SEARCH_TIMEOUT_HEADER), body: (await r.json()) as { facts: Fact[]; notes: string[]; more?: boolean } };
};
const searchOn = async (day: string) => {
  provider.calls.length = 0;
  const r = await get(`/search?chain=42161&from=${day}&to=${day}`);
  return { ...r, calls: [...provider.calls] };
};
/** GET /read's fact for the same row (same tx and log), the search-only subject keys left out. */
const readFacts = async () => (await get(`/read/42161/${ACCT}`)).body.facts;
const same = (read: Fact[], f: Fact) => {
  const { subject: _s, subjectField: _f, subjectForm: _m, ...rest } = f;
  const r = read.find((x) => x.cite.tx === f.cite.tx && x.cite.logIndex === f.cite.logIndex && x.source === f.source);
  expect(r, `GET /read has ${f.source} ${f.cite.tx}/${f.cite.logIndex}`).toBeDefined();
  expect(rest).toEqual(r);
};
const IMPL = CURRENT_ACCOUNT_IMPL_LINEAGE[CURRENT_ACCOUNT_IMPL_LINEAGE.length - 1]!;
/** The mandate the account was initialized with (src/labels.ts initialMandateOf): V5 for a V3_2 account, else V4. */
const INITIAL = initialMandateOf([IMPL], { accountV3_2: ARB.nabla.NablaAccountV3_2!, camV4: ARB.nabla.ConsumerAIMandateV4!, camV5: ARB.nabla.ConsumerAIMandateV5! }).toLowerCase();
const CANONICAL_READS = [`arbitrum-${V4}-${AS_OF}`, `arbitrum-${V5}-${AS_OF}`];

describe("1. the label adapter, through the real route (S255 round 2)", () => {
  it("an indexed account's own entry and its vault payment: 200, labelled (a), each equal to GET /read's fact for the row", async () => {
    const s = await searchOn("2026-07-10");
    expect(s.status).toBe(200);
    const own = s.body.facts.find((f) => f.source === "nablaz:record" && f.cite.logIndex === 0 && f.label === LABEL.withinMandate);
    const pay = s.body.facts.find((f) => f.source === "nablaz:vault_payment");
    expect([own?.shape, pay?.label, pay?.shape]).toEqual(["a", LABEL.withinMandate, "a"]);
    const read = await readFacts();
    for (const f of s.body.facts.filter((x) => x.subject === ACCT)) same(read, f);
  });
  it("the canonical hashes are read at the read block, each label's mandate at its row's block, each once", async () => {
    const s = await searchOn("2026-07-10");
    expect([...s.calls].sort()).toEqual([...CANONICAL_READS, `arbitrum-${INITIAL}-1000`, `arbitrum-${INITIAL}-1001`].sort());
    expect(s.calls).toHaveLength(SEARCH_CANONICAL_CALLS + 2);
  });
});

describe("4. labels: counted as made, never charged for a row that takes none (S255 round 2)", () => {
  it("(a) a V3 self-statement and an authority-ignored entry keep the self-statement label, as on GET /read, and cost nothing", async () => {
    const s = await searchOn("2026-07-10");
    const v3 = s.body.facts.find((f) => f.cite.tx === hash(0x7000 + 1002 * 100))!;
    const ignored = s.body.facts.find((f) => f.cite.tx === hash(0x7000 + 1003 * 100))!;
    for (const f of [v3, ignored]) expect([f.label, f.shape, f.labelNote]).toEqual([LABEL.f(ACCT as `0x${string}`), "f", undefined]);
    // Only the entry at block 1000 and the payment at 1001 needed a code hash.
    expect(s.calls).toHaveLength(SEARCH_CANONICAL_CALLS + 2);
    const read = await readFacts();
    same(read, v3);
    same(read, ignored);
  });
  it("(b) a same-block mandate change across two matched logs: two lookups at that block, counted as two", async () => {
    const s = await searchOn("2026-07-11");
    expect(s.status).toBe(200);
    const at = (log: number) => s.body.facts.find((f) => f.cite.logIndex === log)!;
    // Log 3, before the DEPENDENCY_SET at log 5: the initial mandate (canonical), (a). Log 5 itself: still the initial
    // one (a DEPENDENCY_SET counts from the next log). Log 7: M2, not a canonical CAM: (c).
    expect([at(3).shape, at(5).shape, at(7).shape]).toEqual(["a", "a", "c"]);
    expect(s.calls.filter((c) => c.endsWith("-2000")).sort()).toEqual([`arbitrum-${INITIAL}-2000`, `arbitrum-${M2}-2000`].sort());
    expect(s.calls).toHaveLength(SEARCH_CANONICAL_CALLS + 2);
    const read = await readFacts();
    for (const f of s.body.facts) same(read, f);
  });
  it(`(c) past ${SEARCH_PROVIDER_CALLS} calls the rest carry no label and the note; the request is a 200, never a 500`, async () => {
    const s = await searchOn("2026-07-12");
    expect(s.status).toBe(200);
    expect(s.calls).toHaveLength(SEARCH_PROVIDER_CALLS);
    // After block 2000 the mandate is M2 (not a canonical CAM): (c) "not determinable" where looked up.
    const shapes = s.body.facts.map((f) => [f.shape, f.labelNote ?? null]);
    expect(shapes).toEqual([["c", null], ["c", null], ["c", null], [null, LABEL_NOT_LOOKED_UP]]);
    expect(s.body.notes).toContain(`1 fact without a label: ${LABEL_NOT_LOOKED_UP}`);
    // The three labelled ones are GET /read's.
    const read = await readFacts();
    for (const f of s.body.facts.slice(0, 3)) same(read, f);
  });
});

describe("6. the reader's 503s on GET /search are all marked (S255 round 2)", () => {
  it("flag off: {\"ready\":false} marked off; no statement, no provider call", async () => {
    process.env.NABLAZ_SEARCH = "off";
    try {
      provider.calls.length = 0;
      const r = await get("/search?chain=42161&from=2026-07-10&to=2026-07-10");
      expect([r.status, r.mark, r.body]).toEqual([503, "off", { ready: false }]);
      expect(provider.calls).toEqual([]);
    } finally {
      process.env.NABLAZ_SEARCH = "on";
    }
  });
});
