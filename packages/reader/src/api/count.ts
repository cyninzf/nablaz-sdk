// GET /count (S236): how many items the record holds, served as two populations, each named as what it is.
//
// live  — the feed items (src/api/feed.ts kinds: account, grant, payment) counted by this process, by kind and per
//         chain, through a SETTLED cutoff: every item whose block timestamp is before it. The cutoff is the earliest
//         chain's indexed block timestamp (Ponder's checkpoint, the source of GET /status) minus
//         HISTORY_SETTLED_SECONDS (3600 s, 20x Ponder's reorg window: src/api/feed.ts), so nothing counted can be
//         reverted and nothing can later land below it. The body states the cutoff and its UTC time.
// dated — the committed S233 measurement (docs/measurements/s233-record-size.md), served verbatim with its own date.
//         `facts` is all 18 onchain tables; it is NOT live and is updated only when that measurement re-runs.
//
// Cost (R-S233-1 growth clause: flat per view). A request reads memory only and issues no statement. The counting runs
// in the background, on GET /feed's four tables, through their *_feed index (block_timestamp, chain_id, block_number,
// log_index), always as a RANGE on its leading column (block_timestamp), never one statement over a whole table:
//   - Baseline (warming): from the oldest item to the cutoff in chunks of COUNT_CHUNK_SECONDS of chain time
//     (one day: at most ~35k feed items at the S233 peak rate), one chunk per step, one table at a time; a failed chunk
//     halves the span (down to COUNT_MIN_CHUNK_SECONDS) and is retried, so no statement nears the read-only pool's
//     30 s statement_timeout by design. Until the baseline reaches the cutoff the answer is `ready: false` with its
//     progress marked partial, and no count: a number is served only once every chunk up to its cutoff is counted.
//   - Then every COUNT_REFRESH_MS: the newly settled range [previous cutoff, new cutoff), about a minute of chain
//     time, the same range count. The cost follows the rate of new items, not the size of the record.
//   - Ponder not ready (is_ready = 0), or any *_feed index absent (crash recovery drops and rebuilds them): no count
//     statement is issued, so a count is never a sequential scan.
//   - In memory only: a restart re-warms from the oldest item, the same way. It never touches GET /ready.
// Chunks are ranges of chain TIME, all chains together, grouped by chain: the *_feed index leads with block_timestamp,
// so a per-chain block-number range could not be an index range scan.
// In src/api/, which Ponder leaves out of the build id.

import { PERMISSION_FEED_KIND, type FeedKind } from "./feed";
import { HISTORY_SETTLED_SECONDS } from "./feed";
import { utcOf } from "./utc";

/** GET /feed's tables, as their SQL names; `record_entries` carries only the FEED_RECORD_KINDS entries. */
export const COUNT_TABLES = ["record_entries", "external_permissions", "vault_payments", "external_payments"] as const;
export type CountTable = (typeof COUNT_TABLES)[number];

/** Chain time per baseline chunk. One day: ~35k feed items at most at the S233 peak (Sept 2026, 1.05M a month). */
export const COUNT_CHUNK_SECONDS = 86_400n;
/** A failed chunk halves the span, never below this. */
export const COUNT_MIN_CHUNK_SECONDS = 60n;
/** Pause between two chunks while there is range left to count. */
export const COUNT_CHUNK_GAP_MS = 100;
/** Pause after a failure, or while Ponder is not ready or has no checkpoint. */
export const COUNT_RETRY_MS = 5_000;
/** Once counted to the cutoff: how often the cutoff is read again and the newly settled range counted. */
export const COUNT_REFRESH_MS = 60_000;
/** Cache headers on a counted answer: the figure changes at most once per refresh, and the body dates it. */
export const COUNT_CACHE_CONTROL = "public, max-age=60";
/** On the warming answer: no cache may hold it past the warm-up. */
export const COUNT_WARMING_CACHE_CONTROL = "no-store";

/**
 * The committed S233 measurement (docs/measurements/s233-record-size.md, "Totals"; its snapshot time). Served verbatim.
 * Update only when that measurement re-runs, in the same commit as the .md.
 */
