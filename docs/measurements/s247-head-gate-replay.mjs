// S247 replay: recorded Linea block times + Ponder "Indexed block" log lines through the head gate, old rule
// (frontierLags, as on main 7ef607c) and new rule (holdGate as committed, S248 QN), with the real headCache on a
// simulated clock. Read-only; run with node --experimental-strip-types (it imports packages/reader/src/api/head.ts).
//
//   node --experimental-strip-types docs/measurements/s247-head-gate-replay.mjs <ponder-log> <from-iso> <to-iso> \
//        --linea <linea-blocks.jsonl> --anchors <anchors.jsonl> [--exact <blocks.jsonl>[,<more>]] [--collect <out>] \
//        [--probe <probe.jsonl> --app live|next] [--observed <iso status lines>] [--visibility 1.5] [--inject 600]
//
// Block timestamps (S248): with --exact (JSONL {c, n, ts}, one line per block, read from the chain), every timestamp
// the replay uses is exact; anchors only place a chain's head NUMBER at a wall time. A timestamp missing from --exact
// falls back to interpolation between anchors and is COUNTED in the output ("interpolated"): S248 found a 1 s
// interpolation error that decided a result. --collect <out> writes every (chain, block) the run needed, as JSONL, to
// fetch exactly and pass back with --exact. holdGate's NEXT BLOCK (each chain's true block indexed + 1) comes from the
// same timestamps.
//
// Model: the head cache is refreshed every HEAD_REFRESH_MS (S246 background refresh); a read at wall time r sees, for
// Linea, the newest recorded block with timestamp <= r - visibility, and for the other chains the block at r - 1 s
// (number from the anchors). Ponder /status at t = each chain's last "Indexed block" line at or before t (the log
// poller misses lines, so the index can look briefly idle: noted, not corrected). The gates are read every 5 s (at the
// probe's times when given) and the new gate also on its own 10 s tick. --inject N: also replays a stopped index every
// N s: all chains frozen, then base only, then linea only, and reports the delay to the first 503 under each rule.
import { readFileSync } from "node:fs";
import { HEAD_REFRESH_MS, frontierLags, headCache, holdGate } from "../../packages/reader/src/api/head.ts";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [logFile, fromIso, toIso] = args;
const V = Number(opt("--visibility", "1.5"));
const lines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);

const L = lines(opt("--linea")).map((l) => JSON.parse(l)).sort((a, b) => a.n - b.n);
const lineaByN = new Map(L.map((b) => [b.n, b.ts]));
const EXACT = new Map(); // "chain:n" -> ts
for (const f of (opt("--exact") ?? "").split(",").filter(Boolean)) for (const x of lines(f).map((l) => JSON.parse(l))) EXACT.set(`${x.c}:${x.n}`, x.ts);
const COLLECT = opt("--collect");
const NEED = new Set();
let interpolated = 0;
const lineaAtOrBefore = (ts) => { let lo = 0, hi = L.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].ts <= ts) { r = m; lo = m + 1; } else hi = m - 1; } return r < 0 ? null : L[r]; };

const A = {};
for (const x of lines(opt("--anchors")).map((l) => JSON.parse(l))) (A[x.c] ??= []).push(x);
for (const c in A) A[c].sort((a, b) => a.n - b.n);
const interp = (c, key, val, outKey) => {
  const a = A[c]; let i = a.findIndex((x) => x[key] > val); if (i <= 0) i = i === 0 ? 1 : a.length - 1;
  const p = a[i - 1], q = a[i]; return p[outKey] + ((val - p[key]) * (q[outKey] - p[outKey])) / (q[key] - p[key]);
};
const tsOf = (c, n) => {
  if (c === "linea") return lineaByN.get(n);
  const e = EXACT.get(`${c}:${n}`);
  if (e !== undefined) return e;
  if (COLLECT) NEED.add(`${c}:${n}`);
  else interpolated++;
  return Math.floor(interp(c, "n", n, "ts"));
};
/** holdGate's NEXT BLOCK: the chain's true block n + 1, or undefined (not read) when its timestamp is unknown. */
const nextOf = (c, n) => { const ts = tsOf(c, n + 1); return ts === undefined ? undefined : { number: BigInt(n + 1), timestamp: BigInt(ts) }; };
const numAt = (c, ts) => Math.floor(interp(c, "ts", ts, "n"));

// Ponder log: per chain, sorted [tMs, number].
const IDX = {};
for (const l of lines(logFile)) {
  const m = l.match(/^(\d{4}-\d\d-\d\d)T(\S+)Z .*?\[info\](\d\d:\d\d:\d\d\.\d+) INFO\s+Indexed block chain=(\w+) number=(\d+)/);
  if (!m) continue;
  let t = Date.parse(`${m[1]}T${m[3]}Z`);
  const pre = Date.parse(`${m[1]}T${m[2]}Z`);
  if (t - pre > 12 * 3600_000) t -= 86400_000; else if (pre - t > 12 * 3600_000) t += 86400_000;
  (IDX[m[4]] ??= []).push([t, Number(m[5])]);
}
const CHAINS = ["optimism", "polygon", "base", "arbitrum", "linea"];
/** Ponder logs every indexed block. An instant t is UNCERTAIN in the replay when, on some chain, the last captured
 * line at or before t and the first after it are not consecutive block numbers: the poller dropped lines there, so
 * /status at t may have been further on than the capture shows. */
