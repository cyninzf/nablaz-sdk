// S254 record search: query time for five representative searches (src/api/search.ts) on a synthetic test database at
// production-like volume. PGlite (Postgres 16 in WebAssembly, one process) with the tables and indexes Ponder builds
// from ponder.schema.ts (test/unit/search-db.ts), seeded by SQL with a fixed seed. Not the served Postgres: the plans
// and their shape carry over, the absolute times do not. Prints each search's median wall time over five warm runs
// (its statements plus the read of its rows by id; no RPC), its fact count, and the indexes its plans name.
//
// Usage, from packages/reader:
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-measure.ts [dir] [scale]
// dir: an on-disk PGlite directory (default: in memory). scale: row-count multiplier (default 1: 2M external payments,
// 1M rail settlements, 1M redemptions, 20k record entries, 5k vault payments).

import { performance } from "node:perf_hooks";
import { parseSearch, runSearch, searchSql } from "../src/api/search.ts";
import { CHAINS } from "../src/chains.ts";
import { SCHEMA, openTestDb, testDeps } from "../test/unit/search-db.ts";

const dir = process.argv[2] && process.argv[2] !== "-" ? process.argv[2] : undefined;
const scale = Number(process.argv[3] ?? 1);
const N = { ep: 2_000_000 * scale, rail: 1_000_000 * scale, red: 1_000_000 * scale, rec: 20_000 * scale, vp: 5_000 * scale };
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const T0 = Date.UTC(2026, 7, 15) / 1000; // 2026-08-15
const SPAN = 120 * 86_400; // to 2026-12-13
const SERVED = [42161, 8453, 137, 10, 59144];
const NABLA_RECORD = Object.values(CHAINS).find((c) => c.chainId === 42161)!.nabla.NablaRecord!.toLowerCase();

const t = await openTestDb(dir);
const pg = t.pg;
const log = (s: string) => console.error(`${new Date().toISOString()} ${s}`);

// An address from an integer, and the time, chain and block of row i of n.
const A = (e: string) => `'0x' || substr(md5((${e})::text), 1, 32) || substr(md5((${e})::text || 'x'), 1, 8)`;
const TS = (n: number) => `(${T0} + floor(i::numeric * ${SPAN} / ${n}))`;
const BLOCK = (chain: string, n: number) =>
  `(case ${chain} when 8453 then 30000000 + floor((${TS(n)} - ${T0}) / 2) when 42161 then 500000000 + (${TS(n)} - ${T0}) * 4 else 75000000 + floor((${TS(n)} - ${T0}) / 2) end)`;
const usd = (chain: string, other: string) => `(case ${chain} when 8453 then '${BASE_USDC}' when 42161 then '${ARB_USDC}' else ${other} end)`;

