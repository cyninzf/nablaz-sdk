#!/usr/bin/env node
// S259 B5 / A4: replay one Base range through the reader of a given tree (its own node_modules, so main's tree runs
// main's code), on a LOCAL Postgres, never V3's. Measures wall time to Ponder's /ready, Ponder's own per-event handler
// time and RPC time (its /metrics), then stops the reader. The rows are left in the schema for the row diff.
//
//   node scripts/s259-replay.mjs <tree-root> <schema> <port> <out.json>
//   REPLAY_PG_URL=postgres://postgres@127.0.0.1:55432/postgres (local only), REPLAY_FROM, REPLAY_TO (Base blocks)
// Sources as V3 had them at this height: READER_CHAINS=8453, READER_SOURCES=external, READER_EXTERNAL_FROM sets
// every external source's start to max(REPLAY_FROM, its deployment), so the EIP-3009 rail (from 66,158,097) stays out.
// The RPC URLs are the Codespace's own Base pair (CHAINS[8453].rpcEnv and .groundingRpcEnv, src/chains.ts); never printed.

import { spawn } from "node:child_process";
import { openSync, writeFileSync } from "node:fs";
import path from "node:path";

const [root, schema, port, out] = process.argv.slice(2);
const url = new URL(process.env.REPLAY_PG_URL ?? "");
const dbName = url.pathname.slice(1) || "postgres";
if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("REPLAY_PG_URL must be a local Postgres");
const from = process.env.REPLAY_FROM, to = process.env.REPLAY_TO;
const dir = path.join(root, "packages/reader");
const log = openSync(out.replace(/\.json$/, ".log"), "w");
const t0 = Date.now();
const child = spawn(path.join(dir, "node_modules/.bin/ponder"), ["start", "--schema", schema, "--port", port, "--hostname", "127.0.0.1"], {
  cwd: dir,
  stdio: ["ignore", log, log],
  env: { ...process.env, DATABASE_URL: process.env.REPLAY_PG_URL, READER_CHAINS: "8453", READER_SOURCES: "external", READER_EXTERNAL_FROM: "8453:" + from, READER_END_BLOCK: to, PONDER_TELEMETRY_DISABLED: "true", NO_COLOR: "1" },
});
let exited = null;
child.on("exit", (c) => (exited = c));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ready = false;
while (!ready && exited === null && Date.now() - t0 < 3_600_000) {
  await sleep(2_000);
  ready = await fetch("http://127.0.0.1:" + port + "/ready").then((r) => r.status === 200, () => false);
}
const wallMs = Date.now() - t0;
const metrics = ready ? await fetch("http://127.0.0.1:" + port + "/metrics").then((r) => r.text()) : "";
child.kill("SIGTERM");
await sleep(3_000);
const pick = (re) => [...metrics.matchAll(re)].map((m) => [m[1], Number(m[2])]);
const result = {
  ready, exited, wallMs, from, to, schema, database: dbName,
  handlerSum: Object.fromEntries(pick(/^ponder_indexing_function_duration_sum\{event="([^"]+)"\} ([\d.e+-]+)$/gm)),
  handlerCount: Object.fromEntries(pick(/^ponder_indexing_function_duration_count\{event="([^"]+)"\} ([\d.e+-]+)$/gm)),
  rpcSum: Object.fromEntries(pick(/^ponder_indexing_rpc_requests_duration_sum\{[^}]*method="([^"]+)"[^}]*\} ([\d.e+-]+)$/gm)),
  rpcCount: Object.fromEntries(pick(/^ponder_indexing_rpc_requests_duration_count\{[^}]*method="([^"]+)"[^}]*\} ([\d.e+-]+)$/gm)),
  // Every chain-call and store line Ponder exposes (per action/method, cache hits and misses), as Ponder wrote them.
  raw: metrics.split("\n").filter((l) => /^ponder_(indexing_rpc_action_duration_(sum|count)|indexing_rpc_requests_total|indexing_cache_requests_total|indexing_rpc_prefetch_total|rpc_request_duration_(sum|count)|indexing_store_queries_total|indexing_store_raw_sql_duration_(sum|count)|indexing_cache_query_duration_(sum|count)|database_method_duration_(sum|count))/.test(l)),
};
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ready, exited, wallMs }));
