#!/usr/bin/env node
// S244 per-block window: the method of record for the live indexer's realtime per-block cost (S244 incident,
// docs/measurements/s244-incident.md) and the per-block member of the cutover gate (hosted-read.md, "Cutover tail").
// Read-only: one `flyctl ssh console` exec on the app's running machine that reads Ponder's loopback /status and
// /metrics twice, 120 s apart, inside the machine (no local sleep, no ephemeral console, nothing written).
//
//   node docs/measurements/s244-per-block-window.mjs <app> [<log.txt>]
//
// <app>      nablaz-reader, nablaz-reader-next or nablaz-reader-v3. Each app's token is read by its own name:
//            FLY_API_TOKEN for nablaz-reader, FLY_API_TOKEN_NEXT for -next, FLY_API_TOKEN_V3 for -v3 (S257). It is
//            checked by name only, never printed, and the run is refused when it is unset: an app's measurement never
//            falls back to another app's token. Any other app name is refused.
//   node docs/measurements/s244-per-block-window.mjs --token-name <app>   prints the variable's NAME only (tests).
// <log.txt>  optional: the app's log capture (scripts/fly-log-poll.mjs output, or a copy pointed at the app) covering
//            the window. Without it the decisive reading below is not available and the verdict is NOT MEASURED.
//
// Two readings over the same window:
//   (1) wall ms per block = window / Δ update_checkpoints (Ponder writes one checkpoint per realtime block, in
//       runtime/omnichain.js). This is the S244 incident reading. It measures COST only when the loop is busy (a
//       backlog): on a caught-up indexer it returns the chains' production interval (~97 ms) by construction.
//   (2) busy ms per block = mean of Ponder's own `Indexed block … (N ms)` durations in the window (the timer spans the
//       whole per-block transaction: prefetch, BEGIN, temp table, handlers, flush, reorg commits, checkpoint,
//       COMMIT), with the duty cycle (Σ durations / window). DECISIVE for the gate: mean < 97 ms (CTO-set, S244).
//       Ponder prints durations of 1 s and above in whole seconds ("1s", "2s"), so the mean is coarse above 1 s.
// Also printed: per-chain advance against chain time (x realtime), the per-label DB method table (overlapping:
// commitBlock runs Promise.all on one connection, so the sums are NOT a partition of the window), CPU of the reader.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const TOKEN_OF = { "nablaz-reader": "FLY_API_TOKEN", "nablaz-reader-next": "FLY_API_TOKEN_NEXT", "nablaz-reader-v3": "FLY_API_TOKEN_V3" };
if (process.argv[2] === "--token-name") {
  const name = TOKEN_OF[process.argv[3]];
  console.log(name ?? "refused");
  process.exit(name ? 0 : 2);
}
const [app, logPath] = process.argv.slice(2);
if (!app) {
  console.error("usage: node docs/measurements/s244-per-block-window.mjs <app> [<log.txt>]");
  process.exit(2);
}
const BUDGET_MS = 97;
const WINDOW_MS = 120_000;
const tokenName = TOKEN_OF[app];
if (!tokenName) {
  console.error(`${app}: not an app this measurement knows (${Object.keys(TOKEN_OF).join(", ")})`);
  process.exit(2);
}
if (!process.env[tokenName]) {
  console.error(`${tokenName} is not set (checked by name); refused: no other app's token is used`);
  process.exit(2);
}

// Runs inside the machine. No backslash rides -C (S195-L3): the script travels base64-encoded.
const inside = `
const b='http://127.0.0.1:42069';
const pid=require('fs').readdirSync('/proc').filter(x=>/^[0-9]+$/.test(x)).map(p=>{try{const s=require('fs').readFileSync('/proc/'+p+'/status','utf8');const r=+(s.match(/VmRSS:[ \\t]+([0-9]+)/)||[0,0])[1];return /Name:[ \\t]+node/.test(s)?[p,r]:null}catch(e){return null}}).filter(Boolean).sort((a,z)=>z[1]-a[1])[0][0];
const snap=async()=>{const o={at:Date.now()/1000,status:JSON.parse(await (await fetch(b+'/status')).text()),m:{}};
 const t=await (await fetch(b+'/metrics')).text();
 for(const l of t.split(String.fromCharCode(10))){const x=l.match(/^(ponder_(database_method_duration|rpc_request_duration)_(sum|count)[^ ]*) ([^ ]+)$/);if(x)o.m[x[1]]=+x[4];}
 o.cpu=require('fs').readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1].split(' ').slice(11,13).map(Number);return o;};
(async()=>{const a=await snap();await new Promise(r=>setTimeout(r,${WINDOW_MS}));const z=await snap();console.log('SNAPS '+JSON.stringify([a,z]));})()
 .catch(e=>console.log('ERR '+String(e).replace(/[a-z]+:[/][/][^ ]+/g,'[url]')));`;