export const DATED_COUNT = {
  facts: 16_505_801,
  feedItems: 8_057_797,
  asOf: "2026-11-26T21:53:50Z",
  source: "docs/measurements/s233-record-size.md",
} as const;

const KINDS: readonly FeedKind[] = ["account", "grant", "payment", "grant-seen-at-use", "revocation"];
const TABLE_KIND: Record<Exclude<CountTable, "record_entries" | "external_permissions">, FeedKind> = {
  vault_payments: "payment",
  external_payments: "payment",
};
/** record_entries kind_name → feed kind (FEED_RECORD_KINDS, src/api/feed.ts). */
const RECORD_KIND: Record<string, FeedKind> = { ACCOUNT_OPENED: "account", GRANT_SET: "grant" };

// ── SQL: schema-qualified (as db-watchdog.ts), every value an integer this module made, never caller input ──

const q = (schema: string) => `"${schema.replace(/"/g, '""')}"`;
const ts = (t: bigint) => `${BigInt(t).toString()}::numeric(78)`;

/**
 * The record_entries rows /count counts: the feed's kinds, never an entry the reader ignored (S248 CTO ruling 3 on #65:
 * a v1/V2 authority entry after the account's hand-off to NablaRecordV3, record_entries.authority_ignored).
 */
export const RECORD_FILTER = "kind_name in ('ACCOUNT_OPENED','GRANT_SET') and not authority_ignored";

/** Items of `table` with from <= block_timestamp < to, per chain (and per kind_name on record_entries). */
export function countSql(schema: string, table: CountTable, from: bigint, to: bigint): string {
  const range = `block_timestamp >= ${ts(from)} and block_timestamp < ${ts(to)}`;
  if (table === "record_entries")
    return `select chain_id, kind_name as k, count(*)::bigint as n from ${q(schema)}.record_entries where ${range} and ${RECORD_FILTER} group by chain_id, kind_name`;
  // S251: a permission's feed kind is the log that first named it (PERMISSION_FEED_KIND).
  if (table === "external_permissions")
    return `select chain_id, first_seen as k, count(*)::bigint as n from ${q(schema)}.external_permissions where ${range} group by chain_id, first_seen`;
  return `select chain_id, count(*)::bigint as n from ${q(schema)}.${table} where ${range} group by chain_id`;
}
/** The oldest item's block timestamp (one probe of the index's first entry), null on an empty table. */
export const firstSql = (schema: string, table: CountTable) =>
  `select min(block_timestamp)::text as t from ${q(schema)}.${table}${table === "record_entries" ? ` where ${RECORD_FILTER}` : ""}`;
/**
 * Ponder's is_ready (what its own GET /ready reads) AND the number of the four *_feed indexes present. Both gate every
 * step: crash recovery drops and rebuilds every index (runbook, Resuming a schema), and a range count without its
 * index would be a sequential scan, so no count runs unless r = 1 and ix = 4.
 */
export const readySql = (schema: string) =>
  `select (select (value->>'is_ready')::int from ${q(schema)}._ponder_meta where key = 'app') as r, ` +
  `(select count(*)::int from pg_indexes where schemaname = '${schema.replace(/'/g, "''")}' and indexname in (${COUNT_TABLES.map((t) => `'${t}_feed'`).join(",")})) as ix`;
/** readySql's row: ready to count. */
export const readyOf = (row: { r?: unknown; ix?: unknown } | undefined) => Number(row?.r) === 1 && Number(row?.ix) === COUNT_TABLES.length;
/** Each chain's latest checkpoint (what Ponder's GET /status decodes). */
export const checkpointSql = (schema: string) => `select chain_id::bigint as chain_id, latest_checkpoint from ${q(schema)}._ponder_checkpoint`;

/** A Ponder checkpoint's block timestamp: its first 10 digits (ponder/src/utils/checkpoint.ts). */
export const checkpointTimestamp = (checkpoint: string) => BigInt(checkpoint.slice(0, 10));

/**
 * The settled cutoff: the earliest enabled chain's indexed block timestamp minus HISTORY_SETTLED_SECONDS. Null when
 * any enabled chain has no checkpoint yet.
 */