log(`seeding ${JSON.stringify(N)} into ${dir ?? "memory"}`);
await pg.exec(`set search_path to "${SCHEMA}"; select setseed(0.254);`);
const ex = async (label: string, sql: string) => {
  const s = performance.now();
  await pg.exec(sql);
  log(`${label} ${Math.round(performance.now() - s)} ms`);
};
// Payments: 70% Base, 20% Arbitrum, 10% Polygon; 80% USDC where listed; 30% round dollar amounts ($1-$20), the rest
// log-uniform $0.001-$10,000; one payer in ten from 997 busy addresses, one payee in five from 101.
await ex(
  "external_payments",
  `insert into external_payments (id, chain_id, block_number, block_timestamp, tx_hash, log_index, reproduce, reproduce_get_logs, source, payer, payee, token, amount)
   select 'ep-' || i, chain, ${BLOCK("chain", N.ep)}, ${TS(N.ep)}, '0x' || md5(i::text) || md5(i::text || 't'), 1, 'r', 'r', 'delegation_manager',
     case when i % 10 = 0 then ${A("'hot' || (i % 997)")} else ${A("'p' || i")} end,
     case when i % 5 = 0 then ${A("'hotpayee' || (i % 101)")} else ${A("'q' || i")} end,
     case when random() < 0.8 then ${usd("chain", A("'tok' || (i % 50)"))} else ${A("'tok' || (i % 50)")} end,
     case when random() < 0.3 then (1 + floor(random() * 20)) * 1000000 else floor(power(10, 3 + random() * 7)) end
   from (select i, case when i % 10 < 7 then 8453 when i % 10 < 9 then 42161 else 137 end as chain from generate_series(1, ${N.ep}) i) x`,
);
// Rail (Base only): micro-payments, $0.001 / $0.01 / $0.1 mostly; 5,000 authorizers; 50 intakes (the payTo addresses).
await ex(
  "rail_settlements",
  `insert into rail_settlements (id, chain_id, block_number, block_timestamp, tx_hash, log_index, token, authorizer, nonce, intake, amount, transfer_log_index, final_receiver, final_log_index, forward_hops, executor, executor_kind)
   select 'rail-' || i, 8453, ${BLOCK("8453", N.rail)}, ${TS(N.rail)}, '0x' || md5(i::text || 'r') || md5(i::text || 'rr'), 0, '${BASE_USDC}',
     ${A("'auth' || (i % 5000)")}, '0x' || md5(i::text || 'n') || md5(i::text || 'nn'), ${A("'intake' || (i % 50)")},
     (array[1000, 10000, 100000, 1000, 10000, 50000])[1 + (i % 6)] + case when random() < 0.2 then floor(random() * 1000000) else 0 end,
     1, ${A("'intake' || (i % 50)")}, 1, 0, ${A("'exec' || (i % 20)")}, 'tx-from'
   from generate_series(1, ${N.rail}) i`,
);
await ex(
  "external_redemptions",
  `insert into external_redemptions (id, chain_id, block_number, block_timestamp, tx_hash, log_index, reproduce, reproduce_get_logs, root_delegator, redeemer, delegate, delegator, authority, hop, delegation_hash, enforcers, shape, label, had_transfer, possibly_moved, window_transfers, unflagged_transfers, root_check)
   select 'red-' || i, chain, ${BLOCK("chain", N.red)}, ${TS(N.red)}, '0x' || md5(i::text || 'd') || md5(i::text || 'dd'), 2, 'r', 'r',
     ${A("'root' || (i % 20000)")}, ${A("'del' || (i % 3000)")}, ${A("'del' || (i % 3000)")}, ${A("'root' || (i % 20000)")}, '0x' || repeat('0', 64), 'root',
     '0x' || md5(i::text || 'h') || md5(i::text || 'hh'), '[]'::json, 'c', '(c)', false, false, 0, 0, case when i % 50 = 0 then 'incomplete' else null end
   from (select i, case when i % 10 < 6 then 8453 when i % 10 < 9 then 42161 else 10 end as chain from generate_series(1, ${N.red}) i) x`,
);
await ex(
  "record_entries",
  `insert into record_entries (id, chain_id, block_number, block_timestamp, tx_hash, log_index, reproduce, reproduce_get_logs, emitter, subject, kind, kind_name, writer, writer_auth, counterparty, counterparty_auth, policy_hash, policy_version, asset, amount, amount_commitment, obligation_ref, source, time, seq, submitter, authority_ignored)
   select 'rec-' || i, 42161, ${BLOCK("42161", N.rec)}, ${TS(N.rec)}, '0x' || md5(i::text || 'e') || md5(i::text || 'ee'), 0, 'r', 'r', '${NABLA_RECORD}',
     ${A("'acct' || (i % 400)")}, '0x' || repeat('1', 64), 'PAY_AUTHORIZED', ${A("'acct' || (i % 400)")}, '0x' || repeat('2', 64), ${A("'vault' || (i % 900)")}, '0x' || repeat('3', 64),
     '0x' || repeat('0', 64), 0, '${ARB_USDC}', (1 + floor(random() * 50)) * 1000000, '0x' || repeat('0', 64), '0x' || repeat('0', 64), '0x' || repeat('0', 64), ${TS(N.rec)}, i, ${A("'acct' || (i % 400)")}, false
   from generate_series(1, ${N.rec}) i`,
);
await ex(
  "vault_payments",
  `insert into vault_payments (id, chain_id, block_number, block_timestamp, tx_hash, log_index, reproduce, reproduce_get_logs, token, vault, account, grantee, nonce, payee, value, submitter, envelope_label, envelope_status, settlements, settlement_ordinal_in_tx, settlements_in_tx, calls_status)
   select 'vp-' || i, 42161, ${BLOCK("42161", N.vp)}, ${TS(N.vp)}, '0x' || md5(i::text || 'v') || md5(i::text || 'vv'), 0, 'r', 'r', '${ARB_USDC}', ${A("'vault' || (i % 900)")}, ${A("'acct' || (i % 400)")},
     ${A("'grantee' || (i % 400)")}, '0x' || md5(i::text || 'vn') || md5(i::text || 'vnn'), ${A("'payee' || (i % 300)")}, floor(power(10, 3 + random() * 5)), ${A("'sub' || (i % 10)")}, '(a)', 'determinate', 1, 0, 1, 'n'
   from generate_series(1, ${N.vp}) i`,
);
await ex("analyze", "analyze");

