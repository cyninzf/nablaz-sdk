#!/usr/bin/env node
// S240 follow-up to s240-black-friday-read.mjs: WHO sent the Polygon (137) payment surge of Wed 11-25 .. Fri 11-27?
// external_payments on chain 137, per UTC day, grouped by (payer, payee, source, token): rows and summed amount.
// Mon 11-24 is read as a reference baseline day (the last day of the S240 baseline), the same shape.
// Read-only; re-runnable.
//
//   node docs/measurements/s240-polygon-by-payer.mjs --plan   settled check, plain EXPLAIN (never ANALYZE), plan gate.
//   node docs/measurements/s240-polygon-by-payer.mjs          the run (same gates first, same session).
//   ... [--set surge|baseline]                                 which days (default surge; see DAYS).
//
// Access: throwaway Fly console with the app's DATABASE_URL (the s233/s237/s240 form). Machines before must be ONE
// and the same ONE after; /ready 200 before (Codespace), before each statement and after the run (inside), after
// (Codespace). Any non-200 stops (exit 5). Output URL-masked, 6PN redacted.
//
// Statement (one per UTC day, 4 in all): a RANGE on block_timestamp (leading column of external_payments_feed) and
// chain_id = 137, grouped by payer, payee, source, token. The *_feed index does not carry payer, so the scan fetches
// the heap rows in the range (an Index Scan, not Index Only): its cost follows the day's rows on ALL chains in that
// range, not the table's size.
// Plan gate (the S240 gate, UNAMENDED for external tables): the only relation scan admitted is an Index / Index Only /
// Bitmap scan USING external_payments_feed. A scan on any other index (e.g. the (chain_id, payer) index, which would
// walk all of Polygon's payments), a Seq Scan, a join or a subplan halts with exit 4.
// Session: ONE transaction, READ ONLY, REPEATABLE READ, SET LOCAL statement_timeout 30s, parallel workers 0.

import { execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = "nablaz-reader";
const READY_URL = "https://read.nablaz.io/ready";
const STATEMENT_TIMEOUT = "30s";
const SETTLED_SECONDS = 3600;
const CHAIN = 137;
const TABLE = "external_payments";
// Day sets: --set surge (default: reference Mon 11-24 + surge Wed 11-25 .. Fri 11-27) or --set baseline (the whole
// S240 baseline, Mon 11-16 .. Tue 11-24, 9 days).
const SET = process.argv.includes("--set") ? process.argv[process.argv.indexOf("--set") + 1] : "surge";
if (!["surge", "baseline"].includes(SET)) throw new Error(`unknown --set ${SET}`);
const DAYS = (SET === "baseline"
  ? Array.from({ length: 9 }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 16 + i)).toISOString().slice(0, 10), role: "baseline" }))
  : [
      { day: "2026-11-24", role: "reference (baseline)" },
      { day: "2026-11-25", role: "surge" },
      { day: "2026-11-26", role: "surge" },
      { day: "2026-11-27", role: "surge" },
    ]
).map((d) => ({ ...d, from: Date.parse(`${d.day}T00:00:00Z`) / 1000, to: Date.parse(`${d.day}T00:00:00Z`) / 1000 + 86400 }));
const TOP = 15;

