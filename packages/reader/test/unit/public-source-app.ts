// The reader's own app (read-route-harness.ts) over a database that also holds the public-source store, filled from the
// fixtures, for the route tests with the flag on and off. Two runs, a workflow, a repository and an organization are
// removed before anything is read, and the removals table is then dropped: a route that reads it fails. Every statement the database gets is kept. Not a test
// file itself.

import { readFileSync } from "node:fs";
import { CHAINS } from "../../src/chains.ts";
import { buildEntry, type PublicSourceEntry, type RunObs } from "../../src/api/public-source.ts";
import type { Exec } from "../../src/api/public-source-store.ts";
import { TOMBSTONES, migrate, putEntry, remove, type Removal } from "../../scripts/public-source/store-write.ts";
import { harness, ponderApi } from "./read-route-harness.ts";
import { SCHEMA, addr, externalPaymentRow, hash, insert, recordRow, vaultPaymentRow } from "./search-db.ts";

const fx = JSON.parse(readFileSync(new URL("../fixtures/s263-public-source-gh-aw.json", import.meta.url), "utf8")) as { org: RunObs[] };
export const ENTRIES = fx.org.map(buildEntry).flatMap((b) => (b.ok ? [b.entry] : []));
const perOwner = (o: string) => ENTRIES.filter((e) => e.subject.owner === o).length;
/** Removed: the only entry of its organization, and one of an organization that keeps others. */
export const REMOVED_ALONE = ENTRIES.find((e) => perOwner(e.subject.owner) === 1)!;
export const REMOVED_ONE = ENTRIES.find((e) => perOwner(e.subject.owner) > 1)!;
/** The wider removals, each with its neighbours: what is inside goes, what is beside it stays. */
export const WIDER: { removal: Exclude<Removal, { scope: "run" }>; inside: (e: PublicSourceEntry) => boolean }[] = [
  { removal: { scope: "workflow", repository: "dotnet/msbuild", path: ".github/workflows/dreaming.agent.lock.yml" }, inside: (e) => e.subject.repo === "msbuild" && e.run.workflowPath.endsWith("/dreaming.agent.lock.yml") },
  { removal: { scope: "repository", repository: "microsoft/scope" }, inside: (e) => e.subject.owner === "microsoft" && e.subject.repo === "scope" },
  { removal: { scope: "organization", organization: "githubnext" }, inside: (e) => e.subject.owner === "githubnext" },
];
export const LISTED = ENTRIES.filter((e) => e !== REMOVED_ALONE && e !== REMOVED_ONE && !WIDER.some((w) => w.inside(e)));
export const newestFirst = (es: PublicSourceEntry[]) =>
  es.slice().sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || (a.id < b.id ? 1 : -1)).map((e) => e.id);

export const AS_OF = 600_000_000;
export const FRONTIER = Date.parse("2026-12-20T00:00:00Z") / 1000;
export const sent: string[] = [];

export async function publicSourceApi() {
  const api = await ponderApi();
  const { pg } = harness.t!;
  const x: Exec = async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[];
  await migrate(x);
  for (const e of ENTRIES) await putEntry(x, e);
  for (const e of [REMOVED_ALONE, REMOVED_ONE]) await remove(x, { scope: "run", run: e.id });
  for (const w of WIDER) await remove(x, w.removal);
  await pg.exec(`drop table ${TOMBSTONES}`);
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
