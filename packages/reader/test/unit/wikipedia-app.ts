// The reader's own app (read-route-harness.ts) over a database that also holds Wikipedia entries, for the route tests
// with the switch on and off. The removals table is dropped before anything is read: a route that reads it fails. Every
// statement the database gets is kept. Not a test file itself.

import { CHAINS } from "../../src/chains.ts";
import type { Exec } from "../../src/api/wikipedia-source.ts";
import { REMOVALS, createTables, putEntry, removeAsked, type Entry } from "../../scripts/wikipedia-source/store.ts";
import { harness, ponderApi } from "./read-route-harness.ts";
import { SCHEMA, addr, externalPaymentRow, hash, insert, recordRow, vaultPaymentRow } from "./search-db.ts";
import { sha1 } from "./wikipedia-fake.ts";

export const AS_OF = 600_000_000;
const FRONTIER = Date.parse("2026-12-20T00:00:00Z") / 1000;
export const sent: string[] = [];
const T = Date.now();
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString();

const entry = (n: number, o: Partial<Entry> = {}): Entry => ({
  agentVersion: n + 3, undoneVersion: n + 2, beforeVersion: n + 1, agentSha1: sha1(`good ${n}`), undoneSha1: sha1(`bad ${n}`), beforeSha1: sha1(`good ${n}`),
  articleId: n, articleTitle: `Article ${n}`, undoneAt: at(T - n * 60_000), secondsAfter: 4, latest: true, checkedAt: at(T - 60_000), ...o,
});
/** 60 entries, the newest first; then one last read 49 hours ago, and one removed. */
export const LISTED = Array.from({ length: 60 }, (_, i) => entry((i + 1) * 100, i === 0 ? { articleTitle: 'A “quoted” & <b>title</b>', latest: false } : {}));
export const LATE = entry(50_000, { articleTitle: "Read too long ago", checkedAt: at(T - 49 * HOUR) });
export const REMOVED = entry(60_000, { articleTitle: "Removed one" });

export async function wikipediaApi() {
  const api = await ponderApi();
  const { pg } = harness.t!;
  const x: Exec = async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[];
  await createTables(x);
  for (const e of [...LISTED, LATE, REMOVED]) await putEntry(x, e);
  await removeAsked(x, { entry: String(REMOVED.agentVersion) });
  await pg.exec(`drop table ${REMOVALS}`);
  // The record itself: a few rows, and what /count waits for (Ponder's own two tables: ready, and each chain's checkpoint).
  const T0 = BigInt(Date.parse("2026-12-15T12:00:00Z") / 1000);
  const ev = (n: number) => ({ chainId: 42161, block: BigInt(1000 + n), ts: T0 + BigInt(n), tx: hash(0x7000 + n), log: n });
  await insert(harness.t!, "record_entries", [recordRow(ev(1), { subject: addr(1), writer: addr(1), kindName: "GRANT_SET" }), recordRow(ev(2), { subject: addr(2), writer: addr(2), kindName: "ACCOUNT_OPENED" })]);
  await insert(harness.t!, "vault_payments", [vaultPaymentRow(ev(3), { account: addr(1), payee: addr(3) })]);
  await insert(harness.t!, "external_payments", [externalPaymentRow(ev(4), { payer: addr(4), payee: addr(5) })]);
  await pg.exec(`create table if not exists "${SCHEMA}"._ponder_meta (key text primary key, value jsonb); insert into "${SCHEMA}"._ponder_meta values ('app', '{"is_ready":1}');
    create table if not exists "${SCHEMA}"._ponder_checkpoint (chain_id bigint primary key, latest_checkpoint text)`);
  for (const c of Object.values(CHAINS)) await pg.query(`insert into "${SCHEMA}"._ponder_checkpoint values ($1, $2)`, [c.chainId, String(FRONTIER) + "0".repeat(65)]);
  const query = pg.query.bind(pg);
  pg.query = ((text: string, ...a: unknown[]) => {
    sent.push(text);
    return (query as (...x: unknown[]) => unknown)(text, ...a);
  }) as typeof pg.query;
  return api;
}

export type App = { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
/** Loads the app under `env`; the caller has mocked ponder:schema and ponder:api. */
export async function loadApp(env: Record<string, string>): Promise<App> {
  Object.assign(process.env, { NABLAZ_FEED: "on", READER_END_BLOCK: String(AS_OF), ...env });
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  return (await import("../../src/api/index.ts")).default as App;
}
