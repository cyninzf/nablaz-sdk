// S250: the frozen-index watchdog's pure rule (src/api/frozen-index-watch.ts; docs/reader/s249-frozen-index-watchdog.md
// §2, ruled S249; FROZEN and HELD classes ruled S250), on every §5 case. Samples every 10 s, the cadence of the reader's
// background head refresh. A chain is QUIET at a sample when head == indexed.

import { describe, expect, it } from "vitest";
import { FROZEN_INDEX_ALARM_MS, frozenIndexWatch, type WatchEvent, type WatchSample, type WatchState } from "../../src/api/frozen-index-watch";

const STEP = 10_000;
/** Run the watch over `steps` samples, `at(k)` giving the sample at k * STEP ms; returns every event. */
function run(steps: number, at: (k: number) => WatchSample[]): WatchEvent[] {
  let state: WatchState | null = null;
  const out: WatchEvent[] = [];
  for (let k = 0; k <= steps; k++) {
    const r = frozenIndexWatch(state, at(k), k * STEP);
    state = r.state;
    out.push(...r.alarms);
  }
  return out;
}
const s = (chain: string, indexed: number, head: number): WatchSample => ({ chain, indexed, head });
const HELD = ["base", "arbitrum", "optimism", "polygon"];

describe("frozenIndexWatch (S249 ruling, S250 two classes)", () => {
  it("the threshold is 180 s", () => expect(FROZEN_INDEX_ALARM_MS).toBe(180_000));

  it("200 s freeze, head advancing: ONE frozen at the first sample past 180 s, ONE frozen-clear when the index moves", () => {
    // Index frozen on 100 from t=0; the head advances every sample; the index moves again at t=200 s.
    const ev = run(30, (k) => [s("base", k < 20 ? 100 : 100 + k, 101 + k)]);
    expect(ev).toEqual([
      { kind: "frozen", chain: "base", atMs: 190_000, runStartMs: 0, indexed: 100n, head: 120n },
      { kind: "frozen-clear", chain: "base", atMs: 200_000, runStartMs: 0, frozenAtMs: 190_000, indexed: 120n, frozenAt: 100n },
    ]);
  });

  it("exactly 180 s is not more than 180 s", () => {
    // Frozen for samples 0..18 (180 s), moves at sample 18.
    expect(run(25, (k) => [s("base", k < 18 ? 100 : 100 + k, 101 + k)])).toEqual([]);
  });

  it("124 s Linea gap (head and index both still): no alarm", () => {
    // Linea's last block 500 indexed; no new block for 124 s; then block 501 lands and is indexed.
    const ev = run(30, (k) => [s("linea", k * STEP < 124_000 ? 500 : 501, k * STEP < 124_000 ? 500 : 501)]);
    expect(ev).toEqual([]);
  });

  it("200 s Linea gap, others held at Linea's block: none on Linea; none on the held chains while their wait is under 180 s", () => {
    const at = (k: number): WatchSample[] => [s("linea", 500, 500), ...HELD.map((c, i) => s(c, 1000 * (i + 1), 1000 * (i + 1) + 1 + k))];
    // Through 180 s of waiting (samples 0..18): nothing.
    expect(run(18, at)).toEqual([]);
  });

  it("300 s Linea gap: HELD on the four (a notice), NO frozen, including through the catch-up after Linea's block lands", () => {
    // Linea quiet on 500 for 0..290 s. Its block 501 is visible at 300 s; Linea indexes behind its head from then on
    // (never quiet again), and the held chains catch up from 330 s. No sample from 300 s on has a quiet chain.
    const at = (k: number): WatchSample[] => {
      const lHead = k < 30 ? 500 : 500 + (k - 29);
      const lIdx = k < 33 ? 500 : lHead - 1;
      return [s("linea", lIdx, lHead), ...HELD.map((c, i) => s(c, k < 33 ? 1000 * (i + 1) : 1000 * (i + 1) + k, 1000 * (i + 1) + 1 + k))];
    };
    const ev = run(60, at);
    expect(ev.filter((e) => e.kind === "frozen")).toEqual([]);
    expect(ev.filter((e) => e.chain === "linea")).toEqual([]);
    expect(ev.map((e) => `${e.kind}:${e.chain}@${e.atMs}`).sort()).toEqual([...HELD.map((c) => `held:${c}@190000`), ...HELD.map((c) => `held-clear:${c}@300000`)].sort());
    expect(ev.find((e) => e.kind === "held")).toMatchObject({ runStartMs: 0, quiet: ["linea"] });
  });

  it("HELD names every quiet chain seen in the run, and clears when the index moves", () => {
    const at = (k: number): WatchSample[] => [s("linea", 500, 500), s("polygon", 7, k < 5 ? 8 : 7), s("base", k < 25 ? 100 : 130, 101 + k)];
    const ev = run(30, at).filter((e) => e.chain === "base");
    expect(ev).toEqual([
      { kind: "held", chain: "base", atMs: 190_000, runStartMs: 0, indexed: 100n, head: 120n, quiet: ["linea", "polygon"] },
      { kind: "held-clear", chain: "base", atMs: 250_000, runStartMs: 0, heldAtMs: 190_000, quiet: ["linea", "polygon"] },
    ]);
  });

  it("a real freeze that starts DURING a Linea gap: FROZEN at 180 s + one sample after the last quiet sample, not before", () => {
    // Linea quiet for 0..90 s, then indexing behind an advancing head (never quiet). Base's index stops on 104 at 40 s
    // with its head advancing; arbitrum keeps indexing. The last sample with a quiet chain is 90 s, so base's frozen
    // window starts at 100 s and the first sample more than 180 s after it is 290 s.
    const at = (k: number): WatchSample[] => [
      s("linea", k < 10 ? 500 : 500 + (k - 10), k < 10 ? 500 : 501 + (k - 10)),
      s("base", k < 5 ? 100 + k : 104, 101 + k),
      s("arbitrum", 1000 + k, 1001 + k),
    ];
    expect(run(35, at)).toEqual([{ kind: "frozen", chain: "base", atMs: 290_000, runStartMs: 100_000, indexed: 104n, head: 130n }]);
  });

  it("a real freeze with no quiet chain: FROZEN as before (run start, 180 s, one frozen and one frozen-clear)", () => {
    const at = (k: number): WatchSample[] => [s("linea", 500 + k, 501 + k), s("base", k < 20 ? 100 : 100 + k, 101 + k), s("arbitrum", 1000 + k, 1001 + k)];
    expect(run(30, at)).toEqual([
      { kind: "frozen", chain: "base", atMs: 190_000, runStartMs: 0, indexed: 100n, head: 120n },
      { kind: "frozen-clear", chain: "base", atMs: 200_000, runStartMs: 0, frozenAtMs: 190_000, indexed: 120n, frozenAt: 100n },
    ]);
  });

  it("stalled head (no head movement): no alarm, however long", () => {
    // Head stuck at the index (stall detector territory) and head stuck above it.
    expect(run(60, () => [s("linea", 500, 500)])).toEqual([]);
    expect(run(60, () => [s("base", 100, 103)])).toEqual([]);
  });

  it("CONDITION-2 GUARD: head > indexed throughout but the head never advances inside the window -> no frozen", () => {
    // This fails if condition 2 drops "and has advanced at least once inside the window": the index stands on 100
    // with the head at 101 for 400 s, and the head never moves (a stuck head cache or a stalled leg).
    expect(run(40, () => [s("optimism", 100, 101)])).toEqual([]);
    // One head advance anywhere inside the window is enough.
    const ev = run(40, (k) => [s("optimism", 100, k < 30 ? 101 : 102)]);
    expect(ev).toEqual([{ kind: "frozen", chain: "optimism", atMs: 300_000, runStartMs: 0, indexed: 100n, head: 102n }]);
  });

  it("edge-triggered: a 10 min freeze raises one frozen, not one per sample", () => {
    const ev = run(60, (k) => [s("polygon", 100, 101 + k)]);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "frozen", atMs: 190_000 });
  });

  it("the window resets when head <= indexed; a raised frozen clears only when the index moves", () => {
    // Head falls to the index at 100 s (nothing to do): the run restarts when it rises again at 110 s.
    const ev = run(40, (k) => [s("base", 100, k === 10 ? 100 : 101 + k)]);
    expect(ev).toEqual([{ kind: "frozen", chain: "base", atMs: 300_000, runStartMs: 110_000, indexed: 100n, head: 131n }]);
    // After the alarm, head <= indexed does not clear it; the index moving does.
    const ev2 = run(30, (k) => [s("base", k < 25 ? 100 : 200, k < 22 ? 101 + k : 100)]);
    expect(ev2.map((e) => `${e.kind}@${e.atMs}`)).toEqual(["frozen@190000", "frozen-clear@250000"]);
  });

  it("a missing indexed or head value keeps the chain's state (no information is not progress)", () => {
    // Sample 0 has no head, so the run starts at 10 s; every third sample is missing and changes nothing.
    const ev = run(30, (k) => [{ chain: "base", indexed: 100, head: k % 3 === 0 ? null : 101 + k }]);
    expect(ev).toEqual([{ kind: "frozen", chain: "base", atMs: 200_000, runStartMs: 10_000, indexed: 100n, head: 121n }]);
  });

  it("chains are independent: a frozen chain fires, a progressing one never does", () => {
    const ev = run(30, (k) => [s("arbitrum", 100, 101 + k), s("base", 100 + k, 101 + k)]);
    expect(ev.map((e) => e.chain)).toEqual(["arbitrum"]);
  });
});
