#!/usr/bin/env node
// S244 soak: the /ready member of the cutover gate (hosted-read.md, "Cutover tail"). Polls <url> every 60 s and
// appends EVERY sample (not only changes) to <out-dir>/soak.log: ISO time, HTTP status (or the fetch error name),
// milliseconds. PASS, exit 0, when the samples since the first one span 60 minutes and every one is 200 (61 samples).
// The first non-200 ends the soak: FAIL, exit 1. A miss is a report; the soak is restarted only on a new order, never
// by this script, and a tolerance is never edited to pass it (S244 ruling).
//
//   node docs/measurements/s244-soak.mjs https://nablaz-reader-next.fly.dev/ready <out-dir>
//
// Read-only: GET only, with `x-nablaz-caller: watcher` (P-GTM-4). Keep <out-dir> outside /tmp.

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [url, dir] = process.argv.slice(2);
if (!url || !dir) {
  console.error("usage: node docs/measurements/s244-soak.mjs <url> <out-dir>");
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
const LOG = join(dir, "soak.log");
const SPAN_MS = 60 * 60_000;
const EVERY_MS = 60_000;
let first;

async function tick() {
  const t0 = Date.now();
  let s;
  try {
    const r = await fetch(url, { headers: { "x-nablaz-caller": "watcher" }, signal: AbortSignal.timeout(20_000) });
    await r.arrayBuffer();
    s = String(r.status);
  } catch (e) {
    s = `fetchfail:${e.name}`;
  }
  const line = `${new Date(t0).toISOString()} ${s} ${Date.now() - t0}`;
  appendFileSync(LOG, line + "\n");
  first ??= t0;
  if (s !== "200") {
    console.log(`FAIL ${line} after ${((t0 - first) / 60_000).toFixed(1)} min of 200s (${url})`);
    process.exit(1);
  }
  if (t0 - first >= SPAN_MS) {
    console.log(`PASS 60 min of 200s, ${new Date(first).toISOString()} .. ${new Date(t0).toISOString()} (${url})`);
    process.exit(0);
  }
  setTimeout(tick, Math.max(0, EVERY_MS - (Date.now() - t0)));
}
tick();
