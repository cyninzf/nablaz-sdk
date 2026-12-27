// Every door that reads a record entry's counterparty, given 32-byte ones: the real NablaRecordV3 handler stores the
// entries, and the reader's own app (src/api/index.ts) serves them. None may cut the value or fail on it: GET /read
// (whole, paged, dated), the transaction page, the feed, the count, the search and a saved copy.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:registry", async () => ({ ponder: (await import("./handler-harness")).ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import { getAddress, keccak256, pad, stringToHex, type Hex } from "viem";
import * as schema from "../../ponder.schema.ts";
import { CHAINS } from "../../src/chains.ts";
import { countSql } from "../../src/api/count";
import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { buildSavedRead, parseSavedReadRequest } from "../../src/api/saved-read";
import { parseSearch, searchSql } from "../../src/api/search";
import { handlers, memoryDb } from "./handler-harness";
import { SCHEMA, addr, hash, insert } from "./search-db";
import { harness, provider, statusFetch } from "./read-route-harness";

type Row = Record<string, any>;
const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const V3 = "0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8";
const word = (x: Hex): Hex => pad(x, { size: 32 });
const Z32 = word("0x0");
const ZERO = "0x0000000000000000000000000000000000000000";
const ACCOUNT = addr(0x0e7) as Hex; // an account of NablaZ's
const SET = `0x${"5a".repeat(32)}` as Hex; // a key or set id
const WHOLE = keccak256(stringToHex("github.com/acme/app pull 4512 merged")); // a non-zero high part
const TICKET = word("0x01e240"); // a small off-chain id: its top 96 bits are zero
const PAYEE = addr(0x9a9) as Hex;
const T0 = 1_780_000_000n;
const AS_OF = 600_000_000;
const TX = hash(0x7171);

/** What each entry's counterparty is, as written (bytes32), and as it must be served. */
const ENTRIES: { subject: Hex; kind: string; written: Hex; served: Hex }[] = [
  { subject: ACCOUNT, kind: "ACTION_STATEMENT", written: WHOLE, served: WHOLE },
  { subject: ACCOUNT, kind: "ACTION_STATEMENT", written: TICKET, served: TICKET },
  { subject: ACCOUNT, kind: "PAY", written: WHOLE, served: WHOLE },
  { subject: ACCOUNT, kind: "PAY", written: word(PAYEE), served: PAYEE },
  { subject: ACCOUNT, kind: "GRANT_SET", written: WHOLE, served: WHOLE },
  { subject: ACCOUNT, kind: "DEPENDENCY_SET", written: WHOLE, served: WHOLE },
  { subject: ACCOUNT, kind: "CONTROLLER_ROTATED", written: WHOLE, served: WHOLE },
  { subject: ACCOUNT, kind: "IMPLEMENTATION_CHANGED", written: WHOLE, served: WHOLE },
  { subject: SET, kind: "ACTION_STATEMENT", written: TICKET, served: TICKET },
  { subject: SET, kind: "A_KIND_THE_READER_DOES_NOT_KNOW", written: word(PAYEE), served: word(PAYEE) },
];

let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const ENV: Record<string, string> = { NABLAZ_TX: "on", NABLAZ_FEED: "on", READER_END_BLOCK: String(AS_OF) };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
const get = async (path: string, init?: RequestInit): Promise<Row> => {
  const r = await app.request(`http://localhost${path}`, init);
  const text = await r.text();
  expect(r.status, path + " " + text.slice(0, 500)).toBe(200);
  return JSON.parse(text) as Row;
};