const mask = (s) => s.replace(/(postgres(ql)?|https?|wss?):\/\/[^"\s]+/g, (u) => (u.startsWith(READY_URL) ? u : "[url]")).replace(/fdaa:[0-9a-f:]+/gi, "[6pn]");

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
  console.log(`by-payer (${m}, set ${SET}: ${DAYS[0].day} .. ${DAYS[DAYS.length - 1].day}): machines before: ${before.length} (${before.map((x) => `${x.id} ${x.state}`).join(", ")})`);
  const r0 = await ready();
  console.log(`by-payer (${m}): /ready from the Codespace before: ${JSON.stringify(r0)}`);
  if (before.length !== 1 || r0.status !== 200) {
    console.error("by-payer: expected ONE machine and /ready 200 before; STOP and report");
    process.exit(3);
  }
  const child = spawn(flyctl, ["console", "-a", APP, "--vm-size", "shared-cpu-1x", "--vm-memory", "1024", "--file-local", `/tmp/bp.mjs=${self}`, "-C", `node /tmp/bp.mjs --inside ${m} --set ${SET}`], { stdio: ["ignore", "pipe", "pipe"] });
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
  console.log(`by-payer (${m}): console exit ${code}; /ready from the Codespace after: ${JSON.stringify(await ready())}`);
  const after = list();
  console.log(`machines after console: ${after.length} (${after.map((x) => `${x.id} ${x.state}`).join(", ")})`);
  if (after.length !== 1 || after[0].id !== before[0].id) {
    console.error("by-payer: expected exactly the same ONE machine after the console; STOP and report");
    process.exit(3);
  }
  if (code) process.exit(code);
}

function gate(plan) {
  const bad = [];
  const nodes = [];
  let usesFeed = false;
  const walk = (n) => {
    const desc = `${n["Node Type"]}${n.Strategy ? `(${n.Strategy})` : ""}${n["Relation Name"] ? ` on ${n["Relation Name"]}` : ""}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}`;
    nodes.push(desc);
    const t = n["Node Type"];
    if (["Index Scan", "Index Only Scan", "Bitmap Index Scan"].includes(t)) {
      if (n["Index Name"] === `${TABLE}_feed`) usesFeed = true;
      else bad.push(desc);
    } else if (t === "Bitmap Heap Scan") {
      if (n["Relation Name"] !== TABLE) bad.push(desc);
    } else if (!["Aggregate", "Sort", "Result", "Incremental Sort"].includes(t)) bad.push(desc);
    if (n["Relation Name"] && n["Relation Name"] !== TABLE) bad.push(desc);
    if (n["Parent Relationship"] === "SubPlan" || n["Parent Relationship"] === "InitPlan") bad.push(`${desc} [${n["Parent Relationship"]}]`);
    for (const p of n.Plans ?? []) walk(p);
  };
  walk(plan.Plan);
  if (!usesFeed) bad.push(`no scan using ${TABLE}_feed`);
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
    await c.query("begin isolation level repeatable read read only");
    await c.query(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await c.query("set local max_parallel_workers_per_gather = 0");
    const setting = async (k) => (await q(`select current_setting('${k}') as v`))[0].v;
    console.log(`session: statement_timeout ${await setting("statement_timeout")}, max_parallel_workers_per_gather ${await setting("max_parallel_workers_per_gather")}, transaction_read_only ${await setting("transaction_read_only")}`);
    const def = (await q(`select definition from pg_views where schemaname = 'reader' limit 1`))[0]?.definition ?? "";
    const schema = /FROM\s+"?([A-Za-z0-9_-]+)"?\./i.exec(def)?.[1];
    if (!schema) throw new Error("live schema not found in the reader views");
    const t = (x) => `"${schema}".${x}`;
    const [{ now }] = await q(`select extract(epoch from now())::bigint as now`);
    console.log(`at ${new Date(Number(now) * 1000).toISOString()} live schema ${schema} (snapshot: this transaction)`);

    const [rr] = await q(`select (select (value->>'is_ready')::int from ${t("_ponder_meta")} where key = 'app') as r, (select count(*)::int from pg_indexes where schemaname = '${schema}' and indexname = '${TABLE}_feed') as ix`);
    const cps = await q(`select chain_id::bigint as chain_id, latest_checkpoint from ${t("_ponder_checkpoint")}`);
    const head = cps.map((r) => ({ chain: Number(r.chain_id), ts: Number(String(r.latest_checkpoint).slice(0, 10)) })).find((h) => h.chain === CHAIN);
    const end = Math.max(...DAYS.map((d) => d.to));
    const settled = head && head.ts >= end + SETTLED_SECONDS;
    console.log(`ponder is_ready ${rr.r}, ${TABLE}_feed present ${rr.ix}/1, ${CHAIN} head ${head ? new Date(head.ts * 1000).toISOString() : "none"}, settled past ${new Date(end * 1000).toISOString()} + ${SETTLED_SECONDS} s: ${settled ? "yes" : "NO"}`);
    if (Number(rr.r) !== 1 || Number(rr.ix) !== 1 || !settled) {
      console.log("READINESS/SETTLED GATE: HALT");
      exit = 6;
      return;
    }

    const sqlOf = (d) =>
      `select payer, payee, source, token, count(*)::bigint as n, sum(amount)::text as amount from ${t(TABLE)} ` +
      `where block_timestamp >= ${d.from}::numeric(78) and block_timestamp < ${d.to}::numeric(78) and chain_id = ${CHAIN} ` +
      `group by payer, payee, source, token`;
    console.log(`\n== plans (EXPLAIN, no ANALYZE)`);
    let halt = false;
    for (const d of DAYS) {
      d.sql = sqlOf(d);
      const [plan] = (await q(`explain (format json) ${d.sql}`))[0]["QUERY PLAN"];
      d.plan = gate(plan);
      if (d.plan.bad.length) halt = true;
      console.log(`   ${d.day} ${d.role.padEnd(20)} cost ${d.plan.cost.toFixed(0).padStart(8)} ~groups ${String(d.plan.rows).padStart(6)}  ${d.plan.bad.length ? "HALT" : "ok  "}  ${d.plan.nodes.join(" <- ")}${d.plan.bad.length ? `  BAD: ${d.plan.bad.join("; ")}` : ""}`);
    }
    console.log(`   SQL shape: ${DAYS[1].sql}`);
    if (halt) {
      console.log("\nPLAN GATE: HALT");
      exit = 4;
      return;
    }
    console.log(`\nPLAN GATE: pass (every statement a range scan on ${TABLE}_feed; no other index, no Seq Scan, no join)`);
    if (m === "plan") return;

    const rd = (x) => `${x.at.slice(11, 19)}Z ${x.status}/${x.ms}ms`;
    const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : String(a));
    const out = {};
    for (const d of DAYS) {
      const b = await ready();
      if (b.status !== 200) {
        console.log(`   STOP: /ready ${rd(b)} before ${d.day}`);
        exit = 5;
        return;
      }
      const s0 = Date.now();
      let rows;
      try {
        rows = (await c.query(d.sql)).rows;
      } catch (e) {
        console.log(`   STOP: statement error ${d.day}: ${String(e?.message ?? e).split("\n")[0]}`);
        exit = 5;
        return;
      }
      console.log(`   ${d.day} ${rows.length} groups in ${((Date.now() - s0) / 1000).toFixed(2)} s; /ready before ${rd(b)}`);
      out[d.day] = rows.map((r) => ({ payer: r.payer, payee: r.payee, source: r.source, token: r.token, n: Number(r.n), amount: r.amount }));
    }
    const a = await ready();
    console.log(`   /ready after the run: ${rd(a)}`);
    if (a.status !== 200) exit = 5;
    await c.query("rollback");

    console.log(`\n== DATA`);
    console.log(`JSON ${JSON.stringify(out)}`);
    for (const d of DAYS) {
      const rows = out[d.day];
      const total = rows.reduce((s, r) => s + r.n, 0);
      const agg = (key) => {
        const m = new Map();
        for (const r of rows) m.set(r[key], (m.get(r[key]) ?? 0) + r.n);
        return [...m.entries()].sort((x, y) => y[1] - x[1]);
      };
      const payers = agg("payer");
      const payees = agg("payee");
      const sources = agg("source");
      const top = (xs) => xs.slice(0, TOP).map(([k, n]) => `${short(k)} ${n} (${((n / total) * 100).toFixed(1)}%)`).join(", ");
      console.log(`\n-- ${d.day} ${d.role}: ${total} payments; ${payers.length} distinct payers, ${payees.length} distinct payees`);
      console.log(`   sources: ${sources.map(([k, n]) => `${k} ${n}`).join(", ")}`);
      console.log(`   top payers: ${top(payers)}`);
      console.log(`   top-1 / top-10 payer share: ${((payers[0]?.[1] ?? 0) / total * 100).toFixed(1)}% / ${(payers.slice(0, 10).reduce((s, x) => s + x[1], 0) / total * 100).toFixed(1)}%`);
      console.log(`   top payees: ${top(payees)}`);
      const pairs = [...rows].sort((x, y) => y.n - x.n).slice(0, TOP);
      console.log(`   top (payer -> payee, source, token): ${pairs.map((r) => `${short(r.payer)}->${short(r.payee)} ${r.source} ${short(r.token)} n=${r.n} sum=${r.amount}`).join(" | ")}`);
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
