// S250 replay: the frozen-index watchdog (packages/reader/src/api/frozen-index-watch.ts, ruled S249; FROZEN and HELD classes ruled S250) over the captured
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
// was not: every event is printed with the evidence that tells the two apart (whether the next captured block is
// its index + 1, and the longest silence of the whole log, all chains, inside the run).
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
  // Per chain, three kinds of run, each as [{start, end, fired}]: the function's own FROZEN window and HELD run, and the
  // class-blind wait (index unchanged AND head > indexed, whatever other chains do), the S250 first-pass measure.
  const runs = { frozen: {}, held: {}, wait: {} };
  const open = { frozen: {}, held: {}, wait: {} };
  const track = (kind, c, start, t, fired) => {
    const cur = open[kind][c];
    if (cur && cur.start !== start) { (runs[kind][c] ??= []).push(cur); delete open[kind][c]; }
    if (start !== null) { open[kind][c] ??= { start, end: t, fired: false }; open[kind][c].end = t; if (fired) open[kind][c].fired = true; }
  };
  const waitStart = {}, waitIdx = {};
  let ticks = 0, headless = 0;
  for (let t = fromMs; t <= toMs; t += TICK_MS) {
    ticks++;
    const sample = CHAINS.map((c) => { const s = IDX[c] ?? []; const r = lastAtOrBefore(s, t); return { chain: c, indexed: r < 0 ? null : s[r][1], head: headAt(c, t) }; });
    if (sample.some((x) => x.head === null)) headless++;
    const res = frozenIndexWatch(state, sample, t);
    state = res.state;
    for (const e of res.alarms) events.push({ ...e, label });
    for (const x of sample) {
      const c = x.chain, st = state.chains[c];
      if (x.indexed === null || x.head === null) continue;
      if (waitIdx[c] !== x.indexed || !(x.head > x.indexed)) waitStart[c] = null;
      if (x.head > x.indexed && waitStart[c] == null) waitStart[c] = t;
      waitIdx[c] = x.indexed;
      track("wait", c, waitStart[c], t, false);
      track("frozen", c, st?.frozenStartMs ?? null, t, st?.frozenRunStartMs === st?.frozenStartMs && st?.frozenAtMs != null);
      track("held", c, st?.heldStartMs ?? null, t, st?.heldAtMs != null);
    }
  }
  for (const k of Object.keys(open)) for (const c of CHAINS) if (open[k][c]) (runs[k][c] ??= []).push(open[k][c]);
  return { label, file, fromMs, toMs, ticks, headless, events, runs, IDX, anyT };
}

const windows = all("--window").map((w) => { const [label, file, a, b] = w.split(","); return replayWindow(label, file, Date.parse(a), Date.parse(b)); });

console.log(`# S250 frozen-index watchdog replay (threshold ${FROZEN_INDEX_ALARM_MS / 1000} s, 10 s samples, visibility ${V} s)\n`);
console.log("## Windows\n\n| Window | Ponder log | From | To | Samples | Samples with a head unknown |\n|---|---|---|---|---|---|");
for (const w of windows) console.log(`| ${w.label} | \`${w.file}\` | ${iso(w.fromMs)} | ${iso(w.toMs)} | ${w.ticks} | ${w.headless} |`);

console.log("\n## Events (FROZEN = the alarm; HELD = a notice)\n\n| Window | Chain | Class | Run start | Fired | Cleared | Duration | Index at | Quiet chain(s) | Next captured block | Longest log silence in run (all chains) |\n|---|---|---|---|---|---|---|---|---|---|---|");
let n = 0;
for (const w of windows) {
  for (const a of w.events.filter((e) => e.kind === "frozen" || e.kind === "held")) {
    n++;
    const clrKind = a.kind === "frozen" ? "frozen-clear" : "held-clear";
    const clr = w.events.find((e) => e.kind === clrKind && e.chain === a.chain && e.runStartMs === a.runStartMs && e.atMs > a.atMs);
    const end = clr ? clr.atMs : w.toMs;
    const s = w.IDX[a.chain] ?? []; const r = lastAtOrBefore(s, end);
    const nextN = r >= 0 ? s[r][1] : null; const at = Number(a.indexed);
    const nextTxt = nextN === at ? "unchanged" : `${nextN} (${nextN === at + 1 ? "consecutive" : `skips ${nextN - at - 1}: capture dropped lines`})`;
    console.log(`| ${w.label} | ${a.chain} | ${a.kind.toUpperCase()} | ${iso(a.runStartMs)} | ${iso(a.atMs)} | ${clr ? iso(clr.atMs) : "open at window end"} | ${Math.round((end - a.runStartMs) / 1000)} s | ${at} | ${a.quiet ? a.quiet.join(", ") : "-"} | ${nextTxt} | ${maxSilence(w.anyT, a.runStartMs, end)} s |`);
  }
}
if (n === 0) console.log("| (none) | | | | | | | | | | |");

console.log("\n## Per chain: longest runs that did NOT fire\n");
console.log("Frozen window: index unchanged, head > indexed, no chain quiet (reset by any quiet sample). Held run: index unchanged, head > indexed, some other chain quiet. Wait: index unchanged and head > indexed, class-blind (the first-pass measure; held waits then were 110 s at most).\n");
console.log("| Window | Chain | Frozen | Held | Longest frozen window | at | Longest held run | at | quiet | Longest wait (class-blind) | at |\n|---|---|---|---|---|---|---|---|---|---|---|");
const len = (r) => Math.round((r.end - r.start) / 1000);
const longest = (rs) => (rs ?? []).filter((r) => !r.fired).sort((a, b) => len(b) - len(a))[0];
for (const w of windows) for (const c of CHAINS) {
  const f = longest(w.runs.frozen[c]), h = longest(w.runs.held[c]), x = longest(w.runs.wait[c]);
  const nf = w.events.filter((e) => e.kind === "frozen" && e.chain === c).length, nh = w.events.filter((e) => e.kind === "held" && e.chain === c).length;
  const fmt = (r) => (r ? [`${len(r)} s`, iso(r.start)] : ["-", ""]);
  // The quiet chain(s) over the longest held run: every chain quiet at some sample of it.
  let q = "";
  if (h) { const set = new Set(); for (let t = h.start; t <= h.end; t += TICK_MS) for (const d of CHAINS) { if (d === c) continue; const s = w.IDX[d] ?? []; const r = lastAtOrBefore(s, t); const hd = headAt(d, t); if (r >= 0 && hd !== null && hd === s[r][1]) set.add(d); } q = [...set].sort().join(", "); }
  console.log(`| ${w.label} | ${c} | ${nf} | ${nh} | ${fmt(f).join(" | ")} | ${fmt(h).join(" | ")} | ${q} | ${fmt(x).join(" | ")} |`);
}
