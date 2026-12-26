// Recorded work in GET /feed and GET /count: the first live NablaRecordV3 entry (Arbitrum One, block 536649222), its real
// receipt through the reader's own handler into Ponder's own tables, then the real routes. Then the plan: the statement
// the route really runs, and the count's, still read the record_entries_feed index. Beside it, through the same handlers:
// an action another party wrote about its subject, and the end of a NablaZ grant (GRANT_REVOKED).

import { readFileSync } from "node:fs";
import { encodeCheckpoint } from "ponder";
import { decodeEventLog, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:registry", async () => ({ ponder: (await import("./handler-harness.ts")).ponder }));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import * as schema from "../../ponder.schema.ts";
import { CHAINS } from "../../src/chains";
import { KIND } from "../../src/derive";
import { NablaRecordV3Abi } from "../../src/record-v3";
import { countSql, firstSql } from "../../src/api/count";
import { decodeCursor, encodeCursor } from "../../src/api/feed";
import { handlers, memoryDb } from "./handler-harness";
import { harness, provider, statusFetch } from "./read-route-harness";
import { SCHEMA, addr, externalPaymentRow, hash, insert, recordRow } from "./search-db";

const live = JSON.parse(readFileSync(new URL("../fixtures/record-v3/first-live-entry.json", import.meta.url), "utf8"));
const ARB = 42161;
const ARB_CHAIN = Object.values(CHAINS).find((c) => c.chainId === ARB)!;
const BLOCK = 536_649_222;
const T = 1_798_220_529;
const TX = "0x181fb3829fc86a58eff77da5f776645cad01411894ff17d599254d421bb5a222";
const SUBJECT = "0xf979fc4ee9063958d3aa72e5a6406164fedeb8060e3f810dd4aaf68671d4f83e";
const OTHER = `0x${"0b".repeat(32)}` as Hex;
const ACCOUNT = "0x00000000000000000000000000000000000acc01";
const EXPECTED = {
  chainId: ARB,
  kind: "action",
  subject: SUBJECT,
  source: "nablaz:record",
  block: String(BLOCK),
  logIndex: 1,
  timestamp: String(T),
  timestampUtc: "2026-12-25T17:42:09Z",
  citations: [{ role: "entry", block: String(BLOCK), time: String(T), tx: TX, logIndex: 1 }],
};

let app: { request: (url: string) => Response | Promise<Response> };
const statements: { text: string; params: unknown[] }[] = [];
const get = async (path: string) => {
  const r = await app.request(`http://localhost${path}`);
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

beforeAll(async () => {
  vi.stubEnv("NABLAZ_FEED", "on");
  vi.stubEnv("READER_END_BLOCK", String(BLOCK + 1000));
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(BLOCK + 1000, T + 7200));
  provider.blockTime = BigInt(T);
  await import("ponder:api" as string);
  const t = harness.t!;
  // What Ponder keeps beside its tables, for the count's gate and cutoff.
  await t.pg.exec(`create table "${SCHEMA}"._ponder_meta (key text primary key, value jsonb not null);
    insert into "${SCHEMA}"._ponder_meta values ('app', '{"is_ready": 1}');
    create table "${SCHEMA}"._ponder_checkpoint (chain_name text primary key, chain_id bigint not null, latest_checkpoint varchar(75) not null)`);
  for (const c of Object.values(CHAINS))
    await t.pg.query(`insert into "${SCHEMA}"._ponder_checkpoint values ($1, $2, $3)`, [c.name, c.chainId, encodeCheckpoint({ blockTimestamp: BigInt(T + 7200), chainId: BigInt(c.chainId), blockNumber: BigInt(BLOCK + 1000), transactionIndex: 0n, eventType: 5, eventIndex: 0n })]);

  // The live entry, by the handler that indexes it.
  await import("../../src/index.ts");
  const mem = memoryDb();
  const log = live.receipt.logs[1];
  const d = decodeEventLog({ abi: NablaRecordV3Abi, data: log.data, topics: log.topics });
  expect(d.eventName).toBe("RecordEntryV3");
  await handlers.get("NablaRecordV3:RecordEntryV3")!({
    event: {
      id: "first",
      args: d.args,
      log: { ...log, logIndex: Number(log.logIndex) },
      block: { number: BigInt(live.block.number), timestamp: BigInt(live.block.timestamp), hash: live.block.hash },
      transaction: { hash: live.receipt.transactionHash as Hex, from: live.receipt.from, to: live.receipt.to },
    },
    context: { chain: { id: ARB, name: ARB_CHAIN.name }, db: mem.db, client: {}, contracts: {} },
  });
  // Another party's action about the same subject (V3), and a grant's end on V2: the same handlers, the entry's fields given.
  const { obligationRef, source, amountCommitment, policyHash } = d.args as any;
  const run = (name: string, block: number, log: number, n: number, args: object) =>
    handlers.get(name)!({
      event: { id: hash(n), args, log: { logIndex: log, address: ARB_CHAIN.nabla[name.split(":")[0] as "NablaRecordV2" | "NablaRecordV3"]!, transactionHash: hash(n), topics: [hash(1)], data: "0x" }, block: { number: BigInt(block), timestamp: BigInt(T - 2), hash: hash(n) }, transaction: { hash: hash(n), from: addr(9), to: addr(0xe) } },
      context: { chain: { id: ARB, name: ARB_CHAIN.name }, db: mem.db, client: {}, contracts: {} },
    });
  await run("NablaRecordV3:RecordEntryV3", BLOCK - 6, 2, 0x61, { ...(d.args as object), writer: OTHER, seq: 1n });
  await run("NablaRecordV2:RecordEntry", BLOCK - 7, 3, 0x71, {
    subject: ACCOUNT, kind: KIND.GRANT_REVOKED, writer: ACCOUNT, writerAuth: hash(0x9a), counterparty: addr(0), counterpartyAuth: hash(0), policyHash, policyVersion: 2, asset: addr(0), amount: 0n, amountCommitment, obligationRef, source, time: BigInt(T - 2), seq: 7n,
  });
  await insert(t, "record_entries", mem.rows(schema.recordEntries));

  // Around it: a payment in the same block, an address subject's statement, kinds the feed does not carry.
  const at = (block: number, ts: number, log: number, n: number) => ({ chainId: ARB, block: BigInt(block), ts: BigInt(ts), tx: hash(n), log });
  await insert(t, "external_payments", [externalPaymentRow(at(BLOCK, T, 0, 1)), externalPaymentRow(at(BLOCK - 10, T - 3, 4, 2))]);
  await insert(t, "record_entries", [
    recordRow(at(BLOCK - 5, T - 2, 1, 3), { kindName: "ACTION_STATEMENT", subject: addr(0xabc), writer: addr(0xabc) }),
    recordRow(at(BLOCK - 4, T - 1, 1, 4), { kindName: "PAY_AUTHORIZED" }),
    recordRow(at(BLOCK - 3, T - 1, 1, 5), { kindName: "COUNTERPARTY_CONFIRMATION" }),
    recordRow(at(BLOCK - 2, T - 1, 1, 6), { kindName: null }),
    // A grant's end the reader ignores (written after the account's hand-off to the V3 record): in neither door.
    recordRow(at(BLOCK - 8, T - 2, 1, 7), { kindName: "GRANT_REVOKED", authorityIgnored: true }),
  ]);

  const query = t.pg.query.bind(t.pg);
  (t.pg as { query: unknown }).query = (text: string, params?: unknown[], o?: unknown) => {
    statements.push({ text, params: params ?? [] });
    return (query as (...a: unknown[]) => unknown)(text, params, o);
  };
  app = (await import("../../src/api/index.ts")).default as typeof app;
}, 120_000);
afterAll(() => {
  provider.blockTime = null;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /feed", () => {
  it("the first live entry is an action: its 32-byte subject, the record as source, one citation with role entry", async () => {
    const { status, body } = await get(`/feed?at=${ARB}:${BLOCK}&limit=1`);
    expect(status).toBe(200);
    const [{ ownSubject, ...item }] = body.items;
    expect(item).toEqual(EXPECTED);
    expect(ownSubject.label).toBe("NablaZ's test account (write rehearsal)");
  });

  it("a page that ends on it gives a cursor of rank 5, and the next pages carry every older item once", async () => {
    const seen: string[] = [];
    let path = `/feed?at=${ARB}:${BLOCK}&limit=1`;
    let first: string | null = null;
    for (let i = 0; i < 10; i++) {
      const { status, body } = await get(path);
      expect(status).toBe(200);
      seen.push(...body.items.map((x: any) => `${x.kind}@${x.block}:${x.logIndex}`));
      first ??= body.nextBefore;
      if (!body.nextBefore) break;
      path = `/feed?before=${body.nextBefore}&limit=1`;
    }
    expect(decodeCursor(first!)).toEqual([BigInt(T), ARB, BigInt(BLOCK), 1, 5]);
    expect(seen).toEqual([`action@${BLOCK}:1`, `payment@${BLOCK}:0`, `action@${BLOCK - 5}:1`, `action@${BLOCK - 6}:2`, `revocation@${BLOCK - 7}:3`, `payment@${BLOCK - 10}:4`]);
  });

  it("a statement about an address keeps the 20-byte subject the record's reads use", async () => {
    const { body } = await get(`/feed?at=${ARB}:${BLOCK - 5}&limit=500`);
    const a = body.items.find((x: any) => x.kind === "action" && x.block === String(BLOCK - 5));
    expect(a.subject).toBe(addr(0xabc));
  });
});

describe("who wrote an action", () => {
  const actions = async () => (await get(`/feed?at=${ARB}:${BLOCK}&limit=500`)).body.items.filter((x: any) => x.kind === "action");
  it("written by another party: the item says so and names the writer", async () => {
    const a = (await actions()).find((x: any) => x.block === String(BLOCK - 6));
    expect(a.subject).toBe(SUBJECT);
    expect(a.writtenBy).toEqual({ writer: OTHER, note: "Written by another party, not by the subject." });
  });
  it("written by the subject: nothing is added", async () => {
    const own = (await actions()).filter((x: any) => x.block !== String(BLOCK - 6));
    expect(own.length).toBe(2);
    for (const a of own) expect(a).not.toHaveProperty("writtenBy");
  });
});

describe("the end of a NablaZ grant", () => {
  it("GRANT_REVOKED is a revocation about the account, citing its own entry; an ignored one is not served", async () => {
    const { body } = await get(`/feed?at=${ARB}:${BLOCK}&limit=500`);
    expect(body.items.filter((x: any) => x.kind === "revocation")).toEqual([
      {
        chainId: ARB, kind: "revocation", subject: ACCOUNT, source: "nablaz:record", block: String(BLOCK - 7), logIndex: 3, timestamp: String(T - 2), timestampUtc: "2026-12-25T17:42:07Z",
        citations: [{ role: "entry", block: String(BLOCK - 7), time: String(T - 2), tx: hash(0x71), logIndex: 3 }],
      },
    ]);
  });
  it("a page that ends on it gives a cursor of rank 4, the revocations' own", async () => {
    const { body } = await get(`/feed?before=${encodeCursor([BigInt(T - 2), ARB, BigInt(BLOCK - 7), 3, 5])}&limit=1`);
    expect(decodeCursor(body.nextBefore)).toEqual([BigInt(T - 2), ARB, BigInt(BLOCK - 7), 3, 4]);
    expect((await get(`/feed?before=${body.nextBefore}&limit=500`)).body.items.map((x: any) => x.kind)).toEqual(["payment"]);
  });
});

describe("GET /count", () => {
  it("counts the actions and the revocations by kind and by chain", async () => {
    const { body } = await vi.waitFor(
      async () => {
        const r = await get("/count");
        expect(r.body.live.ready).toBe(true);
        return r;
      },
      { timeout: 20_000, interval: 100 },
    );
    const f = body.live.feedItems;
    expect(f.byKind).toEqual({ account: 0, grant: 0, payment: 2, "grant-seen-at-use": 0, revocation: 1, action: 3 });
    expect(f.byChain[ARB]).toEqual({ total: 6, byKind: f.byKind });
    expect(f.byChain["8453"].byKind).toMatchObject({ action: 0, revocation: 0 });
    expect(f.total).toBe(6);
  }, 30_000);
});

describe("the plan", () => {
  it("over 40,000 entries, /feed's statement and the count's read record_entries_feed, never the whole table", async () => {
    const pg = harness.t!.pg;
    await pg.exec(`insert into "${SCHEMA}".record_entries
      select (jsonb_populate_record(r, jsonb_build_object('id', 'fill-' || g, 'block_timestamp', r.block_timestamp - 3600 - g, 'block_number', r.block_number - 10000 - g,
        'kind_name', (array['PAY','PAY_AUTHORIZED','DEPOSIT','ACTION_STATEMENT','GRANT_SET'])[1 + g % 5]))).*
      from "${SCHEMA}".record_entries r, generate_series(1, 40000) g where r.tx_hash = '${TX}';
      analyze "${SCHEMA}".record_entries`);
    const plan = async (text: string, params: unknown[] = []) =>
      ((await pg.query(`explain ${text}`, params as any[])).rows as Record<string, string>[]).map((r) => r["QUERY PLAN"]).join("\n");
    for (const path of ["/feed?limit=100", `/feed?at=${ARB}:${BLOCK - 20000}&limit=100`]) {
      statements.length = 0;
      expect((await get(path)).status).toBe(200);
      const s = statements.find((x) => /from .*"?record_entries"?/.test(x.text) && /order by/i.test(x.text))!;
      expect(s.params, path).toEqual(expect.arrayContaining(["ACTION_STATEMENT", "GRANT_REVOKED"]));
      const p = await plan(s.text, s.params);
      expect(p, path).toMatch(/Index Scan (Backward )?using record_entries_feed/);
      expect(p, path).not.toMatch(/Seq Scan|Sort/);
    }
    const p = await plan(countSql(SCHEMA, "record_entries", BigInt(T - 5000), BigInt(T - 4900)));
    expect(p).toMatch(/record_entries_feed/);
    expect(p).not.toMatch(/Seq Scan/);
    expect(await plan(firstSql(SCHEMA, "record_entries"))).toMatch(/Index Scan using record_entries_feed/);
  }, 60_000);
});