const uncertain = (t) => {
  for (const c of CHAINS) {
    const s = IDX[c] ?? []; let lo = 0, hi = s.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    if (r >= 0 && r + 1 < s.length && s[r + 1][1] - s[r][1] > 1) return c;
  }
  return null;
};
for (const c of CHAINS) (IDX[c] ?? []).sort((a, b) => a[0] - b[0]);
const statusAt = (tMs, freeze = {}) => {
  const out = {};
  for (const c of CHAINS) {
    const tt = Math.min(tMs, freeze[c] ?? Infinity);
    const s = IDX[c] ?? []; let lo = 0, hi = s.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= tt) { r = m; lo = m + 1; } else hi = m - 1; }
    if (r < 0) return null;
    const n = s[r][1]; const ts = tsOf(c, n); if (ts === undefined) return null;
    out[c] = { number: n, timestamp: ts };
  }
  return out;
};

async function replay(fromMs, toMs, evalTimes, freeze = {}) {
  let now = fromMs - 60_000;
  const read = async (c) => {
    const r = now / 1000;
    if (c === "linea") { const b = lineaAtOrBefore(r - V); return { number: BigInt(b.n), timestamp: BigInt(b.ts) }; }
    const n = numAt(c, r - 1); return { number: BigInt(n), timestamp: BigInt(tsOf(c, n)) };
  };
  const cache = headCache(read, () => now);
  const gate = holdGate();
  const chainsAt = async (t) => { const st = statusAt(t, freeze); if (!st) return null; return Promise.all(CHAINS.map(async (c) => ({ chain: c, indexed: st[c], head: await cache.head(c), next: nextOf(c, st[c].number) }))); };
  // events: refresh ticks (every HEAD_REFRESH_MS from warm-up), gate ticks, evaluations
  const ev = [];
  for (let t = now; t <= toMs; t += HEAD_REFRESH_MS) ev.push([t, "tick"]);
  for (const t of evalTimes) if (t >= fromMs && t <= toMs) ev.push([t, "eval"]);
  ev.sort((a, b) => a[0] - b[0] || (a[1] === "tick" ? -1 : 1));
  const res = [];
  for (const [t, kind] of ev) {
    now = t;
    const chains = await chainsAt(t);
    if (!chains) continue;
    if (kind === "tick") { gate.evaluate(chains, t); continue; }
    const old = frontierLags(chains, t);
    const neu = gate.evaluate(chains, t);
    const why = (lags) => lags.filter((l) => !l.current).map((l) => `${l.chain}:${l.lagSeconds ?? l.reason}`).join(",");
    res.push({ t, old: old.every((l) => l.current), neu: neu.every((l) => l.current), whyOld: why(old), whyNew: why(neu), held: neu.some((l) => l.current && l.heldFrontier !== undefined) });
  }
  return res;
}

const from = Date.parse(fromIso), to = Date.parse(toIso);
let evalTimes = [];
const app = opt("--app");
const obs = new Map();
if (opt("--probe")) for (const l of lines(opt("--probe"))) { const x = JSON.parse(l); const t = Date.parse(x.t); evalTimes.push(t); obs.set(t, x[app]?.s); }
else for (let t = from; t <= to; t += 5000) evalTimes.push(t);
if (opt("--observed")) for (const l of lines(opt("--observed"))) { const [iso, s] = l.split(" "); obs.set(Date.parse(iso), s === "503" ? 503 : 200); evalTimes.push(Date.parse(iso)); }
evalTimes = [...new Set(evalTimes)].sort((a, b) => a - b);

