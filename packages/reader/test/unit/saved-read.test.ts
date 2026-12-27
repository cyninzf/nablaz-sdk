// S261: SAVED READ v0 (src/api/saved-read.ts) through the reader's own app (test/unit/read-route-harness.ts): POST
// /saved-read freezes a read from GET /read's own answers; GET /saved-read/<id> serves the frozen bytes, whose SHA-256 is
// the id. Cases: an entry read, a month statement, an empty period, an incomplete source, an
// unlinked action, the Dec 4 grant (used 11.81 · expired · remaining 0, cited) and an off-chain writer (the door's
// nablaz.write/1 entries on NablaRecordV3, test/fixtures/s261-offchain-writer.json). And no cap: 2,501 actions, 2,501 ids.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());
// The write connection, over the same database; once the rows are in, the reader's own sessions are read-only, as on Ponder's pool.
vi.mock("pg", async () => {
  const { harness } = await import("./read-route-harness.ts");
  return (await import("./saved-read-pg.ts")).fakePg(() => harness.t!.pg);
});

import { getAddress, type Hex } from "viem";
import fx from "../fixtures/s257-permission-terms.json";
import ux from "../fixtures/s261-permission-exposure.json";
import ow from "../fixtures/s261-offchain-writer.json";
import testRead from "../fixtures/test-account-read.json";
import * as s from "../../ponder.schema.ts";
import { CHAINS } from "../../src/chains.ts";
import { NOT_DETERMINABLE, type Fact } from "../../src/api/read.ts";
import {
  ALSO_CITES_POLICY,
  ENTRY_NO_PERIOD,
  OFFCHAIN_COVERAGE_BASIS,
  OFFCHAIN_LATER_ENTRY,
  SAVED_READ_AT_ONCE,
  SAVED_READ_BODY_TOO_LARGE,
  SAVED_READ_BUSY,
  SAVED_READ_CALLER_DAY_BYTES,
  SAVED_READ_DAY_BYTES,
  SAVED_READ_DAY_FULL,
  SAVED_READ_MAX_BYTES,
  SAVED_READ_MAX_FACTS,
  SAVED_READ_PERIOD_TOO_LONG,
  SAVED_READ_RATE_LIMITED,
  SAVED_READ_RECORD_TOO_LARGE,
  SAVED_READ_SHARE_FULL,
  SAVED_READ_SITE_FULL,
  SAVED_READ_SITE_PER_DAY,
  SAVED_READ_SITE_PER_MINUTE,
  SAVED_READ_VISITOR_LIMITED,
  SAVED_READ_VISITOR_SHARE_FULL,
  OPEN_FAILED,
  SAVE_FAILED,
  VISITOR_HEADER,
  SAVED_READ_TOO_LARGE,
  STORAGE_SQL,
  readSavedReadStorage,
  reportSavedReadDayFull,
  reportSavedReadStorage,
  savedReadLimiter,
  savedReadStorageEvent,
  savedReadStorageMetrics,
  EVENT_TIME_LOG,
  EVENT_TIME_RECORDING,
  EVENT_TIME_STATED,
  NO_PERMISSION,
  SAVED_READ_ENV,
  SET_BEFORE_PERIOD,
  STORAGE_MISSING,
  WRITE_NOT_SET_UP,
  NETWORK_NOT_READ,
  buildSavedRead,
  citedPermission,
  epochOfUtc,
  jcs,
  parseSavedReadRequest,
  previousMonth,
} from "../../src/api/saved-read.ts";
import { SCHEMA, genesisRow, hash, insert, recordRow } from "./search-db";
import { harness, provider } from "./read-route-harness";
import { SAVED_READ_DB_ENV, SAVED_READ_ROLE } from "../../src/api/saved-read-store.ts";
import { asOperator, down, opened, readOnly, role } from "./saved-read-pg";

const READ = Number(fx.readBlock.number);
const READ_TIME = Number(fx.readBlock.time); // 2026-12-18T01:10:45Z
const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const BASE = Object.values(CHAINS).find((c) => c.chainId === 8453)!;
const AG = fx.grants.dec4.subject.toLowerCase();
const GRANT_SET = "0xc3614105222c21f89722bcfd686df1b0f5e6e8dc0a5b015244577d91e7a4e897";
const PAY = "0x8b21758feaef617b6cd3aee4f30364f0287b0431b340f76fb21150ccbd700c66";
const MIGRATION = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations/s261-0001-saved-reads.sql"), "utf8");
const BULK = `0x${"b0".repeat(32)}`; // a writer with 2,501 entries
const sec = (utc: string) => epochOfUtc(utc)!;

/** Ponder's /status per chain name: { number, timestamp }; a chain left out has no checkpoint. */
const status: Record<string, { number: number; timestamp: number }> = {};
const realFetch = globalThis.fetch;
const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(typeof url === "string" || url instanceof URL ? url : url.url);
  if (u.pathname !== "/status") return realFetch(url, init);
  return new Response(JSON.stringify(Object.fromEntries(Object.entries(status).map(([k, b]) => [k, { block: b }]))), { status: 200, headers: { "content-type": "application/json" } });
};

let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const saved = { end: process.env.READER_END_BLOCK, chains: process.env.READER_CHAINS, flag: process.env[SAVED_READ_ENV] };

