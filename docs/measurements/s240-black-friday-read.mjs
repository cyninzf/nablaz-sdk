#!/usr/bin/env node
// S240: the Black Friday read. Did the consumer-agent wave show up on the record? Feed items per UTC day, per chain,
// per kind (grant · payment · account), for the window Mon 2026-11-16 .. Tue 2026-12-02 inclusive (17 UTC days), so
// the Black Friday weekend (Fri 11-27 .. Mon 11-30) sits inside its own baseline. Read-only; re-runnable.
//
//   node docs/measurements/s240-black-friday-read.mjs --plan   settings, settled check, plain EXPLAIN (never ANALYZE)
//                                                              of every statement, the plan gate. Nothing is counted.
//   node docs/measurements/s240-black-friday-read.mjs          the run (settled check + plan gate first, same session).
//   ... --inside <plan|run>                                    inside the console (the app's DATABASE_URL).
//
// Access: a throwaway Fly console with the app's DATABASE_URL (runbook docs/runbooks/hosted-read.md, R-S194-7; the
// s233-record-size.mjs / s237-timed-full-count.mjs form). Afterwards it lists machines and fails unless exactly ONE
// remains. Output is URL-masked and Fly 6PN (fdaa:) addresses are redacted.
//
// Statements: EXACTLY GET /count's baseline shape (countSql, packages/reader/src/api/count.ts): one UTC day of chain
// time per statement, a RANGE on block_timestamp (the leading column of each table's *_feed index), grouped by chain
// (and kind_name on record_entries), one table at a time. 17 days x 4 tables = 68 statements. No joins, no CTEs.
// Kinds as src/api/feed.ts: account = record_entries ACCOUNT_OPENED; grant = record_entries GRANT_SET +
// external_permissions; payment = vault_payments + external_payments. Day = UTC day of block_timestamp (chain time).
// Gates, all before any count:
//   - Ponder is_ready = 1 and all four *_feed indexes present (count.ts readySql): else exit 6.
//   - Settled: every chain's indexed head >= window end + 3600 s (HISTORY_SETTLED_SECONDS), so no counted day can
//     still move; exactly the five chains 10, 137, 8453, 42161, 59144 in the checkpoint table. Else exit 6.
//   - Plan gate (stricter than S237): every plan's scan must be an Index / Index Only / Bitmap scan USING that table's
//     *_feed index; a Seq Scan, a join, a subplan or any other relation stops with exit 4.
//     AMENDED by CTO ruling S240 option 2 (after plan pass 1 halted on the 4-row record_entries and 1-row
//     vault_payments): on those two tables ONLY a Seq Scan of the own table is admitted iff the plan's cost <= 10.
//     external_permissions and external_payments are unchanged. enable_seqscan is never used.
// Session: ONE transaction, READ ONLY, REPEATABLE READ (one snapshot, nothing written), SET LOCAL statement_timeout
// 30s (the read-only pool's own bound) and max_parallel_workers_per_gather = 0. The cluster config is never changed.
// Health: GET https://read.nablaz.io/ready (x-nablaz-caller: se) from the Codespace before and after, and inside
// before each table's batch of 17 days and after the last. Any non-200 stops the run at once (exit 5); no resume.

import { execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = "nablaz-reader";
const READY_URL = "https://read.nablaz.io/ready";
const STATEMENT_TIMEOUT = "30s";
const SETTLED_SECONDS = 3600;
const START = Date.UTC(2026, 10, 16) / 1000; // Mon 2026-11-16T00:00:00Z
const DAYS = 17; // through Tue 2026-12-02 (end exclusive 2026-12-03T00:00:00Z)
const END = START + DAYS * 86400;
const CHAINS = [137, 8453, 42161, 59144, 10];
const FEED_TABLES = ["record_entries", "external_permissions", "vault_payments", "external_payments"];
const RECORD_KIND = { ACCOUNT_OPENED: "account", GRANT_SET: "grant" };
const TABLE_KIND = { external_permissions: "grant", vault_payments: "payment", external_payments: "payment" };

const mask = (s) => s.replace(/(postgres(ql)?|https?|wss?):\/\/[^"\s]+/g, (u) => (u.startsWith(READY_URL) ? u : "[url]")).replace(/fdaa:[0-9a-f:]+/gi, "[6pn]");
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);

async function ready() {
  const t0 = Date.now();
  try {
    const r = await fetch(READY_URL, { headers: { "x-nablaz-caller": "se" }, signal: AbortSignal.timeout(10_000) });
    await r.text();
    return { at: new Date().toISOString(), status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { at: new Date().toISOString(), status: `fail:${e?.name}`, ms: Date.now() - t0 };
  }
}

async function outside(m) {
  const flyctl = path.join(homedir(), ".fly/bin/flyctl");
  const self = fileURLToPath(import.meta.url);
  const list = () => JSON.parse(execFileSync(flyctl, ["machines", "list", "-a", APP, "--json"]).toString());
  const before = list();
  console.log(`bf-read (${m}): machines before: ${before.length} (${before.map((x) => `${x.id} ${x.state}`).join(", ")})`);
  const r0 = await ready();
  console.log(`bf-read (${m}): /ready from the Codespace before: ${JSON.stringify(r0)}`);
  if (before.length !== 1 || r0.status !== 200) {
    console.error("bf-read: expected ONE machine and /ready 200 before; STOP and report");
    process.exit(3);
  }
  console.log(`bf-read (${m}): throwaway console on ${APP} (shared-cpu-1x, 1024 MB) at ${new Date().toISOString()}`);
  const child = spawn(flyctl, ["console", "-a", APP, "--vm-size", "shared-cpu-1x", "--vm-memory", "1024", "--file-local", `/tmp/bf.mjs=${self}`, "-C", `node /tmp/bf.mjs --inside ${m}`], { stdio: ["ignore", "pipe", "pipe"] });
  let buf = "";
  child.stdout.on("data", (b) => {
    buf += b.toString();
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) process.stdout.write(mask(l) + "\n");
  });
  child.stderr.on("data", (b) => process.stderr.write(mask(b.toString())));
  const code = await new Promise((r) => child.on("close", r));
  if (buf) process.stdout.write(mask(buf) + "\n");
  console.log(`bf-read (${m}): console exit ${code}; /ready from the Codespace after: ${JSON.stringify(await ready())}`);
  const after = list();
  console.log(`machines after console: ${after.length} (${after.map((x) => `${x.id} ${x.state}`).join(", ")})`);
  if (after.length !== 1 || after[0].id !== before[0].id) {
    console.error("bf-read: expected exactly the same ONE machine after the console; STOP and report");
    process.exit(3);
  }
  if (code) process.exit(code);
}

// CTO ruling S240 option 2 (gate amendment): on record_entries and vault_payments ONLY, a Seq Scan of the statement's
// own table is admitted iff the plain-EXPLAIN plan's total cost <= SEQ_COST_BOUND (observed: 1, one page). Above the
// bound the gate halts again: the tripwire for the day those tables grow. external_permissions and external_payments
// are unchanged: a range scan on their *_feed index, no exceptions.
const SEQ_ADMITTED = new Set(["record_entries", "vault_payments"]);
const SEQ_COST_BOUND = 10;
const AMENDMENT = "Seq Scan admitted on record_entries + vault_payments only, cost-bounded <= 10, per CTO ruling S240 option 2.";

function gate(plan, table) {
  const bad = [];
  const nodes = [];
  let usesFeed = false;
  let seqAdmitted = false;
  const walk = (n) => {
    const desc = `${n["Node Type"]}${n.Strategy ? `(${n.Strategy})` : ""}${n["Relation Name"] ? ` on ${n["Relation Name"]}` : ""}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}`;
    nodes.push(desc);
    const t = n["Node Type"];
    if (["Index Scan", "Index Only Scan", "Bitmap Index Scan"].includes(t)) {
      if (n["Index Name"] === `${table}_feed`) usesFeed = true;
      else bad.push(desc);
    } else if (t === "Bitmap Heap Scan") {
      if (n["Relation Name"] !== table) bad.push(desc);
    } else if (t === "Seq Scan" && SEQ_ADMITTED.has(table) && n["Relation Name"] === table) {
      if (plan.Plan["Total Cost"] <= SEQ_COST_BOUND) seqAdmitted = true;
      else bad.push(`${desc} cost ${plan.Plan["Total Cost"]} > ${SEQ_COST_BOUND}`);
    } else if (!["Aggregate", "Sort", "Result", "Incremental Sort"].includes(t)) bad.push(desc);
    if (n["Relation Name"] && n["Relation Name"] !== table) bad.push(desc);
    if (n["Parent Relationship"] === "SubPlan" || n["Parent Relationship"] === "InitPlan") bad.push(`${desc} [${n["Parent Relationship"]}]`);
    for (const p of n.Plans ?? []) walk(p);
  };
  walk(plan.Plan);
  if (!usesFeed && !seqAdmitted) bad.push(`no scan using ${table}_feed`);
  return { nodes, bad, seqAdmitted, cost: plan.Plan["Total Cost"], rows: plan.Plan["Plan Rows"] };
}

async function inside(m) {
  const pnpm = "/app/node_modules/.pnpm";
  const pgDir = readdirSync(pnpm).find((d) => /^pg@\d/.test(d));
  if (!pgDir) throw new Error("pg not found under /app/node_modules/.pnpm");
  const { Client } = (await import(path.join(pnpm, pgDir, "node_modules/pg/lib/index.js"))).default;
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const q = async (sql) => (await c.query(sql)).rows;
  let exit = 0;
  try {
    await c.query("begin isolation level repeatable read read only");
    await c.query(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await c.query("set local max_parallel_workers_per_gather = 0");
    const setting = async (k) => (await q(`select current_setting('${k}') as v`))[0].v;
    console.log(`session: statement_timeout ${await setting("statement_timeout")}, max_parallel_workers_per_gather ${await setting("max_parallel_workers_per_gather")}, transaction_read_only ${await setting("transaction_read_only")}, server ${await setting("server_version")}`);

    const def = (await q(`select definition from pg_views where schemaname = 'reader' limit 1`))[0]?.definition ?? "";
    const schema = /FROM\s+"?([A-Za-z0-9_-]+)"?\./i.exec(def)?.[1];
    if (!schema) throw new Error("live schema not found in the reader views");
    const t = (x) => `"${schema}".${x}`;
    const [{ now }] = await q(`select extract(epoch from now())::bigint as now`);
    console.log(`at ${new Date(Number(now) * 1000).toISOString()} live schema ${schema} (snapshot: this transaction)`);
    console.log(`window ${day(START)} .. ${day(END - 1)} (${DAYS} UTC days) = [${START}, ${END})`);

    // Gate 1: ready + indexes (count.ts readySql).
    const [rr] = await q(`select (select (value->>'is_ready')::int from ${t("_ponder_meta")} where key = 'app') as r, (select count(*)::int from pg_indexes where schemaname = '${schema}' and indexname in (${FEED_TABLES.map((x) => `'${x}_feed'`).join(",")})) as ix`);
    console.log(`ponder is_ready ${rr.r}, *_feed indexes present ${rr.ix}/4`);
    // Gate 2: settled, five chains.
    const cps = await q(`select chain_id::bigint as chain_id, latest_checkpoint from ${t("_ponder_checkpoint")}`);
    const heads = cps.map((r) => ({ chain: Number(r.chain_id), ts: Number(String(r.latest_checkpoint).slice(0, 10)) })).sort((a, b) => a.chain - b.chain);
    console.log(`indexed heads: ${heads.map((h) => `${h.chain}@${new Date(h.ts * 1000).toISOString()}`).join(" ")}`);
    const chainsOk = heads.length === CHAINS.length && CHAINS.every((c) => heads.some((h) => h.chain === c));
    const settledOk = heads.every((h) => h.ts >= END + SETTLED_SECONDS);
    console.log(`five chains: ${chainsOk ? "yes" : "NO"}; every head >= window end + ${SETTLED_SECONDS} s: ${settledOk ? "yes" : "NO"}`);
    if (Number(rr.r) !== 1 || Number(rr.ix) !== 4 || !chainsOk || !settledOk) {
      console.log("READINESS/SETTLED GATE: HALT");
      exit = 6;
      return;
    }

    const countSql = (x, from, to) => {
      const range = `block_timestamp >= ${from}::numeric(78) and block_timestamp < ${to}::numeric(78)`;
      return x === "record_entries"
        ? `select chain_id, kind_name as k, count(*)::bigint as n from ${t(x)} where ${range} and kind_name in ('ACCOUNT_OPENED','GRANT_SET') group by chain_id, kind_name`
        : `select chain_id, count(*)::bigint as n from ${t(x)} where ${range} group by chain_id`;
    };
    const statements = [];
    for (const x of FEED_TABLES) for (let d = 0; d < DAYS; d++) statements.push({ table: x, from: START + d * 86400, to: START + (d + 1) * 86400, sql: countSql(x, START + d * 86400, START + (d + 1) * 86400) });

    console.log(`\n== plans (EXPLAIN, no ANALYZE), ${statements.length} statements`);
    let halt = false;
    const maxCost = {};
    for (const s of statements) {
      const [plan] = (await q(`explain (format json) ${s.sql}`))[0]["QUERY PLAN"];
      s.plan = gate(plan, s.table);
      if (s.plan.bad.length) {
        halt = true;
        console.log(`   HALT ${s.table} ${day(s.from)} cost ${s.plan.cost.toFixed(0)} ~rows ${s.plan.rows}: ${s.plan.nodes.join(" <- ")}  BAD: ${s.plan.bad.join("; ")}`);
      }
      const mc = maxCost[s.table];
      if (!mc || s.plan.cost > mc.cost) maxCost[s.table] = { cost: s.plan.cost, day: day(s.from), nodes: s.plan.nodes };
    }
    for (const x of FEED_TABLES) {
      const shapes = [...new Set(statements.filter((s) => s.table === x).map((s) => s.plan.nodes.join(" <- ")))];
      console.log(`   ${x.padEnd(22)} max cost ${maxCost[x].cost.toFixed(0).padStart(8)} (${maxCost[x].day})  plan shapes: ${shapes.join(" | ")}`);
    }
    console.log(`   SQL shape (one day): ${statements.find((s) => s.table === "external_payments").sql}`);
    if (halt) {
      console.log("\nPLAN GATE: HALT");
      exit = 4;
      return;
    }
    const admitted = statements.filter((s) => s.plan.seqAdmitted);
    console.log(`\nPLAN GATE (amended): pass. external_permissions + external_payments: ${statements.filter((s) => !SEQ_ADMITTED.has(s.table)).length} statements, every one a range scan on its *_feed index. ${AMENDMENT} Seq Scans admitted: ${admitted.length} (max cost ${Math.max(0, ...admitted.map((s) => s.plan.cost))}).`);
    if (m === "plan") return;

    // ── The run ──
    const rd = (x) => `${x.at.slice(11, 19)}Z ${x.status}/${x.ms}ms`;
    const tally = {}; // day -> chain -> {grant, payment, account}
    const wall = {};
    const byTable = {}; // table (record_entries split by kind_name) -> day -> chain -> n
    for (const x of FEED_TABLES) {
      const b = await ready();
      console.log(`   /ready before ${x}: ${rd(b)}`);
      if (b.status !== 200) {
        console.log("   STOP: /ready non-200");
        exit = 5;
        return;
      }
      const t0 = Date.now();
      let slowest = 0;
      for (const s of statements.filter((s) => s.table === x)) {
        const s0 = Date.now();
        let rows;
        try {
          rows = (await c.query(s.sql)).rows;
        } catch (e) {
          console.log(`   STOP: statement error ${x} ${day(s.from)}: ${String(e?.message ?? e).split("\n")[0]}`);
          exit = 5;
          return;
        }
        slowest = Math.max(slowest, Date.now() - s0);
        for (const r of rows) {
          const kind = x === "record_entries" ? RECORD_KIND[r.k] : TABLE_KIND[x];
          const d = day(s.from);
          tally[d] ??= {};
          tally[d][r.chain_id] ??= { grant: 0, payment: 0, account: 0 };
          tally[d][r.chain_id][kind] += Number(r.n);
          const tk = x === "record_entries" ? `record_entries:${r.k}` : x;
          byTable[tk] ??= {};
          byTable[tk][d] ??= {};
          byTable[tk][d][r.chain_id] = (byTable[tk][d][r.chain_id] ?? 0) + Number(r.n);
        }
      }
      wall[x] = { ms: Date.now() - t0, slowest };
      console.log(`   ${x.padEnd(22)} ${DAYS} days in ${(wall[x].ms / 1000).toFixed(2)} s (slowest day ${(slowest / 1000).toFixed(2)} s)`);
    }
    const a = await ready();
    console.log(`   /ready after the run: ${rd(a)}`);
    if (a.status !== 200) exit = 5;
    await c.query("rollback");

    console.log(`\n== DATA (feed items per UTC day; JSON, day -> chain -> kind)`);
    const out = {};
    for (let d = 0; d < DAYS; d++) {
      const k = day(START + d * 86400);
      out[k] = {};
      for (const ch of CHAINS) out[k][ch] = tally[k]?.[ch] ?? { grant: 0, payment: 0, account: 0 };
    }
    console.log(`JSON ${JSON.stringify(out)}`);
    console.log(`BYTABLE ${JSON.stringify(byTable)}`);
    console.log(`gate: ${AMENDMENT}`);
    console.log(`\n== table (grant/payment per chain)`);
    console.log(`   day         ${CHAINS.map((c) => String(c).padStart(17)).join("")}            total`);
    for (const [k, v] of Object.entries(out)) {
      const tot = CHAINS.reduce((s, ch) => s + v[ch].grant + v[ch].payment + v[ch].account, 0);
      console.log(`   ${k}  ${CHAINS.map((ch) => `${v[ch].grant}/${v[ch].payment}`.padStart(17)).join("")}  ${String(tot).padStart(15)}`);
    }
    console.log(`\nrun ended ${new Date().toISOString()}`);
  } finally {
    try {
      await c.query("rollback");
    } catch {}
    await c.end();
    process.exitCode = exit;
  }
}

const mode = process.argv[2] === "--inside" ? null : process.argv.includes("--plan") ? "plan" : "run";
if (mode) await outside(mode);
else await inside(process.argv[3] === "run" ? "run" : "plan");
