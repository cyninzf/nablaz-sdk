#!/usr/bin/env node
// S237: the timed FULL count. GET /count (S236, packages/reader/src/api/count.ts) counts feed items in one-day chunks
// through a settled cutoff; this measures what the same populations cost counted WHOLE, in one statement per table,
// at today's scale. Re-runnable; the committed figures are in s237-timed-full-count.md beside it.
//
//   node docs/measurements/s237-timed-full-count.mjs --plan   settings + plain EXPLAIN (never ANALYZE) of every
//                                                             statement, and the plan gate. Nothing is counted.
//   node docs/measurements/s237-timed-full-count.mjs          the timed run (plan gate first, in the same session).
//   ... --inside <plan|run>                                   inside the console (the app's DATABASE_URL).
//
// Access: a throwaway Fly console with the app's DATABASE_URL (runbook docs/runbooks/hosted-read.md, "Ephemeral
// console with the app's DATABASE_URL", R-S194-7; the s233-record-size.mjs form). Afterwards it lists machines and
// fails unless exactly ONE remains. Output is URL-masked and Fly 6PN (fdaa:) addresses are redacted line by line.
//
// Populations, each pulled separately, one statement per table, no joins, no CTEs, no DISTINCT, no function on an
// indexed column (the S234 no-join law):
//   facts       count(*) on each of the 18 onchain tables of packages/reader/ponder.schema.ts (the S233 population).
//   feed items  GET /count's shapes (countSql) WITHOUT the settled-cutoff range: per chain on external_permissions,
//               vault_payments and external_payments; per chain and kind_name on record_entries (ACCOUNT_OPENED,
//               GRANT_SET). Kinds as src/api/feed.ts: account, grant (GRANT_SET + external_permissions), payment.
//   unsettled   the same feed shapes, range block_timestamp >= the S236 settled cutoff (earliest chain checkpoint −
//               3600 s): how much of the full count sits in the moving now-edge /count does not yet include.
// Session (run): ONE transaction, READ ONLY, REPEATABLE READ (every figure from one snapshot, nothing written), with
// SET LOCAL statement_timeout = STATEMENT_TIMEOUT and max_parallel_workers_per_gather = 0 (R-S204-2: the report sets
// its own session; Fly MPG's /dev/shm rejects parallel workers). The cluster's configuration is never changed.
// Plan gate (both modes, before any count): every node of every plan must be a scan of THAT statement's table (Seq,
// Index, Index Only, Bitmap) or an aggregate/sort/result over it; anything else (a join, a subplan, a CTE, a scan of
// another relation) stops the run with exit 4.
// Health bracket (run): GET https://read.nablaz.io/ready with x-nablaz-caller: se before each statement, once mid-run
// (READY_MID_MS after it starts, then every READY_EVERY_MS while it runs; the wait is cut short when the statement
// ends), and after. On any non-200: cancel the running statement at once, probe /ready and /live every second for up
// to 20 s; a recovery with /live 200 throughout is the head-gate flap class and the run resumes (a cancelled
// statement re-runs once from scratch); anything else, or a second event, stops the run with exit 5 (the timed-run
// comment below has the rule).

import { execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = "nablaz-reader";
const READY_URL = "https://read.nablaz.io/ready";
const STATEMENT_TIMEOUT = "300s"; // per statement; S233's slowest grouped scan was 139.3 s (external_payments)
const READY_MID_MS = 5_000;
const READY_EVERY_MS = 20_000;
const PROBE_EVERY_MS = 1_000; // after a /ready non-200: probe cadence
const PROBE_MS = 20_000; // ...and window: past the head gate's 15 s tolerance (runbook B1, R-S232-2)
const LIVE_URL = "https://read.nablaz.io/live";
const SETTLED_SECONDS = 3600; // HISTORY_SETTLED_SECONDS, src/api/feed.ts

const FACT_TABLES = [
  "record_entries", "obligation_pairs", "consent_events", "accounts", "grants", "vaults", "vault_fundings",
  "vault_payments", "implementation_history", "counterparties", "factory_accounts", "external_permissions",
  "external_payments", "external_redemptions", "credit_line_events", "feedbacks", "agent_wallets", "agent_owners",
];
const FEED_TABLES = ["record_entries", "external_permissions", "vault_payments", "external_payments"];
const RECORD_KIND = { ACCOUNT_OPENED: "account", GRANT_SET: "grant" };
const TABLE_KIND = { external_permissions: "grant", vault_payments: "payment", external_payments: "payment" };

const mask = (s) => s.replace(/(postgres(ql)?|https?|wss?):\/\/[^"\s]+/g, (u) => (u.startsWith(READY_URL) ? u : "[url]")).replace(/fdaa:[0-9a-f:]+/gi, "[6pn]");


async function ready(url = READY_URL) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: { "x-nablaz-caller": "se" }, signal: AbortSignal.timeout(10_000) });
    await r.text();
    return { at: new Date().toISOString(), status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { at: new Date().toISOString(), status: `fail:${e?.name}`, ms: Date.now() - t0 };
  }
}

