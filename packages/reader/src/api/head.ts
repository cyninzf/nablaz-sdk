// The readiness head gate (S213 B1). Ponder's own /ready turns 200 once the historical backfill is done
// (is_ready = 1), which on S211's resume was about 4.5 min before the index reached the chain head. GET /ready/head
// (src/api/index.ts) answers 200 only when Ponder is ready AND every enabled chain's indexed block is current with
// the omnichain frontier (below, R-S232-2); the front relays it as the public /ready and gates /read, /feed and the MCP tool on it.
//
// "Current" (R-S232-2, S232): the hosted config orders events omnichain (ponder.config.ts `ordering`), so Ponder
// never indexes past the OMNICHAIN FRONTIER: the minimum, across chains, of each chain's latest head timestamp. A
// chain whose blocks come irregularly (Linea: gaps up to 36 s measured S232) holds every chain's checkpoint at its own
// last block; measured against each chain's own head (the S213 rule) that read as every other chain >15 s behind, and
// /ready flapped (S232 member 0: 27-29% 503). A chain is current when the frontier minus its indexed block's timestamp
// is at most HEAD_TOLERANCE_SECONDS, or its indexed block is at or past its head.
//
// The head is read with eth_getBlockByNumber("latest", false) on the indexer's transport, cached per chain and
// refreshed no more often than HEAD_REFRESH_MS, one call in flight per chain: a readiness request never triggers more
// than that. Each cached head's timestamp is carried forward by the wall-clock time since it was read before the
// minimum is taken, so a stale cache cannot make a lagging index look current. If a refresh fails, the last head read
// within HEAD_STALE_MS is used the same way; with none, the chain is not current.
//
// Stall detector: a chain whose head block timestamp (as reported, not carried forward) is older than
// HEAD_STALL_SECONDS at read time is NOT current, whatever its lag: a leg that stops advancing would otherwise freeze
// the frontier and make a stopped index read as current.
// Head-advance grace (R-S232-6, S232): when a chain's cached head NUMBER advances, that chain cannot fail the
// frontier-lag comparison for HEAD_ADVANCE_GRACE_SECONDS after the advance was observed, PROVIDED its indexed block had
// reached the head number seen before the advance. It closes the race measured after the S232 deploy (2/119 at 2 s
// sampling): after a Linea gap over 15 s the 10 s head cache sees the new block before Ponder's 2 s poll indexes it, and
// the lag reads as the whole gap. The proviso keeps the gate honest on fast chains: Base and Arbitrum heads advance at
// every refresh, so a grace on the advance alone would hold them current forever over a stopped index. The grace never
// touches the stall detector, which still fires inside it.
// Recent pre-advance head (S246, R-S245-8): an advance is recorded only when the head read before it is at most
// HEAD_ADVANCE_GRACE_SECONDS old. Before S246 any earlier read counted, however old. The first /ready/head after an
// idle longer than the index's lag then measured the "advance" from a head the index had long passed: the proviso held
// on every chain and the gate answered 200 for up to 12 s over a 95-minute lag (nablaz-reader-next, 2026-12-06
// 23:45:55Z). Polled every 60 s, the same rule made the effective tolerance the polling interval (a 20-59 s lag read
// current), not 15 s. With a stale pre-advance head the new head is stored with no advance: no grace, the strict rule.
// Background refresh (S246): the hosted reader refreshes every chain's head every HEAD_REFRESH_MS on its own
// (headCache().start, src/api/index.ts), so the gate's answer does not depend on who calls /ready/head or how often.
// Held position (S247, option 1): Linea's irregular gaps (up to 120 s at night, S247 Diagnosis v3) hold every chain at
// Linea's last block. When the head cache reads Linea's next block the frontier jumps by the whole gap at once, and
// every other chain reads the gap behind until Ponder catches up (8-14 s live, 12-28 s -next). The R-S232-6 grace
// cannot cover them: their own heads advance at every refresh, so their index is always behind their pre-advance head.
// holdGate() keeps the strict rule above and adds one way to be current, for a chain the strict rule calls behind by
// frontier lag (never a stall, a missing checkpoint or an unread head). It needs all three of:
//   (a) HELD POSITION: the chain's indexed block is within the tolerance of the HELD FRONTIER, the frontier at the last
//       evaluation where every chain was current. A hold starts only if that evaluation is at most the grace old, so
//       a caller that evaluates rarely gets the strict rule (the S246 lesson).
//   (b) THE INDEX MOVES: within the grace of the hold's start, or, after it, the index's furthest indexed timestamp has
//       gained at least the wall time elapsed since the hold began, less the grace: catching up at 1x or better. A
//       stopped index fails here once the grace is spent.
//   (c) NOT LEFT BEHIND: no other chain's indexed block is more than the tolerance past this chain's NEXT BLOCK, and,
//       once the grace since the hold began is spent, if this chain's own index has not moved since then, no other
//       chain's indexed block is strictly past its next block. Omnichain ordering indexes a block before any
//       later-timestamped block of any chain, so a chain the others have passed is stuck; a chain the others have only
//       reached (at or before its next block's timestamp) may be waiting for them, as Linea does after every gap, and
//       stays held (S248 option QN).
//   NEXT BLOCK: the chain's true block indexed+1, read with eth_getBlockByNumber and cached per block (nextBlockCache).
//       Not the earliest head the 10 s cache happened to see: two blocks inside one refresh hide the first (S248: Linea
//       32837853 at 04:03:13 and 32837854 at 04:03:17 on 2026-12-08, the others at exactly 04:03:17). If that read
//       fails or times out the chain is not rescued: the strict rule's answer stands (toward 503, never toward a hidden
//       stall).
// The tolerance and the grace are the values above, unchanged. BOUND (S248, measured): from the strict rule's SUSTAINED
// 503 (the last 200->503 edge before it stays 503), a stopped index reads 503 under holdGate at most +25 s later in
// the replay of every captured window (docs/measurements/s247-head-gate-replay.mjs, exact block timestamps; worst +25 s
// at 5 s sampling, about the grace plus one refresh tick plus one sample). The strict rule's FIRST 503 is not the
// reference: its own R-S232-6 grace can read 200 between its first 503 and its sustained one, and each such 200 ends
// the hold. Open row, not fixed here (live today, old and new rule alike): right after a head advance, the R-S232-6
// grace calls a FROZEN chain current while its index sits exactly on the pre-advance head (2026-12-08 01:28:00, one
// sample); at that instant nothing the gate reads tells it from a batch that has not yet logged the block.
// Lag is measured in chain time, so a per-chain block time is never assumed (Base's is 0.2 s, not 2 s: S213 A1).
// A bounded index (READER_END_BLOCK, the tests' fixed windows) is current once it has indexed its end block: its
// target is that block, not the chain head, and no head is read for it. The hosted reader sets no end block.

