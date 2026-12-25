// GET /count (S236, src/api/count.ts): the live feed-item count is exact through a settled cutoff, built from bounded
// range chunks, never served while warming, and the dated population is the committed S233 measurement verbatim.

import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { encodeCheckpoint } from "ponder";
import { describe, expect, it } from "vitest";
import {
  COUNT_CACHE_CONTROL,
  COUNT_CHUNK_GAP_MS,
  COUNT_CHUNK_SECONDS,
  COUNT_MIN_CHUNK_SECONDS,
  COUNT_REFRESH_MS,
  COUNT_RETRY_MS,
  COUNT_STOPPED,
  COUNT_TABLES,
  COUNT_WARMING_CACHE_CONTROL,
  DATED_COUNT,
  checkpointSql,
  checkpointTimestamp,
  countBody,
  countSql,
  firstSql,
  liveCounter,
  readyOf,
  readySql,
  runCounter,
  settledCutoff,
  type CountDeps,
  type CountTable,
} from "../../src/api/count.ts";
import { HISTORY_SETTLED_SECONDS } from "../../src/api/feed.ts";

const DAY = 86_400n;
/** kindName: record_entries' kind_name, or external_permissions' first_seen (S251). */
type Item = { table: CountTable; chainId: number; ts: bigint; kindName?: string };

/** The feed kind of an item as the feed defines it (src/api/feed.ts), or null when the feed does not carry it. */
const feedKind = (i: Item) =>
  i.table === "record_entries"
    ? ({ ACCOUNT_OPENED: "account", GRANT_SET: "grant" } as Record<string, string>)[i.kindName!] ?? null
    : i.table === "external_permissions"
      ? ({ approval: "grant", use: "grant-seen-at-use", redemption: "grant-seen-at-use", revocation: "revocation" } as Record<string, string>)[i.kindName!]!
      : "payment";
const ZERO_KINDS = { account: 0, grant: 0, payment: 0, "grant-seen-at-use": 0, revocation: 0 };

/** The naive answer: every feed item before the cutoff, by chain and kind. */
function naive(items: Item[], cutoff: bigint, chains: number[]) {
  const byChain: Record<string, Record<string, number>> = Object.fromEntries(chains.map((c) => [String(c), { ...ZERO_KINDS }]));
  for (const i of items) {
    const k = feedKind(i);
    if (k && i.ts < cutoff && byChain[String(i.chainId)]) byChain[String(i.chainId)]![k]!++;
  }
  return byChain;
}

/** Fake deps over an in-memory record; every call is logged so tests can see which statements ran. */
function rig(items: Item[], o: { chains?: number[]; indexed?: Record<number, bigint>; ready?: boolean } = {}) {
  const chains = o.chains ?? [8453, 42161];
  const state = { items, indexed: o.indexed ?? Object.fromEntries(chains.map((c) => [c, 2_000_000_000n])), ready: o.ready ?? true, fail: null as null | ((t: CountTable, from: bigint, to: bigint) => boolean) };
  const calls: string[] = [];
  const ranges: [CountTable, bigint, bigint][] = [];
  const logs: string[] = [];
  let now = 1_800_000_000_000;
  const deps: CountDeps = {
    chainIds: chains,
    now: () => now,
    log: (m) => logs.push(m),
    ready: async () => (calls.push("ready"), state.ready),
    cutoff: async () => {
      calls.push("cutoff");
      return settledCutoff(
        Object.entries(state.indexed).map(([id, t]) => ({ chainId: Number(id), latestCheckpoint: encodeCheckpoint({ blockTimestamp: t, chainId: BigInt(id), blockNumber: 1n, transactionIndex: 0n, eventType: 5, eventIndex: 0n }) })),
        chains,
      );
    },
    first: async (t) => {
      calls.push(`first ${t}`);
      const ts = state.items.filter((i) => i.table === t && (t !== "record_entries" || feedKind(i))).map((i) => i.ts);
      return ts.length ? ts.reduce((a, b) => (b < a ? b : a)) : null;
    },
    count: async (t, from, to) => {
      calls.push(`count ${t}`);
      ranges.push([t, from, to]);
      if (state.fail?.(t, from, to)) throw new Error("canceling statement due to statement timeout");
      const groups = new Map<string, { chain_id: number; k?: string; n: number }>();
      for (const i of state.items) {
        if (i.table !== t || i.ts < from || i.ts >= to) continue;
        if (t === "record_entries" && !feedKind(i)) continue;
        const key = `${i.chainId}:${i.kindName ?? ""}`;
        const g = groups.get(key) ?? { chain_id: i.chainId, ...(t === "record_entries" || t === "external_permissions" ? { k: i.kindName } : {}), n: 0 };
        g.n++;
        groups.set(key, g);
      }
      return [...groups.values()].map((g) => ({ ...g, n: String(g.n) })); // count(*)::bigint arrives as a string
    },
  };
  const counter = liveCounter(deps);
  /** Steps until the counter asks for a refresh pause (warm), at most `max` steps. */
  const settle = async (max = 10_000) => {
    for (let i = 0; i < max; i++) if ((await counter.step()) === COUNT_REFRESH_MS && counter.snapshot().ready) return i + 1;
    throw new Error("did not settle");
  };
  return { counter, state, calls, ranges, logs, settle, chains, tick: (ms: number) => (now += ms) };
}

