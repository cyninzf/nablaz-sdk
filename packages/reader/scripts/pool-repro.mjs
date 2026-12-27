#!/usr/bin/env node
// What an index build does when the database connection of its open batch fails, against a LOCAL Postgres, through Ponder 0.18.6's
// own pool (utils/pg.js createPool), its query builder (database/queryBuilder.js: the transaction retry loop) and its
// logger, with drizzle-orm's node-postgres session underneath, exactly as the reader runs them. Never a hosted database:
// the URL must point at 127.0.0.1 or localhost, or the script refuses.
//
//   node scripts/pool-repro.mjs <scenario> [--liveness] [--iptables] [--hang-ms N] [--idle-ms N] [--begin-fails N]
//   REPRO_PG_URL=postgres://postgres@127.0.0.1:55432/postgres   (required; local only)
//   REPRO_READER_DIR=<packages/reader of the tree under test>    (default: this script's package; resolves ponder there,
//                                                                  so a checkout of main runs main's unpatched modules)
// Scenarios:
//   reset      the batch transaction's connection gets a TCP RST while it waits on "chain calls" (attempt 1 only)
//   terminate  pg_terminate_backend on that connection's backend PID while it waits (attempt 1 only)
//   blackhole  that connection's path goes silent while it waits: no RST, no FIN, nothing (attempt 1 only)
//              locally a proxy stops forwarding (the proxy's kernel still answers TCP keepalive probes, so keepAlive
//              cannot fire here); with --iptables (CI, sudo) the client's packets are DROPPED by the kernel instead
//   begin-fail the connection is reset the moment it is handed out, so BEGIN itself fails (the first --begin-fails N
//              times, default 1). A failed BEGIN that keeps its connection costs the pool one of its nine slots.
// --liveness: the pool gets ponder.config.ts's POOL_LIVENESS; without it, Ponder's defaults (main).
// Every pool event (acquire, release, remove, error) is logged with the backend PID: whether a retry is handed the
// connection that failed is read off those lines, not inferred.

import net from "node:net";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const scenario = args[0];
const liveness = args.includes("--liveness");
const iptables = args.includes("--iptables");
const hangMs = Number(args[args.indexOf("--hang-ms") + 1] || 60_000) || 60_000;
// How long the transaction then sits idle on the wire, after the fault, before its next statement (a real batch: minutes of chain
// calls). Default 2 s. TCP keepAlive can only fire during this idle: with Linux defaults it needs 30 s + 75 s x 9.
const idleMs = args.includes("--idle-ms") ? Number(args[args.indexOf("--idle-ms") + 1]) : 2_000;
if (!["reset", "terminate", "blackhole", "begin-fail"].includes(scenario)) {
  console.error("usage: node scripts/pool-repro.mjs reset|terminate|blackhole|begin-fail [--liveness] [--iptables] [--hang-ms N]");
  process.exit(2);
}
const beginFails = args.includes("--begin-fails") ? Number(args[args.indexOf("--begin-fails") + 1]) : 1;
const url = new URL(process.env.REPRO_PG_URL ?? "");
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
  console.error("REPRO_PG_URL must point at a local Postgres (127.0.0.1 / localhost); refusing");
  process.exit(2);
}
const readerDir = process.env.REPRO_READER_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ponderDir = realpathSync(path.join(readerDir, "node_modules", "ponder"));
const req = createRequire(path.join(ponderDir, "package.json"));
const imp = (p) => import(pathToFileURL(path.join(ponderDir, "dist/esm", p)).href);
const { createPool } = await imp("utils/pg.js");
const { createQB } = await imp("database/queryBuilder.js");
const { createLogger } = await imp("internal/logger.js");
const { drizzle } = await import(pathToFileURL(req.resolve("drizzle-orm/node-postgres")).href);
const pg = req("pg");
const patched = (await import("node:fs")).readFileSync(path.join(ponderDir, "dist/esm/database/queryBuilder.js"), "utf8").includes("NablaZ transaction failed");
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + "s";
const note = (...m) => console.log("[repro " + at() + "]", ...m);
note("scenario=" + scenario, "liveness=" + liveness, "iptables=" + iptables, "ponder patched=" + patched);