/** Largest frontier-to-indexed lag, in seconds of chain time, at which a chain counts as current. */
export const HEAD_TOLERANCE_SECONDS = 15;
/** A chain head whose block timestamp is older than this at read time is a stalled leg: never current. */
export const HEAD_STALL_SECONDS = 300;
/** After a chain's cached head number advances, the frontier-lag failure is withheld this long: one 2 s indexer poll
 * plus the 10 s head refresh (R-S232-6). Only for a chain whose index had reached the pre-advance head. */
export const HEAD_ADVANCE_GRACE_SECONDS = 12;
/** A chain's cached head is read again no sooner than this. */
export const HEAD_REFRESH_MS = 10_000;
/** After a failed refresh, a head read up to this long ago is still used (carried forward). */
export const HEAD_STALE_MS = 60_000;

export type HeadBlock = { number: bigint; timestamp: bigint };
export type IndexedBlock = { number: number; timestamp: number };
/** `advance`: the last observed advance of the head number: the number before it, and the time since it was seen. */
export type CachedHead = { block: HeadBlock; sinceReadMs: number; advance?: { fromNumber: bigint; sinceMs: number } };

export type ChainLag =
  | { chain: string; current: true; lagSeconds: number; heldFrontier?: number }
  | { chain: string; current: false; lagSeconds: number | null; reason: string };