async function outside(m) {
  const flyctl = path.join(homedir(), ".fly/bin/flyctl");
  const self = fileURLToPath(import.meta.url);
  console.log(`full-count (${m}): /ready from the Codespace before: ${JSON.stringify(await ready())}`);
  console.log(`full-count (${m}): throwaway console on ${APP} (shared-cpu-1x, 1024 MB) at ${new Date().toISOString()}`);
  // No client-side timeout: cutting the session leaves the console machine running (S233), so let it finish.
  const child = spawn(flyctl, ["console", "-a", APP, "--vm-size", "shared-cpu-1x", "--vm-memory", "1024", "--file-local", `/tmp/fc.mjs=${self}`, "-C", `node /tmp/fc.mjs --inside ${m}`], { stdio: ["ignore", "pipe", "pipe"] });
  let buf = "";
  const flush = (b, w) => {
    buf += b.toString();
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) w.write(mask(l) + "\n");
  };
  child.stdout.on("data", (b) => flush(b, process.stdout));
  child.stderr.on("data", (b) => process.stderr.write(mask(b.toString())));
  const code = await new Promise((r) => child.on("close", r));
  if (buf) process.stdout.write(mask(buf) + "\n");
  console.log(`full-count (${m}): console exit ${code}; /ready from the Codespace after: ${JSON.stringify(await ready())}`);
  const machines = JSON.parse(execFileSync(flyctl, ["machines", "list", "-a", APP, "--json"]).toString());
  console.log(`machines after console: ${machines.length} (${machines.map((x) => `${x.id} ${x.state}`).join(", ")})`);
  if (machines.length !== 1) {
    console.error("full-count: expected exactly ONE machine after the console; STOP and report");
    process.exit(3);
  }
  if (code) process.exit(code);
}

