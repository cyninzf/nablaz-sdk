// Frozen-index watchdog (S249 ruling, docs/reader/s249-frozen-index-watchdog.md §2). PURE and NOT WIRED: nothing in the
// running reader imports this file (S250: replay first, the in-reader wiring is a separate PR after the CTO reads it).
//
// The rule, per chain C, read at each sample (the reader will sample on its 10 s background head refresh):
//   1. C's indexed block number is unchanged, AND
//   2. C's head number is greater than C's indexed number at every sample, and has advanced at least once inside the
//      window,
// for MORE THAN 180 s of wall time -> ONE alarm. Cleared when C's indexed number moves again (edge-triggered: one alarm,
// one clear per freeze).
//
// The window is the current run of samples over which both hold continuously: it starts at the first sample where C's
// indexed number is the current one AND head > indexed, and resets when either fails. "Advanced inside the window"
// means some head number later in the run exceeds the head number at the run's first sample. A chain whose head does
// not move (a Linea gap: head = indexed; a stalled head: the stall detector's case) never fires.
//
// It never changes /ready, the 15 s tolerance, the 12 s grace, holdGate or the stall detector. It only reports.

/** Wall time, in ms, the index may stand still with work waiting before the alarm (ruled S249). Strictly more than. */
export const FROZEN_INDEX_ALARM_MS = 180_000;

/** One chain at one instant: its indexed block number (Ponder checkpoint) and its cached head number. */
export type WatchSample = { chain: string; indexed: number | bigint | null | undefined; head: number | bigint | null | undefined };

type ChainState = {
  /** The indexed number the current state is about. */
  indexed: bigint;
  /** Start of the current run (index unchanged AND head > indexed at every sample), or null when not in a run. */
  runStartMs: number | null;
  /** Head number at the run's first sample. */
  runStartHead: bigint | null;
  /** Whether some head number inside the run exceeded runStartHead. */
  headAdvanced: boolean;
  /** Set once the run has fired; cleared only when the indexed number moves. */
  alarmedAtMs: number | null;
  /** Start of the run that fired (kept for the clear's duration). */
  alarmedRunStartMs: number | null;
};

export type WatchState = { chains: Record<string, ChainState> };

export type WatchEvent =
  | { kind: "alarm"; chain: string; atMs: number; runStartMs: number; indexed: bigint; head: bigint }
  | { kind: "clear"; chain: string; atMs: number; runStartMs: number; alarmedAtMs: number; indexed: bigint; frozenAt: bigint };

const big = (v: number | bigint): bigint => (typeof v === "bigint" ? v : BigInt(v));

/**
 * Advance the watch by one sample. `prev` null starts fresh. A chain whose indexed or head number is missing in this
 * sample keeps its state unchanged (no information is not progress, and not a freeze either).
 */
export function frozenIndexWatch(prev: WatchState | null, sample: readonly WatchSample[], nowMs: number): { state: WatchState; alarms: WatchEvent[] } {
  const chains: Record<string, ChainState> = { ...(prev?.chains ?? {}) };
  const alarms: WatchEvent[] = [];
  for (const s of sample) {
    if (s.indexed === null || s.indexed === undefined || s.head === null || s.head === undefined) continue;
    const indexed = big(s.indexed);
    const head = big(s.head);
    let c = chains[s.chain] ? { ...chains[s.chain]! } : null;

    if (!c || c.indexed !== indexed) {
      // The index moved (or first sight): clear a raised alarm, then start over from this sample.
      if (c && c.alarmedAtMs !== null) {
        alarms.push({ kind: "clear", chain: s.chain, atMs: nowMs, runStartMs: c.alarmedRunStartMs!, alarmedAtMs: c.alarmedAtMs, indexed, frozenAt: c.indexed });
      }
      c = { indexed, runStartMs: null, runStartHead: null, headAdvanced: false, alarmedAtMs: null, alarmedRunStartMs: null };
    }

    if (head > indexed) {
      if (c.runStartMs === null) {
        c.runStartMs = nowMs;
        c.runStartHead = head;
        c.headAdvanced = false;
      } else if (head > c.runStartHead!) {
        c.headAdvanced = true;
      }
      if (c.alarmedAtMs === null && c.headAdvanced && nowMs - c.runStartMs > FROZEN_INDEX_ALARM_MS) {
        c.alarmedAtMs = nowMs;
        c.alarmedRunStartMs = c.runStartMs;
        alarms.push({ kind: "alarm", chain: s.chain, atMs: nowMs, runStartMs: c.runStartMs, indexed, head });
      }
    } else {
      // Nothing to index (a quiet chain, or the head cache behind): the run ends. A raised alarm stays raised until
      // the index moves, as ruled.
      c.runStartMs = null;
      c.runStartHead = null;
      c.headAdvanced = false;
    }
    chains[s.chain] = c;
  }
  return { state: { chains }, alarms };
}