/**
 * One chain's input to the frontier gate: its indexed block (Ponder /status), its cached head and, for holdGate, its
 * true next block (indexed + 1): undefined when not read, null when the read failed. Only holdGate reads `next`.
 */
export type ChainHead = { chain: string; indexed: IndexedBlock | undefined; head: CachedHead | null; next?: HeadBlock | null };

/** A cached head's timestamp carried forward by its age, in seconds. */
const carried = (h: CachedHead) => Number(h.block.timestamp) + Math.max(0, h.sinceReadMs) / 1000;

/**
 * The omnichain frontier: the minimum, across the chains whose head was read, of each head's timestamp carried
 * forward by its age. Null when no head was read.
 */
export function omnichainFrontier(chains: ChainHead[]): number | null {
  const ts = chains.flatMap((c) => (c.head ? [carried(c.head)] : []));
  return ts.length ? Math.min(...ts) : null;
}

/**
 * Every chain's comparison against the omnichain frontier (R-S232-2). `nowMs` is the wall clock, used only by the
 * stall detector. `lagSeconds` is the frontier minus the indexed block's timestamp (never below 0).
 */
export function frontierLags(
  chains: ChainHead[],
  nowMs: number,
  tolerance = HEAD_TOLERANCE_SECONDS,
  stallSeconds = HEAD_STALL_SECONDS,
  graceSeconds = HEAD_ADVANCE_GRACE_SECONDS,
): ChainLag[] {
  const frontier = omnichainFrontier(chains);
  return chains.map(({ chain, indexed, head }): ChainLag => {
    if (!indexed) return { chain, current: false, lagSeconds: null, reason: "no checkpoint for this chain" };
    if (!head || frontier === null) return { chain, current: false, lagSeconds: null, reason: "chain head not read" };
    const headAge = Math.round((nowMs / 1000 - Number(head.block.timestamp)) * 10) / 10;
    if (headAge > stallSeconds) {
      return { chain, current: false, lagSeconds: null, reason: `chain head ${head.block.number} is ${headAge} s old (stall limit ${stallSeconds} s)` };
    }
    const lag = Math.max(0, Math.round((frontier - indexed.timestamp) * 10) / 10);
    if (indexed.number >= Number(head.block.number) || lag <= tolerance) return { chain, current: true, lagSeconds: lag };
    // R-S232-6: a just-observed head advance, with the index at the head seen before it.
    const a = head.advance;
    if (a && a.sinceMs <= graceSeconds * 1000 && indexed.number >= Number(a.fromNumber)) return { chain, current: true, lagSeconds: lag };
    return { chain, current: false, lagSeconds: lag, reason: `indexed block ${indexed.number} is ${lag} s behind the omnichain frontier (tolerance ${tolerance} s)` };
  });
}

/**
 * The held-position gate (S247 option 1, header above): frontierLags plus rules (a)-(c) for a chain behind by frontier
 * lag. Stateful: call evaluate() at every gate read and on the background tick, with the clock `nowMs`.
 */