/** A spread record: items across ~40 days on two chains, every table, record kinds the feed does and does not carry. */
function record(): Item[] {
  const base = 1_990_000_000n - 40n * DAY;
  const out: Item[] = [];
  for (let d = 0n; d < 40n; d++) {
    for (let h = 0n; h < 24n; h += 5n) {
      const ts = base + d * DAY + h * 3600n;
      out.push({ table: "external_payments", chainId: 8453, ts }, { table: "external_payments", chainId: 42161, ts: ts + 7n });
      // S251: a permission's kind is the log that first named it; only an approval is a grant.
      if (h % 2n === 0n) out.push({ table: "external_permissions", chainId: 8453, ts: ts + 1n, kindName: (["approval", "use", "redemption", "revocation"] as const)[Number(d % 4n)] });
      if (d % 9n === 0n) out.push({ table: "vault_payments", chainId: 42161, ts: ts + 2n });
    }
  }
  out.push(
    { table: "record_entries", chainId: 42161, ts: base + 3n * DAY, kindName: "ACCOUNT_OPENED" },
    { table: "record_entries", chainId: 42161, ts: base + 3n * DAY + 5n, kindName: "GRANT_SET" },
    { table: "record_entries", chainId: 42161, ts: base + 4n * DAY, kindName: "PAY" }, // not a feed kind
    { table: "record_entries", chainId: 42161, ts: base + 5n * DAY, kindName: "CONTROLLER_ROTATED" },
  );
  return out;
}

const liveOf = (r: ReturnType<typeof rig>) => {
  const s = r.counter.snapshot();
  if (!s.ready) throw new Error("not ready");
  return s;
};
const byChainCounts = (s: ReturnType<typeof liveOf>) => Object.fromEntries(Object.entries(s.feedItems.byChain).map(([c, v]) => [c, v.byKind]));

describe("settled cutoff", () => {
  it("is the earliest enabled chain's checkpoint timestamp minus HISTORY_SETTLED_SECONDS", () => {
    const cp = (chainId: number, t: bigint) => ({ chainId, latestCheckpoint: encodeCheckpoint({ blockTimestamp: t, chainId: BigInt(chainId), blockNumber: 99n, transactionIndex: 3n, eventType: 5, eventIndex: 7n }) });
    expect(HISTORY_SETTLED_SECONDS).toBe(3600);
    expect(settledCutoff([cp(8453, 1_800_000_100n), cp(59144, 1_800_000_000n), cp(42161, 1_800_000_050n)], [8453, 59144, 42161])).toBe(1_800_000_000n - 3600n);
    // A chain not enabled does not hold the cutoff back; an enabled chain without a checkpoint makes it undeterminable.
    expect(settledCutoff([cp(8453, 1_800_000_100n), cp(1, 1n)], [8453])).toBe(1_800_000_100n - 3600n);
    expect(settledCutoff([cp(8453, 1_800_000_100n)], [8453, 42161])).toBeNull();
    expect(settledCutoff([], [])).toBeNull();
  });
  it("reads a checkpoint's timestamp as Ponder encodes it", () => {
    const c = encodeCheckpoint({ blockTimestamp: 1_764_193_230n, chainId: 59144n, blockNumber: 25_000_000n, transactionIndex: 12n, eventType: 5, eventIndex: 4n });
    expect(checkpointTimestamp(c)).toBe(1_764_193_230n);
  });
});

