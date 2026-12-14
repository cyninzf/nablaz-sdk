// A test database for GET /search (src/api/search.ts): PGlite with the tables and indexes Ponder itself creates from
// ponder.schema.ts (its getSql, the DDL of a real deployment), rows written and read back through drizzle with
// Ponder's own column types, so a row comes back as GET /read's queries return it. Used by test/unit/search.test.ts
// and scripts/search-measure.ts. Not a test file itself.

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "../../ponder.schema.ts";
// @ts-expect-error: an internal path outside Ponder's exports; its declaration sits under dist/types, not beside it.
import { getSql } from "../../node_modules/ponder/dist/esm/drizzle/kit/index.js";
import { CHAINS } from "../../src/chains.ts";
import { permissionIdOf } from "../../src/api/feed.ts";
import type { SearchContext, SearchDeps, SearchTable } from "../../src/api/search.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// drizzle-orm as Ponder resolves it: the same instance its tables are built with.
const ponderReq = createRequire(realpathSync(path.join(root, "node_modules", "ponder", "package.json")));
const { drizzle } = (await import(ponderReq.resolve("drizzle-orm/pglite"))) as { drizzle: (c: PGlite, o: object) => any };
const { inArray } = (await import(ponderReq.resolve("drizzle-orm"))) as { inArray: (c: unknown, v: unknown[]) => unknown };

export const SCHEMA = "reader_search_test";

export const TABLES = {
  record_entries: schema.recordEntries,
  vault_payments: schema.vaultPayments,
  external_payments: schema.externalPayments,
  rail_settlements: schema.railSettlements,
  external_redemptions: schema.externalRedemptions,
  external_permissions: schema.externalPermissions,
} as const;

export type TestDb = { pg: PGlite; db: any; close: () => Promise<void> };

/** A fresh database with every table and index of ponder.schema.ts, in SCHEMA. `dir` for an on-disk one. */
export async function openTestDb(dir?: string): Promise<TestDb> {
  const pg = new PGlite(dir);
  // The reorg tables Ponder builds beside each table draw their ids from this sequence (its getReorgSequenceName).
  await pg.exec(`create sequence if not exists public.operation_id; create schema if not exists "${SCHEMA}"; set search_path to "${SCHEMA}"`);
  const ddl = getSql(schema as never);
  for (const st of ddl.tables.sql) await pg.exec(st);
  for (const st of ddl.indexes.sql) await pg.exec(st);
  const db = drizzle(pg, { casing: "snake_case" });
  return { pg, db, close: () => pg.close() };
}

/** Inserts rows through drizzle (Ponder's column mapping), in batches. */
export async function insert(t: TestDb, table: keyof typeof TABLES, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 500) await t.db.insert(TABLES[table]).values(rows.slice(i, i + 500));
}

/** The deps GET /search gets in src/api/index.ts, over this database. Labels: given per row id (the RPC is not here). */
export function testDeps(t: TestDb, asOf: Map<number, bigint>, labels: Map<string, unknown> = new Map()): SearchDeps & { statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    schema: SCHEMA,
    asOf,
    query: async (sql) => (statements.push(sql), (await t.pg.query<Record<string, unknown>>(sql)).rows),
    rowsById: (table: SearchTable, ids: string[]) => t.db.select().from(TABLES[table]).where(inArray(TABLES[table].id, ids)),
    context: async (rows) => {
      const ctx: SearchContext = { labels: new Map(), cites: new Map(), paymentPermissions: new Map() };
      for (const m of rows.values()) for (const r of m.values()) if (labels.has(String(r.id))) ctx.labels.set(r, labels.get(String(r.id)) as never);
      const ids = [...new Set([...rows.get("external_payments")!.values()].map(permissionIdOf).filter((x): x is string => !!x))];
      const perms = ids.length ? await t.db.select().from(TABLES.external_permissions).where(inArray(TABLES.external_permissions.id, ids)) : [];
      ctx.paymentPermissions = new Map(perms.map((p: { id: string }) => [p.id, p]));
      return ctx;
    },
  };
}