export function holdGate(tolerance = HEAD_TOLERANCE_SECONDS, graceSeconds = HEAD_ADVANCE_GRACE_SECONDS, stallSeconds = HEAD_STALL_SECONDS) {
  let good: { frontier: number; atMs: number } | undefined;
  let hold: { atMs: number; held: number; checkpoint: number; at: Map<string, number> } | undefined;
  const furthest = (chains: ChainHead[]) => Math.max(...chains.flatMap((c) => (c.indexed ? [c.indexed.timestamp] : [])));

  return {
    evaluate(chains: ChainHead[], nowMs: number): ChainLag[] {
      const strict = frontierLags(chains, nowMs, tolerance, stallSeconds, graceSeconds);
      const frontier = omnichainFrontier(chains);
      if (strict.every((l) => l.current) && frontier !== null) {
        good = { frontier, atMs: nowMs };
        hold = undefined;
        return strict;
      }
      if (!hold) {
        // (a) The hold's anchor must be recent; otherwise there is no held position, only the strict rule.
        if (!good || nowMs - good.atMs > graceSeconds * 1000) return strict;
        hold = { atMs: nowMs, held: good.frontier, checkpoint: furthest(chains), at: new Map(chains.flatMap((c) => (c.indexed ? [[c.chain, c.indexed.number] as const] : []))) };
      }
      const h = hold;
      const elapsed = (nowMs - h.atMs) / 1000;
      const moving = elapsed <= graceSeconds || furthest(chains) - h.checkpoint >= elapsed - graceSeconds; // (b)
      return strict.map((l, i): ChainLag => {
        // Only a frontier-lag failure (numeric lag) is reconsidered: a stall, a missing checkpoint or head never is.
        if (l.current || l.lagSeconds === null || !moving) return l;
        const c = chains[i]!;
        const idx = c.indexed!;
        if (h.held - idx.timestamp > tolerance) return l; // (a)
        if (!c.next || Number(c.next.number) !== idx.number + 1) return l; // next block unread or failed: strict stands
        const next = Number(c.next.timestamp);
        const others = chains.filter((o, j) => j !== i && o.indexed).map((o) => o.indexed!.timestamp);
        const passed = others.length ? Math.max(...others) : -Infinity;
        if (passed > next + tolerance) return l; // (c)
        const ownMoved = idx.number > (h.at.get(c.chain) ?? Infinity);
        if (elapsed > graceSeconds && !ownMoved && passed > next) return l; // (c), per chain (S248 QN)
        return { chain: l.chain, current: true, lagSeconds: l.lagSeconds, heldFrontier: h.held };
      });
    },
  };
}

/** A bounded index's chain: current once its indexed block has reached `endBlock`. */
export function boundedLag(chain: string, indexed: IndexedBlock | undefined, endBlock: number): ChainLag {
  if (!indexed) return { chain, current: false, lagSeconds: null, reason: "no checkpoint for this chain" };
  if (indexed.number >= endBlock) return { chain, current: true, lagSeconds: 0 };
  return { chain, current: false, lagSeconds: null, reason: `indexed block ${indexed.number} is below the end block ${endBlock}` };
}

/** READER_END_BLOCK as ponder.config.ts reads it: undefined when unset or empty. */
export function endBlockOf(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const v = env.READER_END_BLOCK;
  return v === undefined || v === "" ? undefined : Number(v);
}

type Entry = { block: HeadBlock; readAt: number; advance?: { fromNumber: bigint; at: number } } | null;

/**
 * Per-chain cached heads. `read(chain)` is the RPC call; `now` the clock (tests). `head(chain)` returns the cached
 * head with its age and its last observed number advance (R-S232-6; none before a second read, none from a pre-advance
 * read older than HEAD_ADVANCE_GRACE_SECONDS, S246), refreshing it first when it is older than HEAD_REFRESH_MS; concurrent callers share one refresh.
 */