// ── the fault proxy: forwards 127.0.0.1:<port> to the database, and can break one connection on demand ──
const pairs = new Map(); // client-side local port (as the proxy sees it: the client's remotePort) -> pair
const proxy = net.createServer((down) => {
  const up = net.connect(Number(url.port || 5432), url.hostname);
  const pair = { down, up, silent: false };
  pairs.set(down.remotePort, pair);
  down.on("data", (d) => { if (!pair.silent) up.write(d); });
  up.on("data", (d) => { if (!pair.silent) down.write(d); });
  const end = () => { down.destroy(); up.destroy(); pairs.delete(down.remotePort); };
  down.on("error", end); up.on("error", end); down.on("close", () => { if (!pair.silent) end(); }); up.on("close", () => { if (!pair.silent) end(); });
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const proxyPort = proxy.address().port;
const pairOf = (client) => pairs.get(client.connection.stream.localPort);
const iptRules = [];
const fault = {
  reset(client) { const p = pairOf(client); note("FAULT: TCP RST on the connection of pid " + client.processID); p.up.resetAndDestroy(); p.down.resetAndDestroy(); },
  blackhole(client) {
    if (iptables) {
      const lp = String(client.connection.stream.localPort);
      for (const r of [["OUTPUT", "--sport", lp], ["INPUT", "--dport", lp]]) {
        const rule = [r[0], "-p", "tcp", "-s", "127.0.0.1", r[1], r[2], "-j", "DROP"];
        execFileSync("sudo", ["iptables", "-I", ...rule]);
        iptRules.push(rule);
      }
      note("FAULT: kernel DROP (iptables) on the connection of pid " + client.processID + " (client port " + lp + ")");
    } else {
      pairOf(client).silent = true;
      note("FAULT: the proxy stops forwarding for pid " + client.processID + " (silent; sockets stay open)");
    }
  },
};
const cleanup = () => { for (const r of iptRules.splice(0)) try { execFileSync("sudo", ["iptables", "-D", ...r]); } catch {} };
process.on("exit", cleanup);

// ── Ponder's pool and query builder, as the reader builds them (user pool: max 9 of 30, Ponder's split) ──
const POOL_LIVENESS = { keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 60_000, maxLifetimeSeconds: 1_800 };
const logger = createLogger({ level: "warn", mode: "pretty" });
const connectionString = "postgres://" + (url.username || "postgres") + (url.password ? ":" + url.password : "") + "@127.0.0.1:" + proxyPort + url.pathname;
const pool = createPool({ connectionString, max: 9, application_name: "pool_repro_user", ...(liveness ? POOL_LIVENESS : {}) }, logger);
const slots = () => "total=" + pool.totalCount + " idle=" + pool.idleCount + " waiting=" + pool.waitingCount;
pool.on("acquire", (c) => note("pool acquire pid=" + c.processID, slots()));
pool.on("release", (err, c) => note("pool release pid=" + c.processID + (err ? " with error" : ""), slots()));
pool.on("remove", (c) => note("pool remove pid=" + c.processID, slots()));
const common = { logger, shutdown: { isKilled: false }, options: {}, metrics: new Proxy({}, { get: () => ({ observe() {}, inc() {} }) }) };
const qb = createQB(drizzle(pool, { casing: "snake_case" }), { common, isAdmin: false });
const admin = new pg.Client({ connectionString: process.env.REPRO_PG_URL });
await admin.connect();
await admin.query("drop table if exists pool_repro; create table pool_repro (id serial primary key, attempt int, v text)");

// The fault strikes attempt 1 only, at the point the scenario names. pool.connect() is wrapped to see which client
// each attempt gets (Ponder's transaction calls drizzle's, which calls pool.connect()).
let attempt = 0;
let connects = 0;
const connect = pool.connect.bind(pool);
pool.connect = async (...a) => {
  const c = await connect(...a);
  connects++;
  if (scenario === "begin-fail" && connects <= beginFails) {
    note("attempt " + (attempt + 1) + " is handed pid " + c.processID);
    fault.reset(c);
    await new Promise((r) => setTimeout(r, 50));
  }
  return c;
};

const run = qb.transaction(async (tx) => {
  attempt++;
  const client = tx.$client;
  note("attempt " + attempt + ": batch transaction on pid " + client.processID);
  await tx.wrap((db) => db.execute("insert into pool_repro (attempt, v) values (" + attempt + ", 'before the chain calls')"));
  if (attempt === 1 && scenario !== "begin-fail") {
    note("idle after the fault: " + idleMs / 1000 + " s");
    // The handler's chain calls: the transaction sits open and idle on the wire (minutes in a real batch; 2 s here).
    await new Promise((r) => setTimeout(r, 300));
    if (scenario === "reset") fault.reset(client);
    if (scenario === "blackhole") fault.blackhole(client);
    if (scenario === "terminate") {
      const r = await admin.query("select pg_terminate_backend($1) as ok", [client.processID]);
      note("FAULT: pg_terminate_backend(" + client.processID + ") = " + r.rows[0].ok);
    }
    await new Promise((r) => setTimeout(r, idleMs));
  }
  await tx.wrap((db) => db.execute("insert into pool_repro (attempt, v) values (" + attempt + ", 'after the chain calls')"));
  note("attempt " + attempt + ": statements done on pid " + client.processID);
});
const timeout = new Promise((r) => setTimeout(() => r("TIMEOUT"), hangMs));
const outcome = await Promise.race([run.then(() => "COMMITTED", (e) => "FAILED: " + String(e?.message ?? e).split("\n")[0]), timeout]);
const rows = (await admin.query("select attempt, v from pool_repro order by id")).rows;
note("OUTCOME " + outcome + " after " + attempt + " attempt(s); committed rows: " + JSON.stringify(rows), slots());
if (outcome === "TIMEOUT") note("no error and no progress for " + hangMs / 1000 + " s: the transaction is hung");
await admin.end();
cleanup();
process.exit(0);