describe("live counter", () => {
  it("warming: ready:false with progress marked partial and NO number, until the baseline reaches the cutoff", async () => {
    const r = rig(record());
    const first = r.counter.snapshot();
    expect(first).toEqual({ ready: false, progress: { partial: true, from: null, countedThrough: null, countedThroughUtc: null, cutoff: null, cutoffUtc: null, fraction: 0 } });
    expect(await r.counter.step()).toBe(COUNT_CHUNK_GAP_MS); // the plan: cutoff and each table's oldest item
    let fractions: number[] = [];
    for (let i = 0; i < 5; i++) {
      await r.counter.step();
      const s = r.counter.snapshot();
      expect(s.ready).toBe(false);
      expect(JSON.stringify(s)).not.toMatch(/feedItems|total|byKind/);
      if (!s.ready) {
        expect(s.progress.partial).toBe(true);
        fractions.push(s.progress.fraction);
      }
    }
    expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
    expect(fractions.at(-1)!).toBeGreaterThan(0);
    expect(fractions.at(-1)!).toBeLessThan(1);
    await r.settle();
    expect(r.counter.snapshot().ready).toBe(true);
  });

  it("counted: exact by chain and kind, items before the cutoff only, record kinds the feed does not carry left out", async () => {
    const items = record();
    const cutoff = 1_990_000_000n - 10n * DAY;
    // The cutoff falls mid-record: the earliest chain (42161) sits 3600 s past it.
    const r = rig(items, { indexed: { 8453: cutoff + 3600n + 500n, 42161: cutoff + 3600n } });
    await r.settle();
    const s = liveOf(r);
    expect(s.asOf).toEqual({ cutoff: cutoff.toString(), cutoffUtc: new Date(Number(cutoff) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"), settledSeconds: 3600 });
    expect(byChainCounts(s)).toEqual(naive(items, cutoff, r.chains));
    expect(s.feedItems.byKind.account).toBe(1);
    expect(s.feedItems.total).toBe(Object.values(naive(items, cutoff, r.chains)).reduce((a, k) => a + Object.values(k).reduce((x, y) => x + y, 0), 0));
    // S251: only a permission first seen by its approval is a grant; the rest are counted under their own kinds.
    expect(s.feedItems.byKind["grant-seen-at-use"]).toBeGreaterThan(0);
    expect(s.feedItems.byKind.revocation).toBeGreaterThan(0);
    expect(s.feedItems.total).toBeLessThan(items.length - 2); // items after the cutoff exist and are not in it
    expect(s.refreshSeconds).toBe(COUNT_REFRESH_MS / 1000);
  });

  it("the baseline is bounded range chunks: contiguous, disjoint, each at most COUNT_CHUNK_SECONDS, from the oldest item to the cutoff", async () => {
    const items = record();
    const r = rig(items);
    await r.settle();
    const cutoff = 2_000_000_000n - 3600n;
    const oldest = items.filter((i) => feedKind(i)).map((i) => i.ts).reduce((a, b) => (b < a ? b : a));
    for (const t of COUNT_TABLES) {
      const rs = r.ranges.filter(([x]) => x === t);
      expect(rs[0]![1], t).toBe(oldest);
      expect(rs.at(-1)![2], t).toBe(cutoff);
      for (let i = 0; i < rs.length; i++) {
        expect(rs[i]![2] - rs[i]![1]).toBeGreaterThan(0n);
        expect(rs[i]![2] - rs[i]![1]).toBeLessThanOrEqual(COUNT_CHUNK_SECONDS);
        if (i) expect(rs[i]![1]).toBe(rs[i - 1]![2]);
      }
    }
    // The four tables advance in lockstep: one chunk = the same range on each.
    expect(new Set(COUNT_TABLES.map((t) => r.ranges.filter(([x]) => x === t).length)).size).toBe(1);
  });

  it("refresh: as the cutoff advances only the newly settled range is counted, and late items below the new cutoff join", async () => {
    const items = record();
    const c0 = 1_990_000_000n - 20n * DAY;
    const r = rig(items, { indexed: { 8453: c0 + 3600n, 42161: c0 + 3600n } });
    await r.settle();
    expect(liveOf(r).asOf.cutoff).toBe(c0.toString());
    const before = r.ranges.length;
    // Nothing new settled: one cutoff read, no count statement.
    r.calls.length = 0;
    expect(await r.counter.step()).toBe(COUNT_REFRESH_MS);
    expect(r.calls).toEqual(["ready", "cutoff"]);
    // The frontier moves one minute: the next step counts [c0, c0 + 60) on each table, nothing older.
    r.state.indexed = { 8453: c0 + 3660n, 42161: c0 + 3660n };
    r.tick(60_000);
    expect(await r.counter.step()).toBe(COUNT_REFRESH_MS);
    expect(r.ranges.slice(before)).toEqual(COUNT_TABLES.map((t) => [t, c0, c0 + 60n]));
    expect(liveOf(r).asOf.cutoff).toBe((c0 + 60n).toString());
    expect(liveOf(r).countedAt).toBe(new Date(1_800_000_060_000).toISOString().replace(/\.\d{3}Z$/, "Z"));
    // A long advance (5 days) catches up in chunks; the figure stays exact at each step's cutoff.
    const c1 = c0 + 5n * DAY;
    r.state.indexed = { 8453: c1 + 3600n, 42161: c1 + 3600n };
    let steps = 0;
    while ((await r.counter.step()) !== COUNT_REFRESH_MS) {
      steps++;
      const s = liveOf(r);
      expect(byChainCounts(s)).toEqual(naive(items, BigInt(s.asOf.cutoff), r.chains));
    }
    expect(steps).toBeGreaterThanOrEqual(4);
    expect(byChainCounts(liveOf(r))).toEqual(naive(items, c1, r.chains));
  });

  it("Ponder not ready: no statement but the is_ready read, and nothing served", async () => {
    const r = rig(record(), { ready: false });
    for (let i = 0; i < 3; i++) expect(await r.counter.step()).toBe(COUNT_RETRY_MS);
    expect(r.calls).toEqual(["ready", "ready", "ready"]);
    expect(r.counter.snapshot().ready).toBe(false);
    r.state.ready = true;
    await r.settle();
    expect(r.counter.snapshot().ready).toBe(true);
  });

  it("no checkpoint yet: waits, counts nothing", async () => {
    const r = rig(record(), { indexed: { 8453: 2_000_000_000n } }); // 42161 enabled, no checkpoint
    expect(await r.counter.step()).toBe(COUNT_RETRY_MS);
    expect(r.calls).toEqual(["ready", "cutoff"]);
  });

  it("a failed chunk (statement timeout) halves the span, applies nothing of it, and the total stays exact", async () => {
    const items = record();
    const r = rig(items);
    let failures = 0;
    // The third table fails on any range over half a day, after the first two succeeded for that range.
    r.state.fail = (t, from, to) => t === "vault_payments" && to - from > DAY / 2n && ++failures > 0;
    await r.settle();
    expect(failures).toBeGreaterThan(0);
    expect(r.logs.some((l) => /chunk .* failed, span now 43200 s: canceling statement/.test(l))).toBe(true);
    expect(byChainCounts(liveOf(r))).toEqual(naive(items, 2_000_000_000n - 3600n, r.chains));
  });

  it("the span never drops below COUNT_MIN_CHUNK_SECONDS", async () => {
    const r = rig(record());
    r.state.fail = () => true;
    await r.counter.step();
    for (let i = 0; i < 20; i++) expect(await r.counter.step()).toBe(COUNT_RETRY_MS);
    expect(r.logs.at(-1)).toMatch(new RegExp(`span now ${COUNT_MIN_CHUNK_SECONDS} s`));
    expect(r.counter.snapshot().ready).toBe(false);
  });

  it("an empty record is counted at once: zeros, every enabled chain listed", async () => {
    const r = rig([]);
    await r.settle();
    const s = liveOf(r);
    expect(s.feedItems).toEqual({ total: 0, byKind: ZERO_KINDS, byChain: { "8453": { total: 0, byKind: ZERO_KINDS }, "42161": { total: 0, byKind: ZERO_KINDS } } });
  });

  it("items on a chain that is not enabled are not counted, and logged", async () => {
    const r = rig([...record(), { table: "external_payments", chainId: 137, ts: 1_980_000_000n }]);
    await r.settle();
    expect(Object.keys(liveOf(r).feedItems.byChain)).toEqual(["8453", "42161"]);
    expect(r.logs.some((l) => /chain 137, which is not enabled/.test(l))).toBe(true);
  });

  it("runCounter schedules each step after the pause the last one asked for", async () => {
    const pauses = [COUNT_CHUNK_GAP_MS, COUNT_RETRY_MS, COUNT_REFRESH_MS];
    const asked: number[] = [];
    let i = 0;
    const timers: (() => void)[] = [];
    runCounter(async () => pauses[i++]!, (f, ms) => (asked.push(ms), timers.push(f)));
    for (let k = 0; k < 3; k++) {
      timers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(asked).toEqual([0, ...pauses]);
  });

  // S259 (CTO ruling 5): on V3 at shutdown the loop logged "count: step failed: Cannot use a pool after calling end on
  // the pool" and went on retrying. Once the pool has ended, step() says so once and the loop schedules nothing more.
  it("stops once the database pool has ended (shutdown): one line, no further step", async () => {
    const logs: string[] = [];
    const ended = new Error("Cannot use a pool after calling end on the pool");
    const counter = liveCounter({
      chainIds: [8453],
      ready: async () => {
        throw ended;
      },
      cutoff: async () => null,
      first: async () => null,
      count: async () => [],
      log: (m) => logs.push(m),
    });
    expect(await counter.step()).toBe(COUNT_STOPPED);
    expect(logs).toEqual(["count: stopped, the database pool has ended (the reader is shutting down)"]);
    const asked: number[] = [];
    const timers: (() => void)[] = [];
    let steps = 0;
    runCounter(async () => (steps++ === 0 ? COUNT_RETRY_MS : COUNT_STOPPED), (f, ms) => (asked.push(ms), timers.push(f)));
    while (timers.length) {
      timers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(steps).toBe(2);
    expect(asked).toEqual([0, COUNT_RETRY_MS]);
  });

  it("any other failure still retries after COUNT_RETRY_MS, as before", async () => {
    const logs: string[] = [];
    const counter = liveCounter({ chainIds: [8453], ready: async () => { throw new Error("boom"); }, cutoff: async () => null, first: async () => null, count: async () => [], log: (m) => logs.push(m) });
    expect(await counter.step()).toBe(COUNT_RETRY_MS);
    expect(logs).toEqual(["count: step failed: boom"]);
  });
});

describe("GET /count body", () => {
  it("dated is the committed S233 measurement, verbatim and dated by its own snapshot", () => {
    const md = readFileSync(new URL("../../../../docs/measurements/s233-record-size.md", import.meta.url), "utf8");
    const n = (label: RegExp) => Number(label.exec(md)![1]!.replace(/,/g, ""));
    expect(DATED_COUNT.facts).toBe(n(/All facts, all 18 tables, five chains \| \*\*([\d,]+)\*\*/));
    expect(DATED_COUNT.feedItems).toBe(n(/Feed items \(what GET \/feed pages through\) \| \*\*([\d,]+)\*\*/));
    expect(md).toContain(`The snapshot was taken at ${DATED_COUNT.asOf}.`);
    expect(DATED_COUNT.source).toBe("docs/measurements/s233-record-size.md");
  });
  it("short-TTL public cache on a counted answer; no-store while warming; dated beside both", async () => {
    const r = rig([]);
    const warming = countBody(r.counter.snapshot());
    expect([warming.cacheControl, warming.body.dated, warming.body.live.ready]).toEqual([COUNT_WARMING_CACHE_CONTROL, DATED_COUNT, false]);
    await r.settle();
    const counted = countBody(r.counter.snapshot());
    expect([counted.cacheControl, counted.body.live.ready]).toEqual([COUNT_CACHE_CONTROL, true]);
    expect(COUNT_CACHE_CONTROL).toBe("public, max-age=60");
  });
});

describe("count SQL (PGlite)", () => {
  it("the ready gate needs every *_feed index; every count is a range on block_timestamp (the *_feed index's leading column), and matches the naive count", async () => {
    const pg = new PGlite();
    const S = "deployment-test";
    await pg.exec(`create schema "${S}"`);
    for (const t of COUNT_TABLES) {
      await pg.exec(`create table "${S}".${t} (chain_id integer not null, block_timestamp numeric(78) not null, block_number numeric(78) not null, log_index integer not null${t === "record_entries" ? ", kind_name text not null, authority_ignored boolean not null default false" : t === "external_permissions" ? ", first_seen text not null" : ""})`);
      await pg.exec(`create index ${t}_feed on "${S}".${t} (block_timestamp, chain_id, block_number, log_index)`);
    }
    await pg.exec(`create table "${S}"._ponder_meta (key text primary key, value jsonb not null)`);
    await pg.exec(`insert into "${S}"._ponder_meta values ('app', '{"is_ready": 1, "heartbeat_at": 1}')`);
    await pg.exec(`create table "${S}"._ponder_checkpoint (chain_name text primary key, chain_id bigint not null, latest_checkpoint varchar(75) not null)`);
    const items = record();
    for (const i of items)
      await pg.query(`insert into "${S}".${i.table} values (${i.chainId}, ${i.ts}, 1, 0${i.kindName ? `, '${i.kindName}'` : ""})`);
    const top = 1_990_000_000n - 7n * DAY;
    for (const [name, id] of [["base", 8453], ["arbitrum", 42161]] as const)
      await pg.query(`insert into "${S}"._ponder_checkpoint values ('${name}', ${id}, '${encodeCheckpoint({ blockTimestamp: top + 3600n, chainId: BigInt(id), blockNumber: 5n, transactionIndex: 0n, eventType: 5, eventIndex: 0n })}')`);

    // The gate: ready only with is_ready = 1 AND all four *_feed indexes (crash recovery drops them).
    expect(readyOf((await pg.query(readySql(S))).rows[0] as never)).toBe(true);
    await pg.exec(`drop index "${S}".vault_payments_feed`);
    expect(readyOf((await pg.query(readySql(S))).rows[0] as never)).toBe(false);
    await pg.exec(`create index vault_payments_feed on "${S}".vault_payments (block_timestamp, chain_id, block_number, log_index)`);
    await pg.exec(`update "${S}"._ponder_meta set value = '{"is_ready": 0}'`);
    expect(readyOf((await pg.query(readySql(S))).rows[0] as never)).toBe(false);
    await pg.exec(`update "${S}"._ponder_meta set value = '{"is_ready": 1}'`);
    expect(readyOf((await pg.query(readySql(S))).rows[0] as never)).toBe(true);

    for (const t of COUNT_TABLES) expect(countSql(S, t, 1n, 2n)).toMatch(/where block_timestamp >= 1::numeric\(78\) and block_timestamp < 2::numeric\(78\)( and kind_name in \('ACCOUNT_OPENED','GRANT_SET'\) and not authority_ignored)? group by/);
    // S251: permissions are counted by the log that first named them.
    expect(countSql(S, "external_permissions", 1n, 2n)).toMatch(/group by chain_id, first_seen$/);

    // S248 ruling 3: an entry the reader ignored (authority after a hand-off to NablaRecordV3) is never counted. One
    // ignored GRANT_SET per chain, inside the counted window and as the earliest row (so firstSql must skip it too);
    // `naive` below never sees them, so the totals must still equal it.
    for (const id of [8453, 42161])
      await pg.query(`insert into "${S}".record_entries values (${id}, 1, 1, 0, 'GRANT_SET', true)`);

    // The same wiring as src/api/index.ts, over PGlite.
    const rowsOf = async (s: string) => (await pg.query(s)).rows as Record<string, unknown>[];
    const counter = liveCounter({
      chainIds: [8453, 42161],
      ready: async () => readyOf((await rowsOf(readySql(S)))[0]),
      cutoff: async () => settledCutoff((await rowsOf(checkpointSql(S))).map((r) => ({ chainId: Number(r.chain_id), latestCheckpoint: String(r.latest_checkpoint) })), [8453, 42161]),
      first: async (t) => {
        const v = (await rowsOf(firstSql(S, t)))[0]?.t;
        return v === null || v === undefined ? null : BigInt(String(v).split(".")[0]!);
      },
      count: async (t, from, to) => (await rowsOf(countSql(S, t, from, to))) as never,
    });
    for (let i = 0; i < 1000 && !counter.snapshot().ready; i++) await counter.step();
    const s = counter.snapshot();
    if (!s.ready) throw new Error("not ready");
    expect(s.asOf.cutoff).toBe(top.toString());
    expect(Object.fromEntries(Object.entries(s.feedItems.byChain).map(([c, v]) => [c, v.byKind]))).toEqual(naive(items, top, [8453, 42161]));
    await pg.close();
  });
});
