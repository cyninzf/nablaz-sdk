// Frozen-index watchdog (docs/reader/s249-frozen-index-watchdog.md §2; ruled S249, two classes ruled S250). PURE and
// NOT WIRED: nothing in the running reader imports this file (replay first; the in-reader wiring is a separate PR).
//
// A chain Q is QUIET at a sample when head_Q == indexed_Q (nothing to index). Quiet is decided per sample, over every
// chain in it, before any chain's windows move. For each chain C, at each sample (the reader will sample on its 10 s
// background head refresh), two classes are told apart:
//
//   FROZEN (the alarm): for MORE THAN 180 s continuously, C's indexed number is unchanged, head > indexed, the head has
//     advanced at least once inside the window, AND no chain is quiet at any sample of the window. A sample where any
//     chain is quiet RESETS C's frozen window. One "frozen" event per freeze; one "frozen-clear" when C's indexed
//     number moves again.
//   HELD (a notice, never a page): for MORE THAN 180 s continuously, C's indexed number is unchanged, head > indexed,
//     AND some other chain is quiet. One "held" event per run naming the quiet chain(s) seen in the run, one
//     "held-clear" when the run ends (the index moves, head <= indexed, or no chain is quiet).
//
// A chain whose head does not move never reaches FROZEN (a stalled head is the 300 s stall detector's case). It never
// changes /ready, the 15 s tolerance, the 12 s grace, holdGate or the stall detector. It only reports.

/** Wall time, in ms, a window must exceed before its event (ruled S249, kept S250). Strictly more than. */
export const FROZEN_INDEX_ALARM_MS = 180_000;

/** One chain at one instant: its indexed block number (Ponder checkpoint) and its cached head number. */
export type WatchSample = { chain: string; indexed: number | bigint | null | undefined; head: number | bigint | null | undefined };

type ChainState = {
  /** The indexed number the current state is about. */
  indexed: bigint;
  /** FROZEN window: start, head at its first sample, whether the head advanced inside it. Null when not in one. */
  frozenStartMs: number | null;
  frozenStartHead: bigint | null;
  frozenHeadAdvanced: boolean;
  /** Set once FROZEN fired (and the window it fired on); cleared only when the indexed number moves. */
  frozenAtMs: number | null;
  frozenRunStartMs: number | null;
  /** HELD run: start and the quiet chains seen in it. Null when not in one. */
  heldStartMs: number | null;
  heldQuiet: string[];
  /** Set once HELD fired on the current run. */
  heldAtMs: number | null;
};

export type WatchState = { chains: Record<string, ChainState> };

export type WatchEvent =
  | { kind: "frozen"; chain: string; atMs: number; runStartMs: number; indexed: bigint; head: bigint }
  | { kind: "frozen-clear"; chain: string; atMs: number; runStartMs: number; frozenAtMs: number; indexed: bigint; frozenAt: bigint }
  | { kind: "held"; chain: string; atMs: number; runStartMs: number; indexed: bigint; head: bigint; quiet: string[] }
  | { kind: "held-clear"; chain: string; atMs: number; runStartMs: number; heldAtMs: number; quiet: string[] };

const big = (v: number | bigint): bigint => (typeof v === "bigint" ? v : BigInt(v));
const known = (s: WatchSample): s is WatchSample & { indexed: number | bigint; head: number | bigint } =>
  s.indexed !== null && s.indexed !== undefined && s.head !== null && s.head !== undefined;

/**
 * Advance the watch by one sample. `prev` null starts fresh. A chain whose indexed or head number is missing in this
 * sample keeps its state unchanged and is not quiet (no information is not progress, and not a freeze either).
 */
export function frozenIndexWatch(prev: WatchState | null, sample: readonly WatchSample[], nowMs: number): { state: WatchState; alarms: WatchEvent[] } {
  const chains: Record<string, ChainState> = { ...(prev?.chains ?? {}) };
  const alarms: WatchEvent[] = [];
  const quietNow = sample.filter(known).filter((s) => big(s.head) === big(s.indexed)).map((s) => s.chain);

  for (const s of sample) {
    if (!known(s)) continue;
    const indexed = big(s.indexed);
    const head = big(s.head);
    const was = chains[s.chain];
    let c: ChainState | null = was ? { ...was, heldQuiet: [...was.heldQuiet] } : null;

    const endHeld = (cs: ChainState) => {
      if (cs.heldAtMs !== null) alarms.push({ kind: "held-clear", chain: s.chain, atMs: nowMs, runStartMs: cs.heldStartMs!, heldAtMs: cs.heldAtMs, quiet: cs.heldQuiet });
      cs.heldStartMs = null;
      cs.heldQuiet = [];
      cs.heldAtMs = null;
    };
    const endFrozenWindow = (cs: ChainState) => {
      cs.frozenStartMs = null;
      cs.frozenStartHead = null;
      cs.frozenHeadAdvanced = false;
    };

    if (!c || c.indexed !== indexed) {
      // The index moved (or first sight): clear what was raised, then start over from this sample.
      if (c) {
        endHeld(c);
        if (c.frozenAtMs !== null) {
          alarms.push({ kind: "frozen-clear", chain: s.chain, atMs: nowMs, runStartMs: c.frozenRunStartMs!, frozenAtMs: c.frozenAtMs, indexed, frozenAt: c.indexed });
        }
      }
      c = { indexed, frozenStartMs: null, frozenStartHead: null, frozenHeadAdvanced: false, frozenAtMs: null, frozenRunStartMs: null, heldStartMs: null, heldQuiet: [], heldAtMs: null };
    }

    const quietOthers = quietNow.filter((q) => q !== s.chain);
    if (head > indexed && quietOthers.length > 0) {
      // HELD class: some other chain has nothing to index. This sample resets the FROZEN window.
      endFrozenWindow(c);
      if (c.heldStartMs === null) c.heldStartMs = nowMs;
      for (const q of quietOthers) if (!c.heldQuiet.includes(q)) c.heldQuiet.push(q);
      c.heldQuiet.sort();
      if (c.heldAtMs === null && nowMs - c.heldStartMs > FROZEN_INDEX_ALARM_MS) {
        c.heldAtMs = nowMs;
        alarms.push({ kind: "held", chain: s.chain, atMs: nowMs, runStartMs: c.heldStartMs, indexed, head, quiet: [...c.heldQuiet] });
      }
    } else if (head > indexed) {
      // FROZEN class: work waiting and no chain quiet. The HELD run, if any, ends here.
      endHeld(c);
      if (c.frozenStartMs === null) {
        c.frozenStartMs = nowMs;
        c.frozenStartHead = head;
        c.frozenHeadAdvanced = false;
      } else if (head > c.frozenStartHead!) {
        c.frozenHeadAdvanced = true;
      }
      if (c.frozenAtMs === null && c.frozenHeadAdvanced && nowMs - c.frozenStartMs > FROZEN_INDEX_ALARM_MS) {
        c.frozenAtMs = nowMs;
        c.frozenRunStartMs = c.frozenStartMs;
        alarms.push({ kind: "frozen", chain: s.chain, atMs: nowMs, runStartMs: c.frozenStartMs, indexed, head });
      }
    } else {
      // Nothing to index for C (quiet, or the head cache behind): both windows end. A raised FROZEN stays raised until
      // the index moves, as ruled.
      endHeld(c);
      endFrozenWindow(c);
    }
    chains[s.chain] = c;
  }
  return { state: { chains }, alarms };
}