const R = await replay(from, to, evalTimes);
const iso = (t) => new Date(t).toISOString().slice(11, 19);
const o503 = R.filter((r) => !r.old), n503 = R.filter((r) => !r.neu);
console.log(`window ${fromIso}..${toIso} evaluations ${R.length} (visibility ${V} s)`);
console.log(`  503 old rule ${o503.length}  new rule ${n503.length}  (new 200 by held position: ${R.filter((r) => r.held && r.neu).length})`);
const withObs = R.filter((r) => obs.has(r.t));
if (withObs.length) {
  const k = (f) => withObs.filter(f).length;
  console.log(`  vs observed ${app ?? ""} (${withObs.length} probe instants, ${k((r) => obs.get(r.t) === 503)} observed 503): old rule agrees ${k((r) => (obs.get(r.t) === 503) === !r.old)}, old 503 & obs 503 ${k((r) => !r.old && obs.get(r.t) === 503)}, old 200 & obs 503 ${k((r) => r.old && obs.get(r.t) === 503)}, old 503 & obs 200 ${k((r) => !r.old && obs.get(r.t) === 200)}; new 503 & obs 503 ${k((r) => !r.neu && obs.get(r.t) === 503)}`);
}
const unc = (r) => uncertain(r.t) !== null;
console.log(`  instants where captured lines skip block numbers (status uncertain in the replay): ${R.filter(unc).length} of ${R.length}; new-rule 503s there ${n503.filter(unc).length} of ${n503.length}; old-rule 503s there ${o503.filter(unc).length} of ${o503.length}`);
for (const r of n503.slice(0, 40)) console.log(`  NEW 503 ${iso(r.t)} ${r.whyNew}${unc(r) ? ` [capture skips ${uncertain(r.t)} blocks here]` : " [capture contiguous]"}${obs.has(r.t) ? ` (observed ${obs.get(r.t)})` : ""}`);
if (n503.length > 40) console.log(`  … ${n503.length - 40} more`);

const inj = Number(opt("--inject", "0"));
if (inj) {
  const kinds = { all: (f) => Object.fromEntries(CHAINS.map((c) => [c, f])), base: (f) => ({ base: f }), linea: (f) => ({ linea: f }) };
  for (const [name, fz] of Object.entries(kinds)) {
    const rows = [];
    for (let f = from + 120_000; f <= to - 180_000; f += inj * 1000) {
      const times = []; for (let t = f - 60_000; t <= f + 180_000; t += 5000) times.push(t);
      const r = await replay(f - 60_000, f + 180_000, times, fz(f));
      const after = r.filter((x) => x.t >= f);
      const d = (k) => { const x = after.find((y) => !y[k]); return x ? (x.t - f) / 1000 : null; };
      if (process.env.REPLAY_DEBUG) for (const x of after) console.log(`    ${name} stop ${iso(f)} @${iso(x.t)} old ${x.old ? 200 : 503} new ${x.neu ? 200 : 503} | old: ${x.whyOld} | new: ${x.whyNew}${uncertain(x.t) ? ` [capture skips ${uncertain(x.t)}]` : ""}`);
      const first = after.findIndex((z) => !z.neu);
      const reopenAt = first >= 0 ? after.slice(first).find((z) => z.neu) : undefined;
      // The old rule's SUSTAINED 503: the first read from which it stays 503 to the end of the span (S248 bound).
      let k = after.length; while (k > 0 && !after[k - 1].old) k--;
      const oldSustained = k < after.length ? (after[k].t - f) / 1000 : null;
      const oldFirst = after.findIndex((z) => !z.old);
      const oldReopen = oldFirst >= 0 && after.slice(oldFirst).some((z) => z.old);
      rows.push({ f, old: d("old"), neu: d("neu"), reopen: !!reopenAt, reopenAt: reopenAt?.t, oldSustained, oldReopen });
    }
    const miss = (k) => rows.filter((x) => x[k] === null).length;
    const mx = (k) => Math.max(...rows.filter((x) => x[k] !== null).map((x) => x[k]));
    const med = (k) => { const a = rows.filter((x) => x[k] !== null).map((x) => x[k]).sort((p, q) => p - q); return a[a.length >> 1]; };
    for (const x of rows.filter((y) => y.reopen)) console.log(`    reopen: stop at ${iso(x.f)}, new rule 200 again at ${iso(x.reopenAt)} (first 503 +${x.neu} s)`);
    console.log(`  INJECT freeze ${name}: ${rows.length} stops | first 503 after the stop: old median ${med("old")} s max ${mx("old")} s missed ${miss("old")} | new median ${med("neu")} s max ${mx("neu")} s missed ${miss("neu")} | new reads 200 again after its first 503: ${rows.filter((x) => x.reopen).length} (old: ${rows.filter((x) => x.oldReopen).length})`);
    const b = rows.filter((x) => x.neu !== null && x.oldSustained !== null).map((x) => ({ d: x.neu - x.oldSustained, x })).sort((p, q) => q.d - p.d)[0];
    if (b) console.log(`    bound: worst new first 503 minus old SUSTAINED 503 = ${b.d >= 0 ? "+" : ""}${b.d} s (stop ${iso(b.x.f)}: old sustained +${b.x.oldSustained} s, new first +${b.x.neu} s)`);
  }
}

if (COLLECT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(COLLECT, [...NEED].map((k) => { const [c, n] = k.split(":"); return JSON.stringify({ c, n: Number(n) }); }).join("\n") + "\n");
  console.log(`  collected ${NEED.size} (chain, block) pairs to fetch exactly -> ${COLLECT}`);
} else console.log(`  timestamps interpolated (not exact): ${interpolated}`);