/** Rows read back as GET /read reads them. */
export const readBack = (t: TestDb, table: keyof typeof TABLES, ids: string[]) => t.db.select().from(TABLES[table]).where(inArray(TABLES[table].id, ids));

// ── Row builders: every NOT NULL column, overridable ──────────────────

const h = (n: number | bigint, bytes: number) => `0x${BigInt(n).toString(16).padStart(bytes * 2, "0")}`;
export const addr = (n: number | bigint) => h(n, 20);
export const hash = (n: number | bigint) => h(n, 32);

const evidence = (o: { chainId: number; block: bigint; ts: bigint; tx: string; log: number }) => ({
  chainId: o.chainId,
  blockNumber: o.block,
  blockTimestamp: o.ts,
  txHash: o.tx,
  logIndex: o.log,
  reproduce: `cast logs ${o.tx}`,
  reproduceGetLogs: `{"tx":"${o.tx}"}`,
});
type Ev = Parameters<typeof evidence>[0];
const idOf = (o: Ev) => `${o.chainId}-${o.tx}-${o.log}`;

export const vaultPaymentRow = (o: Ev, x: Record<string, unknown> = {}) => ({
  id: idOf(o),
  ...evidence(o),
  token: addr(1),
  vault: addr(2),
  account: addr(3),
  grantee: addr(4),
  nonce: hash(5),
  transferLogIndex: o.log + 1,
  reproduceTransfer: null,
  payee: addr(6),
  value: 1n,
  submitter: addr(7),
  envelopeLabel: "(a) within mandate by construction",
  envelopeStatus: "determinate",
  settlements: 1,
  settlementOrdinalInTx: 0,
  settlementsInTx: 1,
  callsStatus: "not determinable",
  ...x,
});

export const externalPaymentRow = (o: Ev, x: Record<string, unknown> = {}) => ({
  id: idOf(o),
  ...evidence(o),
  source: "delegation_manager",
  payer: addr(11),
  payee: addr(12),
  token: addr(1),
  amount: 1n,
  permissionId: null,
  ...x,
});

export const redemptionRow = (o: Ev, x: Record<string, unknown> = {}) => ({
  id: idOf(o),
  ...evidence(o),
  rootDelegator: addr(11),
  redeemer: addr(13),
  delegate: addr(13),
  delegator: addr(11),
  authority: hash(0),
  hop: "root",
  delegationHash: hash(14),
  enforcers: [],
  shape: "c",
  label: "(c) observed transfer, terms not established",
  hadTransfer: false,
  possiblyMoved: false,
  windowTransfers: 0,
  unflaggedTransfers: 0,
  rootCheck: null,
  ...x,
});

export const railRow = (o: Omit<Ev, never>, x: Record<string, unknown> = {}) => ({
  id: idOf(o),
  chainId: o.chainId,
  blockNumber: o.block,
  blockTimestamp: o.ts,
  txHash: o.tx,
  logIndex: o.log,
  token: addr(1),
  authorizer: addr(21),
  nonce: hash(22),
  intake: addr(23),
  amount: 1n,
  transferLogIndex: o.log + 1,
  finalReceiver: addr(23),
  finalLogIndex: o.log + 1,
  forwardHops: 0,
  executor: addr(24),
  executorKind: "tx-from",
  executorLogIndex: null,
  ...x,
});

export const recordRow = (o: Ev, x: Record<string, unknown> = {}) => ({
  id: idOf(o),
  ...evidence(o),
  // A real emitter: the reproducing line names the record it read.
  emitter: Object.values(CHAINS).find((c) => c.chainId === 42161)!.nabla.NablaRecord!.toLowerCase(),
  subject: addr(3),
  kind: hash(32),
  kindName: "PAY_AUTHORIZED",
  writer: addr(3),
  writerAuth: hash(33),
  counterparty: addr(2),
  counterpartyAuth: hash(34),
  policyHash: hash(0),
  policyVersion: 0n,
  asset: addr(1),
  amount: 1n,
  amountCommitment: hash(0),
  obligationRef: hash(0),
  source: hash(0),
  time: o.ts,
  seq: BigInt(o.log),
  submitter: addr(3),
  authorityIgnored: false,
  ...x,
});
