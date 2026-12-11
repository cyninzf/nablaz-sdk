// S250 replay: the frozen-index watchdog (packages/reader/src/api/frozen-index-watch.ts, ruled S249) over the captured
// windows the S247/S248 head-gate replays used, sampled at the reader's 10 s background head refresh. Read-only: no
// network, no live reads. Run with node --experimental-strip-types (it imports the watchdog's .ts source).
//
//   node --experimental-strip-types docs/measurements/s250-watchdog-replay.mjs \
//        --linea <linea-blocks.jsonl> --anchors <anchors.jsonl> [--exact <blocks.jsonl>] [--visibility 1.5] \
//        --window <label>,<ponder-log>,<from-iso>,<to-iso> [--window ...]
//
// Model (the S247 replay's, docs/measurements/s247-head-gate-replay.mjs): at a 10 s tick r the head cache sees, for
// Linea, the newest recorded block with timestamp <= r - visibility, and for the other chains the block at r - 1 s
// (number placed by the anchors, refined by --exact blocks). The index at r is each chain's last captured Ponder
// "Indexed block" line at or before r. The log poller drops lines, so the capture can show an index standing still that
// was not: every alarm is printed with the evidence that tells the two apart (whether the next captured block is
// frozenAt + 1, and the longest silence of the whole log, all chains, inside the run).
import { readFileSync } from "node:fs";
import { FROZEN_INDEX_ALARM_MS, frozenIndexWatch } from "../../packages/reader/src/api/frozen-index-watch.ts";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const all = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const V = Number(opt("--visibility", "1.5"));
const TICK_MS = 10_000;
const lines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);
const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";
const CHAINS = ["optimism", "polygon", "base", "arbitrum", "linea"];

const L = lines(opt("--linea")).map((l) => JSON.parse(l)).sort((a, b) => a.ts - b.ts || a.n - b.n);
const lineaAtOrBefore = (ts) => { let lo = 0, hi = L.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].ts <= ts) { r = m; lo = m + 1; } else hi = m - 1; } return r < 0 ? null : L[r]; };
const A = {};
for (const f of [opt("--anchors"), ...(opt("--exact") ? [opt("--exact")] : [])]) for (const x of lines(f).map((l) => JSON.parse(l))) if (x.c && x.c !== "linea") (A[x.c] ??= []).push(x);
for (const c in A) A[c].sort((a, b) => a.ts - b.ts || a.n - b.n);
/** The head NUMBER of a non-Linea chain at chain time ts: the last anchor at or before ts, plus blocks at its pace. */
const numAt = (c, ts) => {
  const a = A[c]; let lo = 0, hi = a.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].ts <= ts) { r = m; lo = m + 1; } else hi = m - 1; }
  if (r < 0 || r + 1 >= a.length) return null; // outside the anchors: unknown, never extrapolated
  const p = a[r], q = a[r + 1];
  return Math.floor(p.n + ((ts - p.ts) * (q.n - p.n)) / Math.max(1, q.ts - p.ts));
};
const headAt = (c, tMs) => {
  const r = tMs / 1000;
  if (c === "linea") { const b = lineaAtOrBefore(r - V); return b ? b.n : null; }
  return numAt(c, Math.floor(r - 1));
};