// Every node of a JSON plan: allowed when it is a scan of `table` or a non-relation node of the allowed kinds.
const ALLOWED = new Set(["Seq Scan", "Index Scan", "Index Only Scan", "Bitmap Heap Scan", "Bitmap Index Scan", "Aggregate", "Sort", "Result", "Incremental Sort"]);
function gate(plan, table) {
  const bad = [];
  const nodes = [];
  const walk = (n) => {
    const desc = `${n["Node Type"]}${n.Strategy ? `(${n.Strategy})` : ""}${n["Relation Name"] ? ` on ${n["Relation Name"]}` : ""}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}`;
    nodes.push(desc);
    if (!ALLOWED.has(n["Node Type"])) bad.push(desc);
    else if (n["Relation Name"] && n["Relation Name"] !== table) bad.push(desc);
    if (n["Subplan Name"] || n["Parent Relationship"] === "SubPlan" || n["Parent Relationship"] === "InitPlan") bad.push(`${desc} [${n["Parent Relationship"]}]`);
    for (const p of n.Plans ?? []) walk(p);
  };
  walk(plan.Plan);
  return { nodes, bad, cost: plan.Plan["Total Cost"], rows: plan.Plan["Plan Rows"] };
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
    const setting = async (k) => (await q(`select current_setting('${k}') as v`))[0].v;
    const keys = ["statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout", "max_parallel_workers_per_gather", "work_mem", "default_transaction_read_only", "server_version"];
    const before = {};
    for (const k of keys) before[k] = await setting(k);
    console.log(`session settings as connected (no override yet): ${JSON.stringify(before)}`);

    await c.query(m === "run" ? "begin isolation level repeatable read read only" : "begin read only");
    await c.query(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await c.query("set local max_parallel_workers_per_gather = 0");
    console.log(`override (SET LOCAL, this transaction only): statement_timeout ${await setting("statement_timeout")}, max_parallel_workers_per_gather ${await setting("max_parallel_workers_per_gather")}, transaction_read_only ${await setting("transaction_read_only")}`);

    const def = (await q(`select definition from pg_views where schemaname = 'reader' limit 1`))[0]?.definition ?? "";
    const schema = /FROM\s+"?([A-Za-z0-9_-]+)"?\./i.exec(def)?.[1];
    if (!schema) throw new Error("live schema not found in the reader views");
    const t = (x) => `"${schema}".${x}`;
    const [{ now }] = await q(`select extract(epoch from now())::bigint as now`);
    console.log(`at ${new Date(Number(now) * 1000).toISOString()} live schema ${schema}${m === "run" ? " (snapshot: this transaction)" : ""}`);

    // The now-edge: each chain's indexed block timestamp (checkpoint's first 10 digits, as count.ts) and the S236 cutoff.
    const cps = await q(`select chain_id::bigint as chain_id, latest_checkpoint from ${t("_ponder_checkpoint")}`);
    const heads = cps.map((r) => ({ chain: Number(r.chain_id), ts: Number(String(r.latest_checkpoint).slice(0, 10)) })).sort((a, b) => a.chain - b.chain);
    const cutoff = Math.min(...heads.map((h) => h.ts)) - SETTLED_SECONDS;
    console.log(`indexed heads: ${heads.map((h) => `${h.chain}@${new Date(h.ts * 1000).toISOString()}`).join(" ")}`);
    console.log(`settled cutoff (S236 rule, earliest head − ${SETTLED_SECONDS} s): ${cutoff} = ${new Date(cutoff * 1000).toISOString()}`);

    const est = {};
    for (const x of FACT_TABLES) est[x] = Number((await q(`select reltuples::bigint as n from pg_class where oid = '${t(x)}'::regclass`))[0].n);

    const feedSql = (x, where) =>
      x === "record_entries"
        ? `select chain_id, kind_name as k, count(*)::bigint as n from ${t(x)} where kind_name in ('ACCOUNT_OPENED','GRANT_SET')${where ? ` and ${where}` : ""} group by chain_id, kind_name`
        : `select chain_id, count(*)::bigint as n from ${t(x)}${where ? ` where ${where}` : ""} group by chain_id`;
    const statements = [
      ...FACT_TABLES.map((x) => ({ pop: "facts", table: x, sql: `select count(*)::bigint as n from ${t(x)}` })),
      ...FEED_TABLES.map((x) => ({ pop: "feed", table: x, sql: feedSql(x) })),
      ...FEED_TABLES.map((x) => ({ pop: "unsettled", table: x, sql: feedSql(x, `block_timestamp >= ${cutoff}::numeric(78)`) })),
    ];

    console.log(`\n== plans (EXPLAIN, no ANALYZE; ~rows = pg_class.reltuples)`);
    let halt = false;
    for (const s of statements) {
      const [plan] = (await q(`explain (format json) ${s.sql}`))[0]["QUERY PLAN"];
      s.plan = gate(plan, s.table);
      if (s.plan.bad.length) halt = true;
      console.log(`   ${s.pop.padEnd(9)} ${s.table.padEnd(22)} ~${String(est[s.table]).padStart(8)}  cost ${s.plan.cost.toFixed(0).padStart(9)}  ${s.plan.bad.length ? "HALT" : "ok  "}  ${s.plan.nodes.join(" <- ")}`);
    }
    console.log(`\n   SQL shapes (schema-qualified): ${statements.filter((s) => ["external_payments", "record_entries"].includes(s.table)).map((s) => `\n     [${s.pop}] ${s.sql}`).join("")}`);
    if (halt) {
      console.log("\nPLAN GATE: HALT (a node other than a scan of the statement's own table, or an aggregate over it)");
      exit = 4;
      return;
    }
    console.log("\nPLAN GATE: pass (every node a scan of its own table, an aggregate or a sort)");
    if (m === "plan") return;

    // ── The timed run ──
    // Gate (S237 second word): on ANY /ready non-200 a running statement is cancelled at once (pg_cancel_backend from a
    // second connection opened up front). Then /ready and /live are probed every PROBE_EVERY_MS for up to PROBE_MS.
    // Recovered within PROBE_MS with /live 200 throughout: the event is classified as the head-gate flap class
    // (runbook B1, R-S232-2/-6), logged, and the run resumes from the next statement; a cancelled statement re-runs
    // from scratch, once at most. Not recovered, /live non-200, or a SECOND event: stop for good (exit 5). Each
    // statement runs under a SAVEPOINT, so a cancel rolls back to it and the transaction keeps its one snapshot.
    const [{ pid }] = await q("select pg_backend_pid() as pid");
    const killer = new Client({ connectionString: process.env.DATABASE_URL });
    await killer.connect();
    const rd = (x) => `${x.at.slice(11, 19)}Z ${x.status}/${x.ms}ms`;
    const events = [];
    let reruns = 0;
    let rerunOf = null; // the statement re-run after a cancel
    // One /ready event: probe, classify, decide. Returns true to resume, false to stop.
    const event = async (where, trigger, cancelled) => {
      const ev = { n: events.length + 1, where, trigger: rd(trigger), cancelled, probes: [], recovered: null, liveOk: true };
      events.push(ev);
      const t0 = Date.now();
      while (Date.now() - t0 < PROBE_MS) {
        await new Promise((r) => setTimeout(r, PROBE_EVERY_MS));
        const [r, l] = await Promise.all([ready(), ready(LIVE_URL)]);
        ev.probes.push(`${rd(r)} live ${l.status}`);
        if (l.status !== 200) ev.liveOk = false;
        if (r.status === 200) {
          ev.recovered = r.at;
          break;
        }
      }
      const flap = ev.recovered && ev.liveOk;
      ev.verdict = !flap ? "STOP (not recovered in time, or /live non-200)" : ev.n >= 2 ? "STOP (second event of the run)" : "flap class: resume";
      console.log(`   EVENT ${ev.n} at ${where}: trigger ${ev.trigger}${cancelled ? ", statement CANCELLED" : ""}; probes [${ev.probes.join(", ")}]; recovered ${ev.recovered ?? "no"}; live ${ev.liveOk ? "200 throughout" : "NON-200"} -> ${ev.verdict}`);
      return flap && ev.n < 2;
    };

    const r0 = await ready();
    console.log(`\n== timed run (one statement at a time; /ready bracket)\n   /ready before the run: ${rd(r0)}`);
    if (r0.status !== 200 && !(await event("before the run", r0, false))) {
      exit = 5;
      return;
    }
    const results = [];
    for (let i = 0; i < statements.length; i++) {
      const s = statements[i];
      const before = await ready();
      if (before.status !== 200 && !(await event(`before ${s.pop} ${s.table}`, before, false))) {
        exit = 5;
        return;
      }
      const during = [];
      let running = true;
      let wake = () => {};
      let trigger = null;
      const nap = (ms) => new Promise((r) => { const h = setTimeout(r, ms); wake = () => { clearTimeout(h); r(); }; });
      const watch = (async () => {
        let wait = READY_MID_MS;
        while (running) {
          await nap(wait);
          wait = READY_EVERY_MS;
          if (!running) break;
          const x = await ready();
          during.push(x);
          if (x.status !== 200 && running) {
            trigger = x;
            await killer.query(`select pg_cancel_backend(${Number(pid)})`);
            break;
          }
        }
      })();
      await c.query("savepoint s");
      const t0 = Date.now();
      let rows = null;
      let err = null;
      try {
        rows = (await c.query(s.sql)).rows;
      } catch (e) {
        err = String(e?.message ?? e).split("\n")[0];
      }
      const ms = Date.now() - t0;
      running = false;
      wake();
      await watch;
      await c.query(err ? "rollback to savepoint s" : "release savepoint s");
      const n = rows ? rows.reduce((a, r) => a + Number(r.n), 0) : null;
      const line = `   ${s.pop.padEnd(9)} ${s.table.padEnd(22)} ${n === null ? "-" : String(n).padStart(9)}  ${(ms / 1000).toFixed(2).padStart(7)} s  start ${new Date(t0).toISOString().slice(11, 19)}Z  ready before ${rd(before)} during [${during.map(rd).join(" ")}]`;
      if (trigger && err) {
        console.log(`${line}  CANCELLED (${err})`);
        if (!(await event(`during ${s.pop} ${s.table}`, trigger, true)) || ++reruns > 1) {
          if (reruns > 1) console.log("   STOP: re-run budget (1) spent");
          exit = 5;
          return;
        }
        console.log(`   re-running ${s.pop} ${s.table} from scratch (re-run ${reruns} of 1)`);
        rerunOf = `${s.pop} ${s.table}`;
        i--;
        continue;
      }
      // A trigger with no error: the statement finished before the cancel landed (an idle backend ignores it).
      const after = trigger ?? (await ready());
      console.log(`${line} after ${rd(after)}${err ? `  ERROR ${err}` : ""}`);
      if (err) {
        console.log(`   STOP: statement error at ${s.pop} ${s.table} (the bound is a gate; no retry)`);
        exit = 5;
        return;
      }
      results.push({ ...s, rows, n, ms, rerun: rerunOf === `${s.pop} ${s.table}` });
      if (after.status !== 200 && !(await event(`after ${s.pop} ${s.table}`, after, false))) {
        exit = 5;
        return;
      }
    }
    await c.query("rollback");
    await killer.end();
    console.log(`\n/ready events in this run: ${events.length}${events.length ? "" : " (all readings 200)"}; cancelled-statement re-runs: ${reruns}`);

    // ── Figures ──
    const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
    const facts = results.filter((r) => r.pop === "facts");
    console.log(`\n== facts (count(*) per table, all chains)`);
    for (const r of facts) console.log(`   ${r.table.padEnd(23)} ${String(r.n).padStart(10)}  ${(r.ms / 1000).toFixed(2)} s`);
    console.log(`   TOTAL facts ${sum(facts, (r) => r.n)}  wall ${(sum(facts, (r) => r.ms) / 1000).toFixed(1)} s`);
    for (const pop of ["feed", "unsettled"]) {
      const rs = results.filter((r) => r.pop === pop);
      const by = {};
      const kinds = { account: 0, grant: 0, payment: 0 };
      for (const r of rs)
        for (const row of r.rows) {
          const kind = r.table === "record_entries" ? RECORD_KIND[row.k] : TABLE_KIND[r.table];
          const ch = String(row.chain_id);
          by[ch] ??= { total: 0, account: 0, grant: 0, payment: 0 };
          by[ch].total += Number(row.n);
          by[ch][kind] += Number(row.n);
          kinds[kind] += Number(row.n);
        }
      console.log(`\n== ${pop === "feed" ? "feed items, full history (no cutoff)" : `unsettled feed items (block_timestamp >= cutoff ${new Date(cutoff * 1000).toISOString()})`}`);
      for (const r of rs) console.log(`   ${r.table.padEnd(23)} ${String(r.n).padStart(10)}  ${(r.ms / 1000).toFixed(2)} s`);
      console.log(`   TOTAL ${sum(rs, (r) => r.n)}  byKind ${JSON.stringify(kinds)}  wall ${(sum(rs, (r) => r.ms) / 1000).toFixed(1)} s`);
      console.log(`   byChain ${JSON.stringify(Object.fromEntries(Object.entries(by).sort((a, b) => Number(a[0]) - Number(b[0]))))}`);
    }
    console.log(`\nrun ended ${new Date().toISOString()}; total statement wall ${(sum(results, (r) => r.ms) / 1000).toFixed(1)} s`);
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