export function settledCutoff(checkpoints: { chainId: number; latestCheckpoint: string }[], chainIds: number[]): bigint | null {
  const byChain = new Map(checkpoints.map((c) => [Number(c.chainId), checkpointTimestamp(c.latestCheckpoint)]));
  if (!chainIds.length || chainIds.some((id) => !byChain.has(id))) return null;
  const frontier = chainIds.map((id) => byChain.get(id)!).reduce((a, b) => (b < a ? b : a));
  return frontier - BigInt(HISTORY_SETTLED_SECONDS);
}

/** One count row, as countSql returns it. */
export type CountRow = { chain_id: unknown; k?: unknown; n: unknown };

/** Feed kind of a count row of `table`; null for a record_entries kind the feed does not carry. */
export function kindOf(table: CountTable, row: CountRow): FeedKind | null {
  if (table === "record_entries") return RECORD_KIND[String(row.k)] ?? null;
  if (table === "external_permissions") return PERMISSION_FEED_KIND[String(row.k)] ?? null;
  return TABLE_KIND[table];
}

// ── The counter ──

export type CountDeps = {
  /** readyOf(readySql): Ponder's is_ready is 1 and the four *_feed indexes exist. */
  ready(): Promise<boolean>;
  /** settledCutoff over the enabled chains; null when not yet determinable. */
  cutoff(): Promise<bigint | null>;
  /** firstSql's answer. */
  first(table: CountTable): Promise<bigint | null>;
  /** countSql's rows. */
  count(table: CountTable, from: bigint, to: bigint): Promise<CountRow[]>;
  chainIds: number[];
  now?: () => number;
  log?: (m: string) => void;
};

type Tally = Map<number, Record<FeedKind, number>>;
const zero = (): Record<FeedKind, number> => ({ account: 0, grant: 0, payment: 0, "grant-seen-at-use": 0, revocation: 0 });

export type LiveCount =
  | {
      ready: true;
      feedItems: { total: number; byKind: Record<FeedKind, number>; byChain: Record<string, { total: number; byKind: Record<FeedKind, number> }> };
      asOf: { cutoff: string; cutoffUtc: string | null; settledSeconds: number };
      countedAt: string;
      refreshSeconds: number;
    }
  | {
      ready: false;
      progress: { partial: true; from: string | null; countedThrough: string | null; countedThroughUtc: string | null; cutoff: string | null; cutoffUtc: string | null; fraction: number };
    };