// A busy payer's and a quiet address's prefixes, read from the data.
const hot = (await pg.query<{ p: string }>(`select payer as p from external_payments where id = 'ep-10'`)).rows[0]!.p.slice(0, 8);
const quiet = (await pg.query<{ p: string }>(`select payee as p from external_payments where id = 'ep-${Math.floor(N.ep / 2) + 7}'`)).rows[0]!.p.slice(0, 8);

const asOf = new Map(SERVED.map((c) => [c, 10n ** 12n]));
const SEARCHES: [string, Record<string, string>][] = [
  ['"about $12 last Tuesday": one day, $11-$13, every chain', { from: "2026-12-08", to: "2026-12-08", amountMin: "11", amountMax: "13" }],
  ["the homepage example: Oct 25 2026, exactly $0.01", { from: "2026-10-25", to: "2026-10-25", amountMin: "0.01", amountMax: "0.01" }],
  [`a quiet address prefix alone (${quiet}), every chain, all time`, { counterparty: quiet }],
  [`a busy payer's prefix (${hot}) within 31 days`, { counterparty: hot, from: "2026-11-01", to: "2026-12-01" }],
  ["an amount alone, all time: $1.00-$1.25, every chain", { amountMin: "1", amountMax: "1.25" }],
  ["a 31-day window alone on Base, no other filter", { chain: "8453", from: "2026-11-01", to: "2026-12-01" }],
];

const rows: string[] = [];
for (const [label, params] of SEARCHES) {
  const q = parseSearch(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, [v]])), SERVED);
  if ("error" in q) throw new Error(`${label}: ${q.error}`);
  const deps = testDeps(t, asOf);
  let body = await runSearch(q, deps); // warm
  const ms: number[] = [];
  for (let k = 0; k < 5; k++) {
    const s = performance.now();
    body = await runSearch(q, deps);
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  const indexes = new Set<string>();
  let seq = false;
  for (const c of q.chains) {
    const plan = (await pg.query<{ "QUERY PLAN": string }>(`explain ${searchSql(SCHEMA, c, asOf.get(c)!, q)}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
    for (const m of plan.matchAll(/(?:Index Scan(?: Backward)? using|Index Only Scan(?: Backward)? using|Bitmap Index Scan on) ([a-z0-9_]+)/g)) indexes.add(m[1]!);
    if (/Seq Scan/.test(plan)) seq = true;
  }
  rows.push(`| ${label} | ${ms[2]!.toFixed(1)} | ${ms[0]!.toFixed(1)}-${ms[4]!.toFixed(1)} | ${body.facts.length}${body.more ? " (more)" : ""} | ${[...indexes].sort().join(", ")}${seq ? " + Seq Scan" : ""} |`);
  log(`${label}: median ${ms[2]!.toFixed(1)} ms`);
}
console.log(`rows: ${JSON.stringify(N)}`);
console.log("| search | median ms | min-max ms | facts | indexes in the plans |");
console.log("|---|---|---|---|---|");
for (const r of rows) console.log(r);
await t.close();