const b64 = Buffer.from(inside).toString("base64");
const out = execFileSync(join(homedir(), ".fly/bin/flyctl"), ["ssh", "console", "-a", app, "-C", `node -e "eval(Buffer.from('${b64}','base64').toString())"`], {
  env: { ...process.env, FLY_API_TOKEN: process.env[tokenName] },
  encoding: "utf8",
  timeout: WINDOW_MS + 90_000,
  maxBuffer: 1 << 24,
}).replace(/(postgres(ql)?|https?|wss?):\/\/[^" ]+/g, "[url]");
const line = out.split("\n").find((l) => l.startsWith("SNAPS "));
if (!line) {
  console.error(out.split("\n").filter((l) => l.startsWith("ERR")).join("\n") || "no SNAPS line");
  process.exit(1);
}
const [a, z] = JSON.parse(line.slice(6));
const dt = z.at - a.at;
const iso = (s) => new Date(s * 1000).toISOString();
console.log(`${app} window ${iso(a.at)} .. ${iso(z.at)} (${dt.toFixed(1)} s)`);
console.log(`reader CPU ${((z.cpu[0] + z.cpu[1] - a.cpu[0] - a.cpu[1]) / 100).toFixed(1)} s (${((z.cpu[0] + z.cpu[1] - a.cpu[0] - a.cpu[1]) / dt).toFixed(0)}% of one vCPU)`);
for (const ch of Object.keys(a.status)) {
  const p = a.status[ch].block, q = z.status[ch].block;
  console.log(`  ${ch.padEnd(9)} +${q.number - p.number} blocks, checkpoint +${q.timestamp - p.timestamp} s => ${((q.timestamp - p.timestamp) / dt).toFixed(2)}x realtime; lag ${(z.at - q.timestamp).toFixed(0)} s`);
}
const d = (k) => (z.m[k] ?? 0) - (a.m[k] ?? 0);
const blocks = d('ponder_database_method_duration_count{method="update_checkpoints"}');
const rows = Object.keys(z.m).filter((k) => k.includes("_sum") && d(k.replace("_sum", "_count")) > 0)
  .map((k) => [d(k), k, d(k.replace("_sum", "_count"))]).sort((x, y) => y[0] - x[0]);
console.log("per-label durations (overlapping, not a partition of the window):");
for (const [s, k, n] of rows) console.log(`  ${k.replace(/^ponder_/, "").padEnd(90)} n=${String(n).padStart(6)} avg=${(s / n).toFixed(1).padStart(8)} ms`);
const wallPer = blocks > 0 ? (dt * 1000) / blocks : NaN;
console.log(`(1) wall ms per block: ${wallPer.toFixed(0)} ms (${blocks} checkpoints in ${dt.toFixed(0)} s)`);

if (!logPath) {
  console.log(`(2) busy ms per block: NOT MEASURED (no log capture given). GATE: NOT MEASURED`);
  process.exit(1);
}
// Log lines: `<iso>Z app[<id>] <region> [info]HH:MM:SS.mmm INFO  Indexed block chain=<c> number=<n> event_count=<e> (<N>ms|<N>s)`
const day = iso(a.at).slice(0, 10);
const durs = [];
for (const l of readFileSync(logPath, "utf8").split("\n")) {
  const m = l.match(/\](\d\d:\d\d:\d\d\.\d+) INFO\s+Indexed block chain=\w+ .*\((\d+)(ms|s)\)/);
  if (!m) continue;
  const t = Date.parse(`${day}T${m[1]}Z`) / 1000;
  if (t > a.at && t <= z.at) durs.push(Number(m[2]) * (m[3] === "s" ? 1000 : 1));
}
if (durs.length === 0) {
  console.log(`(2) busy ms per block: NOT MEASURED (no Indexed block lines inside the window in ${logPath}). GATE: NOT MEASURED`);
  process.exit(1);
}
durs.sort((x, y) => x - y);
const mean = durs.reduce((s, x) => s + x, 0) / durs.length;
const duty = durs.reduce((s, x) => s + x, 0) / 1000 / dt;
console.log(`(2) busy ms per block: mean ${mean.toFixed(0)} ms, p50 ${durs[durs.length >> 1]} ms, p90 ${durs[Math.floor(durs.length * 0.9)]} ms over ${durs.length} logged blocks; duty cycle ${(duty * 100).toFixed(0)}%`);
if (Math.abs(durs.length - blocks) > Math.max(5, blocks * 0.1)) console.log(`NOTE: ${durs.length} logged blocks vs ${blocks} checkpoints: the capture has gaps or the window edges differ; read (2) with that in mind`);
const pass = mean < BUDGET_MS;
console.log(`GATE per-block (busy mean < ${BUDGET_MS} ms): ${pass ? "PASS" : "FAIL"}`);
process.exit(pass ? 0 : 1);