export function liveCounter(deps: CountDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console.error;
  const tally: Tally = new Map(deps.chainIds.map((id) => [id, zero()]));
  let start: bigint | null = null; // the oldest item's timestamp (the baseline's first chunk)
  let through: bigint | null = null; // every item before this is counted
  let target: bigint | null = null; // the cutoff being counted to
  let warm = false; // the baseline reached its cutoff once
  let countedAtMs = 0;
  let span = COUNT_CHUNK_SECONDS;

  /** One unit of work; resolves to the pause before the next. Never throws. */
  async function step(): Promise<number> {
    try {
      if (!(await deps.ready())) return COUNT_RETRY_MS;
      if (through === null) {
        const c = await deps.cutoff();
        if (c === null) return COUNT_RETRY_MS;
        let f: bigint | null = null;
        for (const t of COUNT_TABLES) {
          const x = await deps.first(t);
          if (x !== null && (f === null || x < f)) f = x;
        }
        target = c;
        start = through = f === null || f > c ? c : f;
        if (through >= target) return reached();
        return COUNT_CHUNK_GAP_MS;
      }
      if (through >= target!) {
        if (!warm) return reached();
        const c = await deps.cutoff();
        if (c === null || c <= target!) return COUNT_REFRESH_MS;
        target = c;
      }
      const to = through + span < target! ? through + span : target!;
      const rows: [CountTable, CountRow[]][] = [];
      try {
        for (const t of COUNT_TABLES) rows.push([t, await deps.count(t, through, to)]);
      } catch (e) {
        if (poolEnded(e)) return stopped();
        span = span / 2n < COUNT_MIN_CHUNK_SECONDS ? COUNT_MIN_CHUNK_SECONDS : span / 2n;
        log(`count: chunk [${through}, ${to}) failed, span now ${span} s: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        return COUNT_RETRY_MS;
      }
      // All four tables counted for [through, to): only now does the tally move, so it is always exact through `through`.
      for (const [t, rs] of rows)
        for (const r of rs) {
          const kind = kindOf(t, r);
          const by = tally.get(Number(r.chain_id));
          if (kind && by) by[kind] += Number(r.n);
          else if (kind) log(`count: ${t} has items on chain ${String(r.chain_id)}, which is not enabled; not counted`);
        }
      through = to;
      if (warm) countedAtMs = now(); // a catch-up chunk after the baseline: what is served moved now
      span = span * 2n > COUNT_CHUNK_SECONDS ? COUNT_CHUNK_SECONDS : span * 2n;
      if (through >= target!) return reached();
      return COUNT_CHUNK_GAP_MS;
    } catch (e) {
      if (poolEnded(e)) return stopped();
      log(`count: step failed: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
      return COUNT_RETRY_MS;
    }
  }

  function stopped(): number {
    log("count: stopped, the database pool has ended (the reader is shutting down)");
    return COUNT_STOPPED;
  }

  function reached(): number {
    warm = true;
    countedAtMs = now();
    return COUNT_REFRESH_MS;
  }

  /** The live population as served: counted through `through`, or the warming state with no number. */
  function snapshot(): LiveCount {
    if (!warm || through === null) {
      const fraction = start !== null && through !== null && target !== null && target > start ? Number(through - start) / Number(target - start) : 0;
      return {
        ready: false,
        progress: {
          partial: true,
          from: start?.toString() ?? null,
          countedThrough: through?.toString() ?? null,
          countedThroughUtc: through === null ? null : utcOf(through),
          cutoff: target?.toString() ?? null,
          cutoffUtc: target === null ? null : utcOf(target),
          fraction: Math.floor(fraction * 1000) / 1000,
        },
      };
    }
    const byKind = zero();
    const byChain: Record<string, { total: number; byKind: Record<FeedKind, number> }> = {};
    for (const id of deps.chainIds) {
      const k = tally.get(id)!;
      byChain[String(id)] = { total: KINDS.reduce((a, x) => a + k[x], 0), byKind: { ...k } };
      for (const x of KINDS) byKind[x] += k[x];
    }
    return {
      ready: true,
      feedItems: { total: KINDS.reduce((a, x) => a + byKind[x], 0), byKind, byChain },
      asOf: { cutoff: through.toString(), cutoffUtc: utcOf(through), settledSeconds: HISTORY_SETTLED_SECONDS },
      countedAt: utcOf(Math.floor(countedAtMs / 1000))!,
      refreshSeconds: COUNT_REFRESH_MS / 1000,
    };
  }

  return { step, snapshot };
}

/** The GET /count body and its cache-control. */
export function countBody(live: LiveCount): { body: { live: LiveCount; dated: typeof DATED_COUNT }; cacheControl: string } {
  return { body: { live, dated: DATED_COUNT }, cacheControl: live.ready ? COUNT_CACHE_CONTROL : COUNT_WARMING_CACHE_CONTROL };
}

/** Runs `step` forever, each next step after the pause the last one asked for. Timers are unref'd. */
/**
 * S259 (CTO ruling 5): what step() returns once the database pool has ended, which Ponder does on shutdown. The loop
 * stops there instead of retrying every COUNT_RETRY_MS against a closed pool until the process exits ("count: step
 * failed: Cannot use a pool after calling end on the pool", V3, 2026-12-19 00:08:25Z).
 */
export const COUNT_STOPPED = -1;
/** node-postgres's error once Pool.end() has been called (pg-pool). */
export const poolEnded = (e: unknown) => /Cannot use a pool after calling end on the pool/.test(String((e as Error)?.message ?? e));

export function runCounter(step: () => Promise<number>, setTimer: (f: () => void, ms: number) => void = (f, ms) => setTimeout(f, ms).unref()) {
  const loop = () => void step().then((ms) => (ms === COUNT_STOPPED ? undefined : setTimer(loop, ms)));
  setTimer(loop, 0);
}