beforeAll(async () => {
  Object.assign(process.env, ENV);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  await import("../../src/index");
  app = (await import("../../src/api/index.ts")).default;
  provider.codes.set(ARB.nabla.ConsumerAIMandateV4!.toLowerCase(), "0x6004");
  provider.codes.set(ARB.nabla.ConsumerAIMandateV5!.toLowerCase(), "0x6005");
  provider.mandate = getAddress(ARB.nabla.ConsumerAIMandateV5!);
  const { db, rows } = memoryDb();
  for (const [n, e] of ENTRIES.entries())
    await handlers.get("NablaRecordV3:RecordEntryV3")!({
      event: {
        args: {
          subject: word(e.subject), kind: keccak256(stringToHex(e.kind)), writer: word(e.subject), writerAuth: Z32, counterparty: e.written, counterpartyAuth: Z32,
          policyHash: Z32, policyVersion: 0, asset: ZERO, amount: 5n, amountCommitment: Z32, obligationRef: Z32, source: Z32, occurredAt: 0n, digestAlg: 0,
          evidenceDigest: Z32, citesRecord: ZERO, citesSubject: Z32, citesSeq: 0n, time: T0, seq: BigInt(n),
        },
        log: { address: V3, topics: [hash(1), word(e.subject), hash(2), hash(3)], logIndex: n },
        block: { number: 540_000_000n, timestamp: T0 },
        transaction: { hash: TX, from: ACCOUNT },
      },
      context: { chain: { id: 42161 }, db, client: {} },
    });
  await insert(harness.t!, "record_entries", rows(schema.recordEntries));
  // A 32-byte counterparty names no account: no derived row is about it.
  expect(rows(schema.counterparties).map((r) => r.counterparty)).toEqual([PAYEE]);
  for (const t of [schema.grants, schema.implementationHistory]) expect(rows(t)).toEqual([]);
  await harness.t!.db.insert(schema.accounts).values({ id: `42161-${ACCOUNT}`, chainId: 42161, blockNumber: 1n, blockTimestamp: 1n, txHash: hash(9), logIndex: 0, reproduce: "x", reproduceGetLogs: "x", account: ACCOUNT, accountId: Z32, owner: ACCOUNT, viaFactory: true, viaRegistry: false } as never);
  // The account runs NablaZ's own current implementation, so its controller and its shares are worked out.
  await harness.t!.db.insert(schema.implementationHistory).values({ id: `42161-${hash(9)}-1`, chainId: 42161, blockNumber: 1n, blockTimestamp: 1n, txHash: hash(9), logIndex: 1, reproduce: "x", reproduceGetLogs: "x", account: ACCOUNT, source: "Upgraded", implementation: ARB.nabla.NablaAccountV3_2!.toLowerCase() } as never);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  Object.assign(provider, { mandate: null });
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

const served = (b: Row) => new Map(b.facts.filter((f: Row) => f.source === "nablaz:record").map((f: Row) => [f.cite.logIndex, [f.terms.counterparty, f.terms.counterpartyForm]]));
const expected = (pick: (e: (typeof ENTRIES)[number]) => boolean) => new Map(ENTRIES.flatMap((e, n) => (pick(e) ? [[n, [e.served, e.served.length === 42 ? "address" : "bytes32"]] as const] : [])));

describe("a 32-byte counterparty, at every door", () => {
  it("GET /read, whole, paged and dated: every value whole, for the account and for the key", async () => {
    for (const subject of [ACCOUNT, SET]) {
      const want = expected((e) => e.subject === subject);
      expect(served(await get(`/read/42161/${subject}`))).toEqual(want);
      expect(served(await get(`/read/42161/${subject}?limit=20`))).toEqual(want);
      expect(served(await get(`/read/42161/${subject}`, { headers: { [SERVE_HEADER]: SERVE_DATED } }))).toEqual(want);
    }
  });

  it("the account's own blocks are still worked out: the payee named by 32 bytes is one party, and no controller is guessed", async () => {
    const b = await get(`/read/42161/${ACCOUNT}`);
    expect(b.selfDealing, JSON.stringify(b.notes)).toMatchObject({ settlements: 2, distinctCounterparties: 2, controller: "not determinable" });
  });

  it("the transaction page: every entry, whole, each value once", async () => {
    for (const path of [`/read/42161/tx/${TX}`, `/read/42161/tx/${TX}?limit=20`]) expect(served(await get(path))).toEqual(expected(() => true));
  });

  it("the feed and the count take the grant whose grantee is 32 bytes", async () => {
    const f = await get("/feed?limit=50");
    expect(f.items.map((i: Row) => [i.kind, i.logIndex])).toEqual([["grant", 4]]);
    const n = await harness.t!.pg.query<Row>(countSql(SCHEMA, "record_entries", T0 - 1n, T0 + 1n));
    expect(n.rows.map((r) => [r.k, Number(r.n)])).toEqual([["GRANT_SET", 1]]);
  });

  it("the search finds an entry by the start of its 32-byte counterparty, and by the whole of it", async () => {
    for (const prefix of [WHOLE.slice(0, 10), WHOLE]) {
      const q = parseSearch({ chain: ["42161"], from: ["2026-05-20"], to: ["2026-06-10"], counterparty: [prefix] }, [42161]);
      if ("error" in q) throw new Error(q.error);
      const r = await harness.t!.pg.query<Row>(searchSql(SCHEMA, 42161, BigInt(AS_OF), q));
      expect([...new Set(r.rows.map((x) => x.log_index))].sort()).toEqual(ENTRIES.flatMap((e, i) => (e.served === WHOLE ? [i] : [])));
    }
  });

  it("a saved copy holds each value as GET /read serves it", async () => {
    const body = await get(`/read/42161/${ACCOUNT}`);
    const r = await buildSavedRead({
      request: parseSavedReadRequest({ subject: ACCOUNT, kind: "statement", from: "2026-05-01T00:00:00Z", to: "2026-07-01T00:00:00Z" }) as never,
      now: 1_790_000_000n,
      networks: [{ chainId: 42161, name: "arbitrum", ok: true, checkpoint: { block: String(AS_OF), time: "1790000000" }, body }] as never,
      writerLast: async () => null,
    });
    if ("error" in r) throw new Error(r.error);
    const doc = r.doc as Row;
    expect(doc.actions.length).toBeGreaterThan(0);
    const text = JSON.stringify(doc);
    for (const v of [WHOLE, TICKET]) expect(text).toContain(v);
    expect(text).not.toContain(`"0x${WHOLE.slice(-40)}"`);
    expect(text).not.toContain(`"0x${TICKET.slice(-40)}"`);
  });
});