// Each call from its own client IP (the front's internal header), so the per-IP limit is tested on its own.
let ipN = 0;
const post = async (body: unknown, ip = `198.51.100.${++ipN}`) => {
  const r = await app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": ip }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
/** POST, then GET the id: the frozen bytes, checked against the id, and the document. */
const freeze = async (body: unknown) => {
  const p = await post(body);
  expect(p.status, JSON.stringify(p.body).slice(0, 1500)).toBe(201);
  expect(p.body.url).toBe(`https://nablaz.io/r/${p.body.id}`);
  const g = await app.request(`http://localhost/saved-read/${p.body.id}`);
  expect(g.status).toBe(200);
  const bytes = await g.text();
  expect(createHash("sha256").update(bytes, "utf8").digest("hex")).toBe(p.body.id);
  const doc = JSON.parse(bytes);
  expect(jcs(doc)).toBe(bytes);
  // Count of actions = count of ids, always.
  expect(doc.counts.actions).toBe(doc.actions.length);
  expect(new Set(doc.actions.map((a: any) => a.id)).size).toBe(doc.actions.length);
  expect(doc.counts.ids).toBe(doc.actions.length);
  return { id: p.body.id as string, doc, bytes };
};
const onArbitrumOnly = (time = READ_TIME) => {
  process.env.READER_CHAINS = "42161";
  for (const k of Object.keys(status)) delete status[k];
  status[ARB.name] = { number: READ, timestamp: time };
};

beforeAll(async () => {
  process.env.READER_END_BLOCK = String(READ);
  process.env[SAVED_READ_ENV] = "on";
  process.env[SAVED_READ_DB_ENV] = "postgres://writer@127.0.0.1:1/db";
  onArbitrumOnly();
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", fakeFetch);
  app = (await import("../../src/api/index.ts")).default;
  provider.codes.set(ARB.nabla.ConsumerAIMandateV4!.toLowerCase(), "0x6004");
  provider.codes.set(ARB.nabla.ConsumerAIMandateV5!.toLowerCase(), "0x6005");
  provider.mandate = getAddress(fx.mandate);
  provider.blockTime = BigInt(READ_TIME);
  provider.answer = ({ functionName, args, blockNumber }) => {
    if (functionName !== "grantOf") return undefined;
    const g = Object.values(fx.grants).find((x) => x.grantId.toLowerCase() === String(args?.[1]).toLowerCase());
    if (!g) return undefined;
    return blockNumber === BigInt(READ) && "atRead" in g ? g.atRead : g.atEntry;
  };
  const t = harness.t!;
  await t.pg.exec(MIGRATION);

  // NablaZ's own agent account: the Dec 4 and Dec 12 grants and the PAY citing each (as test/unit/s261-exposure-route.test.ts).
  const ev = (block: string, ts: string, tx: string, log: number) => ({ chainId: 42161, block: BigInt(block), ts: BigInt(ts), tx: tx as Hex, log });
  await t.db.insert(s.accounts).values({ id: `42161-${AG}`, chainId: 42161, blockNumber: 1n, blockTimestamp: 1n, txHash: `0x${"00".repeat(32)}`, logIndex: 0, reproduce: "x", reproduceGetLogs: "x", account: AG, accountId: `0x${"00".repeat(32)}`, owner: AG, viaFactory: true, viaRegistry: false } as never);
  for (const k of ["dec4", "dec12"] as const) {
    const g = fx.grants[k];
    await t.db.insert(s.recordEntries).values(
      recordRow(ev(g.block, ux.grantSetTimes[k], g.tx, g.logIndex) as never, { subject: AG, writer: AG, kindName: "GRANT_SET", kind: GRANT_SET, writerAuth: g.grantId, counterparty: "0x0000000000000000000000000000000000000000", policyHash: g.policyHash, policyVersion: 1n, asset: "0x0000000000000000000000000000000000000000", amount: 0n, seq: BigInt(g.seq) }) as never,
    );
    await t.db.insert(s.grants).values({ id: `42161-${AG}-${g.grantId.toLowerCase()}`, chainId: 42161, blockNumber: BigInt(g.block), blockTimestamp: BigInt(ux.grantSetTimes[k]), txHash: g.tx, logIndex: g.logIndex, reproduce: "x", reproduceGetLogs: "x", subject: AG, grantId: g.grantId, grantee: "0x0000000000000000000000000000000000000000", agentId: 1650n, granteeKey: g.atEntry.granteeKey, policyHash: g.policyHash, policyVersion: 1n } as never);
    const u = ux.uses[k];
    await t.db.insert(s.recordEntries).values(
      recordRow(ev(u.block, u.time, u.tx, u.logIndex) as never, { subject: AG, writer: AG, kindName: "PAY", kind: PAY, writerAuth: u.writerAuth, counterparty: u.counterparty, policyHash: u.policyHash, policyVersion: 1n, asset: u.asset, amount: BigInt(u.amount), seq: BigInt(u.seq) }) as never,
    );
  }

  // The off-chain writer: its entries on NablaRecordV3, written about itself through the door.
  const v3 = (i: number, e: (typeof ow.entries)[number], subject: string, writer: string, blockBase: number) =>
    recordRow({ chainId: 42161, block: BigInt(blockBase + i), ts: sec(e.recorded), tx: hash(0x70000 + blockBase + i) as Hex, log: 0 } as never, {
      emitter: ow.record,
      subject,
      writer,
      kind: ow.kind,
      kindName: null,
      writerAuth: hash(0),
      counterparty: hash(0),
      counterpartyAuth: hash(0),
      policyHash: e.policy ? ow.policy.termsSha256 : hash(0),
      policyVersion: e.policy ? BigInt(ow.policy.version) : 0n,
      asset: "0x0000000000000000000000000000000000000000",
      amount: 0n,
      seq: BigInt(i + 1),
      occurredAt: e.occurredAt ? sec(e.occurredAt) : 0n,
      digestAlg: -16,
      evidenceDigest: ow.evidenceDigest,
      citesRecord: null,
      citesSubject: null,
      citesSeq: null,
    });
  // "unlinked-same-block" shares its block with the refund before it (next log), as nearby as an action can be.
  const rows = ow.entries.map((e, i) => v3(i, e, ow.writer, ow.writer, 540_000_000));
  const [r2, r3] = [rows[2]!, rows[3]!];
  rows[3] = { ...r3, id: `${r2.id}-1`, blockNumber: r2.blockNumber, txHash: r2.txHash, logIndex: 1 } as never;
  // A later entry by the same writer about another subject: the writer's last indexed entry is this one.
  const elsewhere = v3(20, { name: "elsewhere", recorded: "2026-12-10T00:00:00Z", occurredAt: null, policy: true } as never, hash(0xc0ffee), ow.writer, 540_000_000);
  await insert(t, "record_entries", [...rows, elsewhere]);

  // 2,501 entries by one writer in November: past 200 and 2,000.
  const bulk = Array.from({ length: 2501 }, (_, i) =>
    recordRow({ chainId: 42161, block: BigInt(541_000_000 + Math.floor(i / 7)), ts: sec("2026-11-02T00:00:00Z") + BigInt(i * 60), tx: hash(0x900000 + Math.floor(i / 7)) as Hex, log: i % 7 } as never, {
      emitter: ow.record, subject: BULK, writer: BULK, kind: ow.kind, kindName: null, writerAuth: hash(0), counterparty: hash(0), counterpartyAuth: hash(0),
      policyHash: ow.policy.termsSha256, policyVersion: 3n, asset: "0x0000000000000000000000000000000000000000", amount: 0n, seq: BigInt(i + 1),
      occurredAt: 0n, digestAlg: 0, evidenceDigest: hash(0), citesRecord: null, citesSubject: null, citesSeq: null,
    }),
  );
  await insert(t, "record_entries", bulk);

  // who could act. The writer's signer set (SubjectGenesis) and the agent account's authority epoch on V3.
  await t.db.insert(s.subjectSigners).values(genesisRow({ chainId: 42161, block: 539_000_000n, ts: sec("2026-10-01T00:00:00Z"), tx: hash(0x6e5) as Hex, log: 0, subject: ow.writer, emitter: ow.record }) as never);
  await t.db.insert(s.authorityEpochs).values({ id: `42161-${hash(0xe90)}-0`, chainId: 42161, blockNumber: 539_000_001n, blockTimestamp: sec("2026-10-02T00:00:00Z"), txHash: hash(0xe90), logIndex: 0, reproduce: "x", reproduceGetLogs: "x", emitter: ow.record, subject: AG, epoch: 1n } as never);
  await readOnly(t.pg);
}, 180_000);

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(provider, { answer: null, blockTime: null, mandate: null });
  for (const [k, v] of [["READER_END_BLOCK", saved.end], ["READER_CHAINS", saved.chains], [SAVED_READ_ENV, saved.flag], [SAVED_READ_DB_ENV, undefined]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("the request", () => {
  it("refuses what it cannot freeze, and defaults the period to the previous whole calendar month, UTC", () => {
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z" })).toEqual({ error: expect.stringContaining("both from and to") });
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", from: "2026-11-01", to: "2026-12-01T00:00:00Z" })).toEqual({ error: expect.stringContaining("UTC instant") });
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", from: "2026-12-01T00:00:00Z", to: "2026-12-01T00:00:00Z" })).toEqual({ error: expect.stringContaining("before") });
    expect(parseSavedReadRequest({ subject: AG, kind: "entry" })).toEqual({ error: expect.stringContaining("action id") });
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", limit: 200 })).toEqual({ error: "unknown field: limit" });
    // At most 366 days: refused whole, never cut.
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", from: "2024-01-01T00:00:00Z", to: "2025-01-01T00:00:00Z" })).toMatchObject({ kind: "statement" });
    expect(parseSavedReadRequest({ subject: AG, kind: "statement", from: "2024-01-01T00:00:00Z", to: "2025-01-01T00:00:01Z" })).toEqual({ error: SAVED_READ_PERIOD_TOO_LONG });
    expect(previousMonth(sec("2026-12-20T18:00:00Z"))).toEqual({ from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" });
    expect(previousMonth(sec("2027-01-01T00:00:00Z"))).toEqual({ from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:00Z" });
  });

  it("JCS: members sorted, no whitespace; the same value gives the same bytes whatever its key order", () => {
    expect(jcs({ b: [1, "x", null, true], a: { d: 2, c: "é" } })).toBe('{"a":{"c":"é","d":2},"b":[1,"x",null,true]}');
    expect(jcs({ z: 1, a: 2 })).toBe(jcs({ a: 2, z: 1 }));
  });
});

describe("money that went back to the account", () => {
  // NablaZ's test account, as GET /read served it (test/fixtures/test-account-read.json): its VAULT_SWEPT entry names the
  // grant in writerAuth, as its PAY_AUTHORIZED does, and carries no policy hash.
  const facts = testRead.facts.map((f, i) => ({ ...f, cite: { ...f.cite, time: String(sec("2026-10-26T00:00:00Z") + BigInt(i * 60)) } })) as unknown as Fact[];
  const grant = facts.find((f) => (f.terms as any).kindName === "GRANT_SET")!.terms as Record<string, string>;
  const statement = async (fs: Fact[]) => {
    const r = await buildSavedRead({
      request: parseSavedReadRequest({ subject: testRead.subject, kind: "statement", from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z" }) as never,
      now: sec("2026-12-26T00:00:00Z"),
      networks: [{ chainId: 42161, name: "arbitrum", ok: true, checkpoint: { block: "1", time: String(sec("2026-12-26T00:00:00Z")) }, body: { facts: fs } }] as never,
      writerLast: async () => null,
    });
    if ("error" in r) throw new Error(r.error);
    return r.doc as any;
  };
  const swept = facts.find((f) => (f.terms as any).kindName === "VAULT_SWEPT")!;

  it("the entry that returns it is listed under the permission it names, with the payment it undoes", async () => {
    expect(citedPermission(swept)).toEqual({ status: "cited", kind: "nablaz-grant", id: grant.writerAuth, field: "terms.writerAuth", chainId: 42161 });
    const doc = await statement(facts);
    const group = doc.groups.find((g: any) => g.permission.id === grant.writerAuth);
    expect(group.actions).toContain(`a:42161:${swept.cite.tx}:${swept.cite.logIndex}:nablaz:record`);
    // Only the account's opening is under no permission.
    expect(doc.counts).toMatchObject({ actions: 5, groups: 1, notDeterminable: 1 });
  });
  it("one that names no permission stays under none", async () => {
    const unnamed = { ...swept, terms: { ...swept.terms, writerAuth: `0x${"0".repeat(64)}` } } as Fact;
    expect(citedPermission(unnamed)).toEqual({ status: NOT_DETERMINABLE, reason: NO_PERMISSION });
  });
});

describe("POST /saved-read, GET /saved-read/<id>", () => {
  it("the Dec 4 grant in a statement: used 11.81 · expired · remaining 0, as GET /read cites it, with the grant and its PAY grouped under it", async () => {
    onArbitrumOnly();
    const { doc } = await freeze({ subject: getAddress(AG), kind: "statement", from: "2026-12-01T00:00:00Z", to: "2026-12-15T00:00:00Z" });
    expect(doc.complete).toBe(true);
    expect(doc.incomplete).toEqual([]);
    expect(doc.sources.networks).toEqual([expect.objectContaining({ chainId: 42161, checkpoint: { block: String(READ), time: String(READ_TIME), timeUtc: "2026-12-18T01:10:45Z" }, coverage: { complete: true } })]);
    expect(doc.counts).toEqual({ actions: 4, ids: 4, groups: 2, notDeterminable: 0 });
    const d4 = doc.groups.find((g: any) => g.permission.id === fx.grants.dec4.grantId.toLowerCase());
    expect(d4.permission).toEqual({ status: "cited", kind: "nablaz-grant", id: fx.grants.dec4.grantId.toLowerCase(), field: "terms.writerAuth", chainId: 42161 });
    expect(d4.actions).toEqual([`a:42161:${fx.grants.dec4.tx.toLowerCase()}:${fx.grants.dec4.logIndex}:nablaz:record`, `a:42161:${ux.uses.dec4.tx}:${ux.uses.dec4.logIndex}:nablaz:record`]);
    expect(d4.setBy).toHaveLength(1);
    expect(d4.setBy[0]).toMatchObject({ inActions: true, fact: { terms: { kindName: "GRANT_SET" } } });
    // The exposure block, exactly as GET /read serves it.
    const read = (await (await app.request(`http://localhost/read/42161/${AG}`)).json()) as any;
    const served = read.exposure.grants.filter((g: any) => g.grantId.toLowerCase() === fx.grants.dec4.grantId.toLowerCase());
    expect(d4.exposure).toEqual(served);
    const e = d4.exposure[0];
    expect(e.used).toMatchObject({ amount: "11.81", uses: [{ cite: { tx: ux.uses.dec4.tx, logIndex: ux.uses.dec4.logIndex } }] });
    expect(e.status).toMatchObject({ state: "expired", at: { utc: "2026-12-11T20:02:15Z" } });
    expect(e.remaining).toMatchObject({ units: "0", amount: "0.00", asOf: { block: String(READ) } });
    expect(JSON.stringify(doc)).not.toContain("13.19");
    // Each action: its stable id, event time, the permission it cites, its source reference and GET /read's fact.
    const pay = doc.actions.find((a: any) => a.id.includes(ux.uses.dec4.tx));
    expect(pay.eventTime).toEqual({ time: ux.uses.dec4.time, utc: "2026-12-04T20:11:11Z", basis: EVENT_TIME_RECORDING, fallback: true });
    expect(pay.sourceRef).toMatchObject({ source: "nablaz:record", cite: { block: ux.uses.dec4.block, tx: ux.uses.dec4.tx, logIndex: ux.uses.dec4.logIndex }, entry: { subject: AG, seq: "3" } });
    expect(pay.fact).toEqual(read.facts.find((f: any) => f.cite.tx === ux.uses.dec4.tx));
    // the grant the PAY cites is its permission; its policy hash is carried beside it, labelled.
    expect(pay.permission).toEqual({
      status: "cited", kind: "nablaz-grant", id: fx.grants.dec4.grantId.toLowerCase(), field: "terms.writerAuth", chainId: 42161,
      alsoCites: { kind: "policy", id: ux.uses.dec4.policyHash, field: "terms.policyHash", policyVersion: "1", label: ALSO_CITES_POLICY },
    });
    // the authority epoch, as GET /read served it.
    expect(read.authorityEpoch).toMatchObject({ epoch: "1" });
    expect(doc.sources.networks[0].authorityEpoch).toEqual(read.authorityEpoch);
    expect(doc.sources.networks[0]).not.toHaveProperty("selfDealing");
    expect(doc.sources.networks[0]).not.toHaveProperty("cShare");
  });

  it("an entry read: the one action (the Dec 4 PAY), its grant kept though it is not the entry, and the exposure", async () => {
    onArbitrumOnly();
    const entry = `a:42161:${ux.uses.dec4.tx}:${ux.uses.dec4.logIndex}:nablaz:record`;
    const { doc } = await freeze({ subject: AG, kind: "entry", entry });
    expect(doc).toMatchObject({ kind: "entry", entry, period: null, complete: null, completeNote: ENTRY_NO_PERIOD, counts: { actions: 1, ids: 1, groups: 1, notDeterminable: 0 } });
    expect(doc.actions.map((a: any) => a.id)).toEqual([entry]);
    expect(doc.groups[0].setBy).toEqual([expect.objectContaining({ inActions: false, fact: expect.objectContaining({ terms: expect.objectContaining({ kindName: "GRANT_SET" }) }) })]);
    expect(doc.groups[0].exposure[0].used.amount).toBe("11.81");
    // NablaZ's own label for its account is kept, as GET /read serves it.
    expect(doc.sources.networks[0].ownSubject).toMatchObject({ statedBy: "NablaZ" });
    const none = await post({ subject: AG, kind: "entry", entry: `a:42161:0x${"ab".repeat(32)}:0:nablaz:record` });
    expect(none).toEqual({ status: 404, body: { error: "no such action in this subject's read" } });
  });

  it("an entry read reads the entry's network only, with every network on; a statement reads each", async () => {
    onArbitrumOnly();
    delete process.env.READER_CHAINS;
    for (const ch of Object.values(CHAINS)) status[ch.name] = { number: READ, timestamp: READ_TIME };
    const seen: string[] = [];
    const real = (app as any).request;
    const spy = vi.spyOn(app as any, "request").mockImplementation(function (this: unknown, ...a: unknown[]) {
      const m = /\/read\/(\d+)\//.exec(String(a[0]));
      if (m) seen.push(m[1]!);
      return real.apply(app, a);
    });
    try {
      const { doc } = await freeze({ subject: AG, kind: "entry", entry: `a:42161:${ux.uses.dec4.tx}:${ux.uses.dec4.logIndex}:nablaz:record` });
      expect(seen).toEqual(["42161"]);
      expect(doc.sources.networks.map((n: any) => n.chainId)).toEqual([42161]);
      seen.length = 0;
      // A network this reader has not: refused before any read.
      expect(await post({ subject: AG, kind: "entry", entry: `a:1:0x${"ab".repeat(32)}:0:nablaz:record` })).toEqual({ status: 404, body: { error: NETWORK_NOT_READ } });
      expect(seen).toEqual([]);
      await post({ subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" });
      expect([...seen].sort()).toEqual(Object.values(CHAINS).map((c) => String(c.chainId)).sort());
    } finally {
      spy.mockRestore();
      onArbitrumOnly();
    }
  });

  it("saving works while the reader's own sessions are read-only, and a write role that can do more saves nothing", async () => {
    onArbitrumOnly();
    const pg = harness.t!.pg;
    await expect(harness.t!.db.execute("insert into public.nablaz_saved_reads (id, body) values ('" + "e".repeat(64) + "', '{}')")).rejects.toMatchObject({ code: "25006" });
    const rows = async () => (await pg.query<{ n: number }>("select count(*)::int as n from public.nablaz_saved_reads")).rows[0]!.n;
    const ask = { subject: AG, kind: "statement", from: "2026-10-01T00:00:00Z", to: "2026-10-02T00:00:00Z" };
    const before = await rows();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    role.name = "postgres";
    try {
      expect(await post(ask)).toEqual({ status: 503, body: { error: WRITE_NOT_SET_UP } });
      expect(log.mock.calls.flat().join("\n")).toMatch(/can do more/);
    } finally {
      role.name = SAVED_READ_ROLE;
      log.mockRestore();
    }
    expect(await rows()).toBe(before);
    await freeze(ask);
    expect(await rows()).toBe(before + 1);
  });

  it("on a hosted machine in an app the setting does not name, both routes are off and no connection is opened", async () => {
    onArbitrumOnly();
    const n = opened.connects;
    vi.stubEnv("FLY_APP_NAME", "another-app");
    vi.stubEnv("NABLAZ_SAVED_READ_APP", "reader-one");
    try {
      expect(await post({ subject: AG, kind: "statement" })).toEqual({ status: 503, body: { ready: false } });
      expect((await app.request(`http://localhost/saved-read/${"0".repeat(64)}`)).status).toBe(503);
      expect(opened.connects).toBe(n);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a linked grant issued before the period is kept with its group, marked so", async () => {
    onArbitrumOnly();
    const after = new Date((Number(ux.grantSetTimes.dec12) + 1) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const { doc } = await freeze({ subject: AG, kind: "statement", from: after, to: "2026-12-15T00:00:00Z" });
    expect(doc.counts).toMatchObject({ actions: 1, groups: 1 });
    const g = doc.groups[0];
    expect(g.permission.id).toBe(fx.grants.dec12.grantId.toLowerCase());
    expect(g.setBy).toEqual([expect.objectContaining({ inActions: false, beforePeriod: true, note: SET_BEFORE_PERIOD })]);
    expect(g.exposure[0].status.state).toBe("active");
  });

  it("an empty complete period holds zero actions, and says it is complete", async () => {
    onArbitrumOnly();
    const { doc } = await freeze({ subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" });
    expect(doc).toMatchObject({ complete: true, incomplete: [], counts: { actions: 0, ids: 0, groups: 0, notDeterminable: 0 }, groups: [], actions: [] });
  });

  it("a month statement of an off-chain writer (the door's entries): the default period, event time, ties, the policy group, the unlinked line, the writer's checkpoint", async () => {
    onArbitrumOnly();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-20T18:00:00Z"));
    let out: Awaited<ReturnType<typeof freeze>>;
    try {
      out = await freeze({ subject: ow.writer, kind: "statement" });
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
    const { doc } = out!;
    expect(doc.period).toMatchObject({ from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z", defaulted: expect.any(String) });
    expect(doc.readAt).toBe("2026-12-20T18:00:00Z");
    expect(doc.complete).toBe(true);
    const names = (id: string) => ow.entries[Number(BigInt(doc.actions.find((a: any) => a.id === id).fact.terms.seq)) - 1]!.name;
    // In by event time: not the October event recorded Nov 1, yes the Nov 30 event recorded Dec 1; ties by source order.
    expect(doc.actions.map((a: any) => names(a.id))).toEqual(["refund-stated-time", "refund-no-stated-time", "unlinked-same-block", "tie-a", "tie-b", "nov-30-recorded-dec-1"]);
    const byName = Object.fromEntries(doc.actions.map((a: any) => [names(a.id), a]));
    expect(byName["refund-stated-time"].eventTime).toEqual({ time: String(sec("2026-11-03T10:00:00Z")), utc: "2026-11-03T10:00:00Z", basis: EVENT_TIME_STATED, fallback: false });
    expect(byName["refund-no-stated-time"].eventTime).toMatchObject({ utc: "2026-11-10T12:00:00Z", basis: EVENT_TIME_RECORDING, fallback: true });
    // The policy group: the writer's off-chain policy, cited by its hash and version; nothing sets it on this read.
    const pol = doc.groups.find((g: any) => g.permission.status === "cited");
    expect(pol.permission).toEqual({ status: "cited", kind: "policy", id: ow.policy.termsSha256, field: "terms.policyHash", chainId: 42161, policyVersion: "3" });
    expect(pol.actions.map(names)).toEqual(["refund-stated-time", "refund-no-stated-time", "tie-a", "tie-b", "nov-30-recorded-dec-1"]);
    expect(pol.setByNote).toBeDefined();
    // The unlinked action keeps its line and says "not determinable", in the same block as a cited refund: never attached to it.
    expect(byName["unlinked-same-block"].permission).toEqual({ status: NOT_DETERMINABLE, reason: NO_PERMISSION });
    expect(doc.groups.at(-1)).toEqual({ permission: { status: NOT_DETERMINABLE, reason: NO_PERMISSION }, actions: [byName["unlinked-same-block"].id], count: 1 });
    expect(doc.counts).toEqual({ actions: 6, ids: 6, groups: 1, notDeterminable: 1 });
    // The off-chain source: the writer, its record, its last indexed entry (about another subject, later), the network's coverage.
    expect(doc.sources.offChain).toEqual([
      expect.objectContaining({ kind: "off-chain-writer", writer: ow.writer, chainId: 42161, record: ow.record, coverage: { complete: true }, lastIndexedEntry: expect.objectContaining({ subject: hash(0xc0ffee), seq: "21", cite: expect.objectContaining({ time: String(sec("2026-12-10T00:00:00Z")) }) }) }),
    ]);
    // The door's queue is not read; up to the last recorded entry; a later entry about the period cannot be ruled out.
    const last = doc.sources.offChain[0].lastIndexedEntry;
    expect(doc.sources.offChain[0].basis).toEqual([
      `Entries still waiting at the door are not included; this source is complete up to its last recorded entry a:42161:${last.cite.tx}:0:nablaz:record, 2026-12-10T00:00:00Z.`,
      OFFCHAIN_LATER_ENTRY,
      OFFCHAIN_COVERAGE_BASIS,
    ]);
    // the writer's signer set, as GET /read served it.
    const read = (await (await app.request(`http://localhost/read/42161/${ow.writer}`)).json()) as any;
    expect(read.signers).toMatchObject({ displayable: true });
    expect(doc.sources.networks[0].signers).toEqual(read.signers);
    // Each action's source reference: the record's own identity of the entry (emitter, subject, seq).
    expect(byName["tie-a"].sourceRef.entry).toEqual({ record: ow.record, subject: ow.writer, seq: "5" });
  });

  it("an incomplete source is named with its gap, and the read never claims a complete period", async () => {
    process.env.READER_CHAINS = "42161,8453";
    for (const k of Object.keys(status)) delete status[k];
    status[ARB.name] = { number: READ, timestamp: READ_TIME };
    status[BASE.name] = { number: 1, timestamp: Number(sec("2026-12-10T00:00:00Z")) };
    const a = await freeze({ subject: AG, kind: "statement", from: "2026-12-01T00:00:00Z", to: "2026-12-15T00:00:00Z" });
    expect(a.doc.complete).toBe(false);
    expect(a.doc.incomplete).toEqual([{ source: "network 8453 (base)", complete: false, gap: { from: "2026-12-10T00:00:00Z", to: "2026-12-15T00:00:00Z" }, reason: "the network's checkpoint is before the end of the period" }]);
    expect(a.doc.counts.actions).toBe(4);
    // A network with no checkpoint at all: named, its gap the whole period.
    delete status[BASE.name];
    const b = await freeze({ subject: AG, kind: "statement", from: "2026-12-01T00:00:00Z", to: "2026-12-15T00:00:00Z" });
    expect(b.doc.complete).toBe(false);
    expect(b.doc.incomplete).toEqual([expect.objectContaining({ source: "network 8453 (base)", complete: false, gap: { from: "2026-12-01T00:00:00Z", to: "2026-12-15T00:00:00Z" }, reason: expect.stringContaining("GET /read answered 503") })]);
    onArbitrumOnly();
  });

  it("no cap: 2,501 actions in a period, 2,501 ids, none cut at 200 or 2,000", async () => {
    onArbitrumOnly();
    const { doc } = await freeze({ subject: BULK, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" });
    expect(doc.actions).toHaveLength(2501);
    expect(doc.counts).toEqual({ actions: 2501, ids: 2501, groups: 1, notDeterminable: 0 });
    expect(doc.groups[0].count).toBe(2501);
  }, 120_000);

  it("limits: 10 a minute per client IP (429, plain line, retry-after), a body over 4 KiB (413), a period over 366 days (400)", async () => {
    onArbitrumOnly();
    const body = { subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" };
    for (let i = 0; i < 10; i++) expect((await post(body, "203.0.113.9")).status).toBe(201);
    const r = await app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": "203.0.113.9" }, body: JSON.stringify(body) });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: SAVED_READ_RATE_LIMITED });
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post(body, "203.0.113.10")).status).toBe(201);
    expect(await post(JSON.stringify({ ...body, pad: "x".repeat(5000) }))).toEqual({ status: 413, body: { error: SAVED_READ_BODY_TOO_LARGE } });
    expect(await post({ ...body, from: "2025-01-01T00:00:00Z" })).toEqual({ status: 400, body: { error: SAVED_READ_PERIOD_TOO_LONG } });
  });

  // The limits over all callers.
  const NOV = { subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" };
  const rowCount = async () => (await harness.t!.pg.query<{ n: number }>("select count(*)::int as n from public.nablaz_saved_reads")).rows[0]!.n;
  /** Runs `f` with each GET /read a save makes passed through `via`. */
  const readsVia = async <T,>(via: (real: () => Promise<Response>) => Promise<Response>, f: () => Promise<T>): Promise<T> => {
    const real = (app as any).request;
    const spy = vi.spyOn(app as any, "request").mockImplementation(function (this: unknown, ...a: unknown[]) {
      return /\/read\/\d+\//.test(String(a[0])) ? via(async () => real.apply(app, a)) : real.apply(app, a);
    });
    try {
      return await f();
    } finally {
      spy.mockRestore();
    }
  };

  it("at most two saves at once over all callers: a third is refused at once with a plain line and retry-after, never queued", async () => {
    onArbitrumOnly();
    expect(SAVED_READ_AT_ONCE).toBe(2);
    let open: () => void = () => {};
    const held = new Promise<void>((r) => (open = r));
    let reading = 0;
    await readsVia(
      async (real) => {
        reading++;
        await held;
        return real();
      },
      async () => {
        const two = [post(NOV), post({ ...NOV, to: "2026-11-30T00:00:00Z" })];
        await vi.waitFor(() => expect(reading).toBe(2));
        const third = await app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": "203.0.113.77" }, body: JSON.stringify(NOV) });
        // Answered while the two are still being made, and it read nothing.
        expect(third.status).toBe(429);
        expect(await third.json()).toEqual({ error: SAVED_READ_BUSY });
        expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(reading).toBe(2);
        open();
        expect((await Promise.all(two)).map((r) => r.status)).toEqual([201, 201]);
      },
    );
    expect((await post(NOV)).status).toBe(201);
  });

  it("a save that fails gives its place back", async () => {
    onArbitrumOnly();
    for (let i = 0; i < 3; i++) expect((await readsVia(async () => { throw new Error("read failed"); }, () => app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": `203.0.113.${80 + i}` }, body: JSON.stringify(NOV) }) as Promise<Response>)).status).toBe(500);
    expect((await post(NOV)).status).toBe(201);
  });

  it("a document over the largest size is refused whole with a plain line: nothing is cut and nothing is stored", async () => {
    onArbitrumOnly();
    const before = await rowCount();
    const padded = async (real: () => Promise<Response>) => {
      const b = (await (await real()).json()) as { notes: string[] };
      return new Response(JSON.stringify({ ...b, notes: [...b.notes, "x".repeat(SAVED_READ_MAX_BYTES)] }));
    };
    expect(await readsVia(padded, () => post(NOV))).toEqual({ status: 413, body: { error: SAVED_READ_TOO_LARGE } });
    expect(await rowCount()).toBe(before);
  });

  it("a subject whose record is over the most facts one save reads is refused before anything is read", async () => {
    onArbitrumOnly();
    const pg = harness.t!.pg;
    const many = `0x${"b1".repeat(32)}`;
    await asOperator(pg, () =>
      pg.exec(`insert into "${SCHEMA}".record_entries select (jsonb_populate_record(r, jsonb_build_object('id', 'many-' || g, 'subject', '${many}'))).* from "${SCHEMA}".record_entries r, generate_series(1, ${SAVED_READ_MAX_FACTS + 1}) g where r.id = (select id from "${SCHEMA}".record_entries where subject = '${BULK}' limit 1)`),
    );
    let read = 0;
    const r = await readsVia((real) => (read++, real()), () => post({ ...NOV, subject: many }));
    expect(r).toEqual({ status: 413, body: { error: SAVED_READ_RECORD_TOO_LARGE } });
    expect(read).toBe(0);
  }, 60_000);

  it("the daily total: over it a plain line with retry-after, nothing stored, and one alert to Sentry a day", async () => {
    onArbitrumOnly();
    const pg = harness.t!.pg;
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (u: any, init?: RequestInit) => (String(u).startsWith("https://sentry.example/") ? (sent.push(JSON.parse(String(init!.body).split("\n")[2]!)), new Response("{}")) : fakeFetch(u, init)));
    const dsn = process.env.SENTRY_DSN;
    process.env.SENTRY_DSN = "https://k@sentry.example/42";
    await asOperator(pg, () => pg.query("insert into public.nablaz_saved_reads (id, body) select lpad(g::text, 64, '0'), repeat('x', $1::int) from generate_series(1, 10) g", [SAVED_READ_DAY_BYTES / 10]));
    try {
      const before = await rowCount();
      for (const ip of ["203.0.113.90", "203.0.113.91"]) {
        const r = await app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": ip }, body: JSON.stringify(NOV) });
        expect(r.status).toBe(429);
        expect(await r.json()).toEqual({ error: SAVED_READ_DAY_FULL });
        // To the next UTC midnight.
        expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(Number(r.headers.get("retry-after"))).toBeLessThanOrEqual(86_400);
      }
      expect(await rowCount()).toBe(before);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({ level: "warning", fingerprint: ["saved-reads-day-full"] });
      expect(JSON.stringify(sent)).not.toMatch(/0x[0-9a-f]{40}|203\.0\.113/);
    } finally {
      vi.stubGlobal("fetch", fakeFetch);
      if (dsn === undefined) delete process.env.SENTRY_DSN;
      else process.env.SENTRY_DSN = dsn;
      // The filler goes; the rows the other tests made stay.
      await asOperator(pg, () => pg.exec("alter table public.nablaz_saved_reads disable trigger all; delete from public.nablaz_saved_reads where id like '00000000%'; alter table public.nablaz_saved_reads enable trigger all"));
    }
  }, 120_000);

  it("one address's share of the day: over it a plain line with retry-after and no alert, while another address still saves", async () => {
    onArbitrumOnly();
    const from = (ip: string, body: unknown) => app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": ip }, body: JSON.stringify(body) });
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (u: any, init?: RequestInit) => (String(u).startsWith("https://sentry.example/") ? (sent.push(String(u)), new Response("{}")) : fakeFetch(u, init)));
    const dsn = process.env.SENTRY_DSN;
    process.env.SENTRY_DSN = "https://k@sentry.example/42";
    expect(SAVED_READ_CALLER_DAY_BYTES).toBe(20_000_000);
    // Just under half the share each: two fit, a third does not.
    let n = 0;
    const padded = async (real: () => Promise<Response>) => {
      const b = (await (await real()).json()) as { notes: string[] };
      return new Response(JSON.stringify({ ...b, notes: [...b.notes, `${++n}`.padEnd(9_900_000, "x")] }));
    };
    try {
      await readsVia(padded, async () => {
        for (const status of [201, 201]) expect((await from("203.0.113.70", NOV)).status).toBe(status);
        const before = await rowCount();
        const r = await from("203.0.113.70", NOV);
        expect(r.status).toBe(429);
        expect(await r.json()).toEqual({ error: SAVED_READ_SHARE_FULL });
        expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(Number(r.headers.get("retry-after"))).toBeLessThanOrEqual(86_400);
        expect(await rowCount()).toBe(before);
        expect((await from("203.0.113.71", NOV)).status).toBe(201);
      });
      expect(sent).toEqual([]);
    } finally {
      vi.stubGlobal("fetch", fakeFetch);
      if (dsn === undefined) delete process.env.SENTRY_DSN;
      else process.env.SENTRY_DSN = dsn;
    }
  }, 120_000);

  // Saves from our own site: the front names the visitor, after it has checked the site's key (packages/mcp/src/site-key.ts).
  const SITE_IP = "203.0.113.200";
  const visit = async (n: number, body: unknown = NOV) => {
    const r = await app.request("http://localhost/saved-read", { method: "POST", headers: { "content-type": "application/json", "x-nablaz-client-ip": SITE_IP, [VISITOR_HEADER]: n.toString(16).padStart(64, "0") }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any, wait: Number(r.headers.get("retry-after")) };
  };
  /** `f` in a minute and a day of its own: the limits before it are past. */
  const later = async (days: number, f: () => Promise<void>) => {
    const real = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => real() + days * 86_400_000);
    try {
      await f();
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  };

  it("each visitor of the site has the limit an address has, and the site's address is not used up by them", async () => {
    onArbitrumOnly();
    await later(2, async () => {
      for (let i = 0; i < 10; i++) expect((await visit(1)).status).toBe(201);
      const over = await visit(1);
      expect(over).toMatchObject({ status: 429, body: { error: SAVED_READ_VISITOR_LIMITED } });
      expect(over.wait).toBeGreaterThan(0);
      expect((await visit(2)).status).toBe(201);
      expect((await post(NOV, SITE_IP)).status).toBe(201);
    });
  });

  it("one ceiling for the whole site above them: past it no visitor saves, an address still does, and a request that saves nothing uses none of it", async () => {
    onArbitrumOnly();
    await later(4, async () => {
      expect((await visit(99, { subject: AG, kind: "entry" })).status).toBe(400);
      for (let i = 0; i < SAVED_READ_SITE_PER_MINUTE; i++) expect((await visit(100 + Math.floor(i / 10))).status, String(i)).toBe(201);
      const over = await visit(50);
      expect(over).toMatchObject({ status: 429, body: { error: SAVED_READ_SITE_FULL } });
      expect(over.wait).toBeGreaterThan(0);
      expect(over.wait).toBeLessThanOrEqual(60);
      expect((await post(NOV, "203.0.113.201")).status).toBe(201);
    });
    expect(SAVED_READ_SITE_PER_DAY).toBeGreaterThan(SAVED_READ_SITE_PER_MINUTE);
  }, 60_000);

  it("a visitor's share of the day's bytes is its own, and the refusal speaks of the visitor", async () => {
    onArbitrumOnly();
    let n = 0;
    const padded = async (real: () => Promise<Response>) => {
      const b = (await (await real()).json()) as { notes: string[] };
      return new Response(JSON.stringify({ ...b, notes: [...b.notes, `v${++n}`.padEnd(9_900_000, "x")] }));
    };
    await later(6, () =>
      readsVia(padded, async () => {
        for (const status of [201, 201]) expect((await visit(7)).status).toBe(status);
        expect(await visit(7)).toMatchObject({ status: 429, body: { error: SAVED_READ_VISITOR_SHARE_FULL } });
        expect((await visit(8)).status).toBe(201);
      }),
    );
  }, 120_000);

  it("the store down: neither route says that a copy is not there, and the log names no address", async () => {
    onArbitrumOnly();
    const { id } = await freeze(NOV);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    down.on = true;
    try {
      const g = await app.request(`http://localhost/saved-read/${id}`);
      expect([g.status, await g.json()]).toEqual([503, { error: OPEN_FAILED }]);
      expect(await post(NOV)).toEqual({ status: 503, body: { error: SAVE_FAILED } });
      expect(log.mock.calls.flat().join("\n")).not.toMatch(/db\.internal/);
    } finally {
      down.on = false;
      log.mockRestore();
    }
    expect((await app.request(`http://localhost/saved-read/${id}`)).status).toBe(200);
  });

  it("turned off in the database, without a restart: no right to add stops saving and copies still open; no right to read stops both; the migration run again turns it on", async () => {
    onArbitrumOnly();
    const pg = harness.t!.pg;
    const { id, bytes } = await freeze(NOV);
    const openIt = () => app.request(`http://localhost/saved-read/${id}`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await asOperator(pg, () => pg.exec(`revoke insert on public.nablaz_saved_reads from ${SAVED_READ_ROLE}`));
      expect(await post(NOV)).toEqual({ status: 503, body: { error: WRITE_NOT_SET_UP } });
      expect(await (await openIt()).text()).toBe(bytes);
      await asOperator(pg, () => pg.exec(`revoke select on public.nablaz_saved_reads from ${SAVED_READ_ROLE}`));
      expect((await openIt()).status).toBe(503);
      await asOperator(pg, () => pg.exec(MIGRATION));
      expect(await (await openIt()).text()).toBe(bytes);
      expect((await post(NOV)).status).toBe(201);
    } finally {
      log.mockRestore();
    }
  });

  it("the alert's id is its day's, so one sent again after a restart is the same event to Sentry", async () => {
    const ids: string[] = [];
    const fakePost = (async (_: string, init: RequestInit) => (ids.push(JSON.parse(String(init.body).split("\n")[0]!).event_id), new Response("{}"))) as unknown as typeof fetch;
    const env = { SENTRY_DSN: "https://k@sentry.example/42" };
    for (const day of ["2026-12-20", "2026-12-20", "2026-12-21"]) expect(await reportSavedReadDayFull(day, env, fakePost)).toBe(true);
    expect(ids[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(await reportSavedReadDayFull("2026-12-20", {}, fakePost)).toBe(false);
  });

  it("the limiter: 100 a day per key, each key on its own", () => {
    const l = savedReadLimiter();
    const t0 = Date.parse("2026-12-20T00:00:00Z");
    for (let i = 0; i < 100; i++) expect(l.take("a", t0 + i * 61_000)).toBeNull();
    expect(l.take("a", t0 + 100 * 61_000)).toBeGreaterThan(0);
    expect(l.take("b", t0 + 100 * 61_000)).toBeNull();
    expect(l.take("a", t0 + 86_400_000 + 1)).toBeNull();
  });

  it("storage size: read from the table, served as gauges, sent to Sentry as counts only; missing until the migration runs", async () => {
    const pg = harness.t!.pg;
    const rowsOf = async (q: string) => (await pg.query(q)).rows as Record<string, unknown>[];
    const at = new Date("2026-12-20T19:00:00Z");
    const x = await readSavedReadStorage(rowsOf, at);
    expect(x).toMatchObject({ at: "2026-12-20T19:00:00Z" });
    if ("missing" in x) throw new Error("table missing");
    expect(Number(x.rows)).toBeGreaterThan(0);
    expect(Number(x.bytes)).toBeGreaterThan(0);
    expect(savedReadStorageMetrics(x)).toContain(`nablaz_saved_reads_rows ${x.rows}\n`);
    expect(savedReadStorageEvent(x, "e")).toMatchObject({ level: "info", fingerprint: ["saved-reads-storage"], extra: { rows: x.rows, bytes: x.bytes } });
    const sent: { url: string; body: string }[] = [];
    const fakePost = (async (url: string, init: RequestInit) => (sent.push({ url, body: String(init.body) }), new Response("{}"))) as unknown as typeof fetch;
    expect(await reportSavedReadStorage(x, {}, fakePost)).toBe(false);
    expect(await reportSavedReadStorage(x, { SENTRY_DSN: "https://k@sentry.example/42" }, fakePost)).toBe(true);
    expect(sent[0]!.url).toBe("https://sentry.example/api/42/envelope/");
    expect(sent[0]!.body).not.toMatch(/0x[0-9a-f]{40}/);
    expect(STORAGE_SQL).toContain("public.nablaz_saved_reads");
    expect(await readSavedReadStorage(async () => { throw Object.assign(new Error("x"), { code: "42P01" }); }, at)).toEqual({ missing: true, at: "2026-12-20T19:00:00Z" });
  });

  it("immutable and content-addressed: the table refuses UPDATE and DELETE; bytes that do not hash to their id are never served", async () => {
    onArbitrumOnly();
    const { id } = await freeze({ subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" });
    const pg = harness.t!.pg;
    await asOperator(pg, async () => {
      await expect(pg.query("update public.nablaz_saved_reads set body = '{}' where id = $1", [id])).rejects.toThrow(/append-only/);
      await expect(pg.query("delete from public.nablaz_saved_reads where id = $1", [id])).rejects.toThrow(/append-only/);
    });
    const forged = "f".repeat(64);
    await asOperator(pg, () => pg.query("insert into public.nablaz_saved_reads (id, body) values ($1, '{}')", [forged]));
    expect((await app.request(`http://localhost/saved-read/${forged}`)).status).toBe(500);
    expect((await app.request(`http://localhost/saved-read/${"0".repeat(64)}`)).status).toBe(404);
    expect((await app.request("http://localhost/saved-read/not-an-id")).status).toBe(400);
  });

  it("off unless NABLAZ_SAVED_READ=on; 503 naming the migration when the table is not there", async () => {
    onArbitrumOnly();
    process.env[SAVED_READ_ENV] = "off";
    expect((await post({ subject: AG, kind: "statement" })).status).toBe(503);
    expect((await app.request(`http://localhost/saved-read/${"0".repeat(64)}`)).status).toBe(503);
    process.env[SAVED_READ_ENV] = "on";
    const pg = harness.t!.pg;
    await asOperator(pg, () => pg.exec("alter table public.nablaz_saved_reads rename to nablaz_saved_reads_away"));
    try {
      expect(await post({ subject: AG, kind: "statement", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" })).toEqual({ status: 503, body: { error: STORAGE_MISSING } });
    } finally {
      await asOperator(pg, () => pg.exec("alter table public.nablaz_saved_reads_away rename to nablaz_saved_reads"));
    }
  });
});

describe("event time on a log that is the action itself", () => {
  it("is the block time, not a fallback", async () => {
    const { eventTimeOf } = await import("../../src/api/saved-read.ts");
    expect(eventTimeOf({ source: "nablaz:vault_payment", label: "", shape: "a", terms: {}, cite: { chainId: 42161, block: "1", time: "1796415071", tx: hash(1) as Hex, logIndex: 0 }, reproduce: "" })).toEqual({ time: "1796415071", utc: "2026-12-04T20:11:11Z", basis: EVENT_TIME_LOG, fallback: false });
  });
});