export function headCache(read: (chain: string) => Promise<HeadBlock>, now: () => number = Date.now, opts: { refreshMs?: number; staleMs?: number; onError?: (chain: string, e: unknown) => void } = {}) {
  const refreshMs = opts.refreshMs ?? HEAD_REFRESH_MS;
  const staleMs = opts.staleMs ?? HEAD_STALE_MS;
  const entries = new Map<string, Entry>();
  const attempted = new Map<string, number>();
  const inflight = new Map<string, Promise<void>>();

  const refresh = (chain: string): Promise<void> => {
    let p = inflight.get(chain);
    if (!p) {
      attempted.set(chain, now());
      p = read(chain)
        .then((block) => {
          const prev = entries.get(chain);
          // S246: a rise counts as an advance only from a recent pre-advance head; from a stale one, no advance at all.
          let advance = prev?.advance;
          if (prev && block.number > prev.block.number) {
            advance = now() - prev.readAt <= HEAD_ADVANCE_GRACE_SECONDS * 1000 ? { fromNumber: prev.block.number, at: now() } : undefined;
          }
          entries.set(chain, { block, readAt: now(), ...(advance ? { advance } : {}) });
        })
        .catch((e) => opts.onError?.(chain, e))
        .finally(() => inflight.delete(chain));
      inflight.set(chain, p);
    }
    return p;
  };

  return {
    async head(chain: string): Promise<CachedHead | null> {
      const last = attempted.get(chain);
      if (last === undefined || now() - last >= refreshMs) await refresh(chain);
      else if (inflight.has(chain)) await inflight.get(chain);
      const e = entries.get(chain);
      if (!e) return null;
      const age = now() - e.readAt;
      if (age > Math.max(staleMs, refreshMs)) return null;
      return { block: e.block, sinceReadMs: age, ...(e.advance ? { advance: { fromNumber: e.advance.fromNumber, sinceMs: now() - e.advance.at } } : {}) };
    },
    /**
     * S246 background refresh: read every chain's head now and then every `refreshMs`, whoever calls head() and however
     * often, so each advance is measured from a head at most one refresh old. One read in flight per chain (shared
     * with head()); failures go to onError as before. The timer is unref'd. Returns the stop function.
     */
    start(chains: string[]): () => void {
      const tick = () => {
        for (const c of chains) void refresh(c);
      };
      tick();
      const timer = setInterval(tick, refreshMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}

/** How long one next-block read may take before holdGate treats it as failed (strict answer, S248 QN). */
export const NEXT_BLOCK_TIMEOUT_MS = 2_000;
/** Next blocks kept per chain: a hold needs one per held chain, and an indexed block number repeats across reads. */
const NEXT_BLOCKS_KEPT = 16;

/**
 * holdGate's NEXT BLOCK (S248 QN): the block `number` of `chain`, read once and kept (a block's timestamp never
 * changes), one read in flight per block. `get` resolves null when the read fails or exceeds `timeoutMs`; a failure is
 * not kept, so the next evaluation reads again.
 */
export function nextBlockCache(read: (chain: string, number: bigint) => Promise<HeadBlock>, opts: { timeoutMs?: number; onError?: (chain: string, e: unknown) => void } = {}) {
  const timeoutMs = opts.timeoutMs ?? NEXT_BLOCK_TIMEOUT_MS;
  const kept = new Map<string, Map<bigint, HeadBlock>>();
  const inflight = new Map<string, Promise<HeadBlock | null>>();
  return {
    get(chain: string, number: bigint): Promise<HeadBlock | null> {
      const hit = kept.get(chain)?.get(number);
      if (hit) return Promise.resolve(hit);
      const key = `${chain}:${number}`;
      let p = inflight.get(key);
      if (!p) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`next block read over ${timeoutMs} ms`)), timeoutMs);
        });
        p = Promise.race([read(chain, number), timeout])
          .then((b) => {
            const m = kept.get(chain) ?? new Map<bigint, HeadBlock>();
            m.set(number, b);
            while (m.size > NEXT_BLOCKS_KEPT) m.delete(m.keys().next().value as bigint);
            kept.set(chain, m);
            return b;
          })
          .catch((e) => {
            opts.onError?.(chain, e);
            return null;
          })
          .finally(() => {
            clearTimeout(timer);
            inflight.delete(key);
          });
        inflight.set(key, p);
      }
      return p;
    },
  };
}

/** The /ready/head gate's three 503 causes (S243 ruling 4). */
export type HeadGateCause = "ponder-not-ready" | "indexed-head-unreadable" | "frontier-lag";

/**
 * S243 ruling 4 (report-only): the one log line a /ready/head 503 writes, naming WHICH cause fired. The front maps
 * every 503 to {"ready":false} and the body names no cause, so a flap is attributable only from this line. The
 * answer itself is unchanged; tolerance tuning is a separate ruling made with this data.
 */
export function headGateCauseLine(cause: HeadGateCause, detail: string): string {
  return `ready/head 503 cause=${cause} ${detail.replace(/https?:\/\/\S+/g, "[url]")}`;
}