function loadLog(file) {
  const IDX = {}; const anyT = [];
  for (const l of lines(file)) {
    const m = l.match(/^(\d{4}-\d\d-\d\d)T(\S+)Z .*?\[info\](\d\d:\d\d:\d\d\.\d+) INFO\s+Indexed block chain=(\w+) number=(\d+)/);
    if (!m) continue;
    let t = Date.parse(`${m[1]}T${m[3]}Z`);
    const pre = Date.parse(`${m[1]}T${m[2]}Z`);
    if (t - pre > 12 * 3600_000) t -= 86400_000; else if (pre - t > 12 * 3600_000) t += 86400_000;
    (IDX[m[4]] ??= []).push([t, Number(m[5])]); anyT.push(t);
  }
  for (const c of CHAINS) (IDX[c] ?? []).sort((a, b) => a[0] - b[0]);
  anyT.sort((a, b) => a - b);
  return { IDX, anyT };
}
const lastAtOrBefore = (s, t) => { let lo = 0, hi = s.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
/** Longest gap between any two consecutive captured lines (all chains) inside [a, b], in seconds. */
const maxSilence = (anyT, a, b) => { let prev = null, best = 0; for (const t of anyT) { if (t < a) { prev = t; continue; } if (t > b) { if (prev !== null) best = Math.max(best, b - prev); break; } if (prev !== null) best = Math.max(best, t - prev); prev = t; } return Math.round(best / 1000); };

function replayWindow(label, file, fromMs, toMs) {
  const { IDX, anyT } = loadLog(file);
  let state = null;
  const events = [];
  const runs = {}; // chain -> [{start, end, maxLen, alarmed, lineaGapAtStart}]
  const open = {};
  let ticks = 0, headless = 0;
  for (let t = fromMs; t <= toMs; t += TICK_MS) {
    ticks++;
    const sample = CHAINS.map((c) => { const s = IDX[c] ?? []; const r = lastAtOrBefore(s, t); return { chain: c, indexed: r < 0 ? null : s[r][1], head: headAt(c, t) }; });
    if (sample.some((x) => x.head === null)) headless++;
    const res = frozenIndexWatch(state, sample, t);
    state = res.state;
    for (const e of res.alarms) events.push({ ...e, label });
    const lineaS = sample.find((x) => x.chain === "linea");
    const lineaInGap = lineaS.indexed !== null && lineaS.head !== null && lineaS.head <= lineaS.indexed;
    for (const c of CHAINS) {
      const st = state.chains[c]; const start = st?.runStartMs ?? null;
      const cur = open[c];
      if (cur && cur.start !== start) { (runs[c] ??= []).push(cur); delete open[c]; }
      if (start !== null) {
        open[c] ??= { start, end: t, alarmed: false, lineaGapAtStart: lineaInGap };
        open[c].end = t;
        if (st.alarmedRunStartMs === start) open[c].alarmed = true;
      }
    }
  }
  for (const c of CHAINS) if (open[c]) (runs[c] ??= []).push(open[c]);
  return { label, file, fromMs, toMs, ticks, headless, events, runs, IDX, anyT };
}

const windows = all("--window").map((w) => { const [label, file, a, b] = w.split(","); return replayWindow(label, file, Date.parse(a), Date.parse(b)); });

console.log(`# S250 frozen-index watchdog replay (threshold ${FROZEN_INDEX_ALARM_MS / 1000} s, 10 s samples, visibility ${V} s)\n`);
console.log("## Windows\n\n| Window | Ponder log | From | To | Samples | Samples with a head unknown |\n|---|---|---|---|---|---|");
for (const w of windows) console.log(`| ${w.label} | \`${w.file}\` | ${iso(w.fromMs)} | ${iso(w.toMs)} | ${w.ticks} | ${w.headless} |`);

console.log("\n## Alarms\n\n| Window | Chain | Run start | Alarm | Clear | Frozen for | Frozen at | Next captured block | Longest log silence in run (all chains) |\n|---|---|---|---|---|---|---|---|---|");
let n = 0;
for (const w of windows) {
  const al = w.events.filter((e) => e.kind === "alarm");
  for (const a of al) {
    n++;
    const clr = w.events.find((e) => e.kind === "clear" && e.chain === a.chain && e.runStartMs === a.runStartMs);
    const end = clr ? clr.atMs : w.toMs;
    const s = w.IDX[a.chain] ?? []; const r = lastAtOrBefore(s, end);
    const nextN = r >= 0 ? s[r][1] : null; const frozen = Number(a.indexed);
    const nextTxt = clr ? `${nextN} (${nextN === frozen + 1 ? "consecutive: the index really stood still" : `skips ${nextN - frozen - 1}: capture dropped lines`})` : "none in window";
    console.log(`| ${w.label} | ${a.chain} | ${iso(a.runStartMs)} | ${iso(a.atMs)} | ${clr ? iso(clr.atMs) : "open at window end"} | ${Math.round((end - a.runStartMs) / 1000)} s | ${frozen} | ${nextTxt} | ${maxSilence(w.anyT, a.runStartMs, end)} s |`);
  }
}
if (n === 0) console.log("| (none) | | | | | | | | |");

console.log("\n## Per chain: longest wait that did NOT alarm, and held waits\n");
console.log("A wait is a run of samples with the index unchanged and head > indexed. \"Held\" = a non-Linea wait that began while Linea had nothing to index (Linea head = indexed): the omnichain hold behind a Linea gap.\n");
console.log("| Window | Chain | Alarms | Longest non-alarming wait | at | Longest held wait (non-Linea) | at |\n|---|---|---|---|---|---|---|");
for (const w of windows) for (const c of CHAINS) {
  const rs = w.runs[c] ?? [];
  const len = (r) => Math.round((r.end - r.start) / 1000);
  const quiet = rs.filter((r) => !r.alarmed).sort((a, b) => len(b) - len(a))[0];
  const held = c === "linea" ? null : rs.filter((r) => r.lineaGapAtStart).sort((a, b) => len(b) - len(a))[0];
  const alarms = w.events.filter((e) => e.kind === "alarm" && e.chain === c).length;
  console.log(`| ${w.label} | ${c} | ${alarms} | ${quiet ? `${len(quiet)} s` : "-"} | ${quiet ? iso(quiet.start) : ""} | ${c === "linea" ? "n/a" : held ? `${len(held)} s` : "-"} | ${held ? iso(held.start) : ""} |`);
}
