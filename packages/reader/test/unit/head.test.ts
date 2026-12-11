// S213 B1 / R-S232-2 / R-S232-6: the readiness head gate (src/api/head.ts): the omnichain-frontier rule, its stall
// detector and the head-advance grace,
// the bounded-index rule, and the cached head
// (refreshed no more often than every HEAD_REFRESH_MS, one call in flight per chain, a failed refresh falling back
// to a head read within HEAD_STALE_MS).

import { afterEach, describe, expect, it, vi } from "vitest";
import { HEAD_ADVANCE_GRACE_SECONDS, HEAD_REFRESH_MS, HEAD_STALE_MS, HEAD_STALL_SECONDS, HEAD_TOLERANCE_SECONDS, NEXT_BLOCK_TIMEOUT_MS, boundedLag, endBlockOf, frontierLags, headCache, headGateCauseLine, holdGate, nextBlockCache, omnichainFrontier, type ChainHead, type HeadBlock } from "../../src/api/head";

const head = (number: number, timestamp: number, sinceReadMs = 0) => ({ block: { number: BigInt(number), timestamp: BigInt(timestamp) }, sinceReadMs });

const T0 = 1_795_700_000; // a chain-time origin, seconds
const at = (chain: string, indexed: [number, number] | undefined, h: [number, number, number?] | null): ChainHead => ({
  chain,
  indexed: indexed && { number: indexed[0], timestamp: indexed[1] },
  head: h && head(h[0], h[1], h[2] ?? 0),
});
const ready = (lags: { current: boolean }[]) => lags.every((l) => l.current);

describe("frontierLags (R-S232-2)", () => {
  it("the tolerance stays 15 s of chain time; the stall limit is 5 minutes", () => {
    expect(HEAD_TOLERANCE_SECONDS).toBe(15);
    expect(HEAD_STALL_SECONDS).toBe(300);
    expect(HEAD_REFRESH_MS).toBeGreaterThanOrEqual(10_000);
  });

  it("the frontier is the minimum across chains of each head's timestamp, carried forward by its cache age", () => {
    expect(omnichainFrontier([at("base", [1, 0], [10, T0 + 30]), at("linea", [1, 0], [5, T0, 4_000]), at("arbitrum", [1, 0], [9, T0 + 29])])).toBe(T0 + 4);
    expect(omnichainFrontier([at("base", [1, 0], null)])).toBeNull();
  });

  it("FLAP PIN (S232 member 0): a Linea gap past 15 s is NOT a 503 when every chain sits at the frontier", () => {
    // Linea's last block is 36 s old (the measured max gap); omnichain holds every chain's checkpoint at it. The other
    // chains' heads are 36 s ahead. Under the S213 per-chain rule this read 36 s behind on four chains: 503.
    const now = (T0 + 36) * 1000;
    const chains = [
      at("linea", [32717534, T0], [32717534, T0, 5_000]),
      at("base", [62589146, T0], [62589326, T0 + 36, 2_000]),
      at("arbitrum", [527767460, T0], [527767604, T0 + 36]),
      at("optimism", [160054713, T0], [160054731, T0 + 36]),
      at("polygon", [98001820, T0 - 1], [98001838, T0 + 36]),
    ];
    const lags = frontierLags(chains, now);
    expect(ready(lags)).toBe(true);
    expect(Math.max(...lags.map((l) => l.lagSeconds ?? Infinity))).toBeLessThanOrEqual(6);
  });

  it("an index stopped behind the frontier is not current: lag past 15 s is a 503 with the reason", () => {
    const now = (T0 + 60) * 1000;
    const lags = frontierLags([at("linea", [100, T0], [104, T0 + 40]), at("base", [200, T0], [500, T0 + 60])], now);
    expect(ready(lags)).toBe(false);
    expect(lags[0]).toEqual({ chain: "linea", current: false, lagSeconds: 40, reason: "indexed block 100 is 40 s behind the omnichain frontier (tolerance 15 s)" });
    expect(lags[1]).toMatchObject({ current: false, lagSeconds: 40 });
  });

  it("current within the tolerance, not beyond it; the cache age counts against the index", () => {
    const mk = (age: number) => frontierLags([at("base", [100, T0], [110, T0 + 1, age]), at("arbitrum", [200, T0], [204, T0 + 1, age])], (T0 + 1) * 1000 + age);
    expect(ready(mk(0))).toBe(true);
    expect(ready(mk(14_000))).toBe(true);
    expect(mk(20_000)[0]).toMatchObject({ current: false, lagSeconds: 21 });
  });

  it("STALL DETECTOR: a head older than 5 minutes at read time is never current, even when the index is at it", () => {
    // Linea's leg stops advancing: its head freezes at T0 and holds the frontier there, so every lag reads 0.
    const now = (T0 + HEAD_STALL_SECONDS + 1) * 1000;
    const lags = frontierLags([at("linea", [100, T0], [100, T0]), at("base", [200, T0], [900, T0 + HEAD_STALL_SECONDS])], now);
    expect(ready(lags)).toBe(false);
    expect(lags[0]).toEqual({ chain: "linea", current: false, lagSeconds: null, reason: `chain head 100 is ${HEAD_STALL_SECONDS + 1} s old (stall limit ${HEAD_STALL_SECONDS} s)` });
    // At exactly the limit it is not yet a stall.
    expect(ready(frontierLags([at("linea", [100, T0], [100, T0])], (T0 + HEAD_STALL_SECONDS) * 1000))).toBe(true);
  });

  it("an index at or past its head is current; no checkpoint or no head is not, and no head is not a frontier", () => {
    const now = (T0 + 10) * 1000;
    expect(frontierLags([at("base", [120, T0 - 100], [110, T0 - 100]), at("arbitrum", [5, T0 + 9], [5, T0 + 9])], now)[0]).toMatchObject({ current: true });
    expect(frontierLags([at("base", undefined, [1, T0])], now)[0]).toEqual({ chain: "base", current: false, lagSeconds: null, reason: "no checkpoint for this chain" });
    const noHead = frontierLags([at("base", [1, T0], null), at("arbitrum", [5, T0], [5, T0])], now);
    expect(noHead[0]).toEqual({ chain: "base", current: false, lagSeconds: null, reason: "chain head not read" });
    expect(ready(noHead)).toBe(false);
  });
});

describe("head-advance grace (R-S232-6)", () => {
  // The shape measured after the S232 deploy (readyhead-post.txt, 18:27:26Z): Linea indexed 32718635, its head just
  // advanced to 32718636 after a 16 s gap, Ponder not yet polled; the other chains current.
  const T = T0 + 1_000;
  const advanced = (sinceMs: number, fromNumber = 32718635) => ({ fromNumber: BigInt(fromNumber), sinceMs });
  const shape = (lineaHead: ChainHead["head"], lineaIndexed: [number, number] = [32718635, T - 16]): ChainHead[] => [
    { chain: "linea", indexed: { number: lineaIndexed[0], timestamp: lineaIndexed[1] }, head: lineaHead },
    at("base", [62637000, T - 6], [62637040, T + 2]),
    at("arbitrum", [527799000, T - 6], [527799030, T + 2]),
    at("optimism", [160059000, T - 6], [160059004, T + 2]),
    at("polygon", [98008000, T - 6], [98008004, T + 2]),
  ];
  const lineaHead = (advance?: { fromNumber: bigint; sinceMs: number }) => ({ ...head(32718636, T, 0), ...(advance ? { advance } : {}) });

  it("the grace is 12 s: one 2 s indexer poll plus the 10 s head refresh", () => {
    expect(HEAD_ADVANCE_GRACE_SECONDS).toBe(12);
    expect(HEAD_ADVANCE_GRACE_SECONDS * 1000).toBe(2_000 + HEAD_REFRESH_MS);
  });

  it("GRACE PIN: Linea indexed = head-1, gap 16 s, advance just observed -> READY", () => {
    const lags = frontierLags(shape(lineaHead(advanced(2_000))), (T + 2) * 1000);
    expect(ready(lags)).toBe(true);
    expect(lags[0]).toEqual({ chain: "linea", current: true, lagSeconds: 16 });
    // Up to and including 12 s after the advance.
    expect(ready(frontierLags(shape(lineaHead(advanced(12_000))), (T + 2) * 1000))).toBe(true);
  });

  it("same shape, advance older than 12 s and still unindexed -> 503 with the existing reason", () => {
    const lags = frontierLags(shape(lineaHead(advanced(12_001))), (T + 2) * 1000);
    expect(ready(lags)).toBe(false);
    expect(lags[0]).toEqual({ chain: "linea", current: false, lagSeconds: 16, reason: "indexed block 32718635 is 16 s behind the omnichain frontier (tolerance 15 s)" });
    // No advance observed (first read) is no grace either.
    expect(frontierLags(shape(lineaHead()), (T + 2) * 1000)[0]).toMatchObject({ current: false, lagSeconds: 16 });
  });

  it("HONESTY PIN: an index behind the PRE-advance head gets no grace (fast chains advance at every refresh)", () => {
    // Base's head advanced 2 s ago from 62637040; its index stopped at 62636000, 40 s behind the frontier.
    const lags = frontierLags(
      [at("linea", [32718636, T], [32718636, T]), { chain: "base", indexed: { number: 62636000, timestamp: T - 40 }, head: { ...head(62637090, T + 10), advance: advanced(2_000, 62637040) } }],
      (T + 10) * 1000,
    );
    expect(lags[1]).toEqual({ chain: "base", current: false, lagSeconds: 40, reason: "indexed block 62636000 is 40 s behind the omnichain frontier (tolerance 15 s)" });
  });

  it("the stall detector still fires inside a grace", () => {
    const now = (T + HEAD_STALL_SECONDS + 1) * 1000;
    const lags = frontierLags([{ chain: "linea", indexed: { number: 32718635, timestamp: T - 16 }, head: lineaHead(advanced(1_000)) }], now);
    expect(lags[0]).toEqual({ chain: "linea", current: false, lagSeconds: null, reason: `chain head 32718636 is ${HEAD_STALL_SECONDS + 1} s old (stall limit ${HEAD_STALL_SECONDS} s)` });
  });

  it("the cache records an advance only when the number rises, from the second read on, aged by the clock", async () => {
    let t = 5_000_000;
    let n = 10n;
    const cache = headCache(async () => ({ number: n, timestamp: n }), () => t);
    expect((await cache.head("linea"))!.advance).toBeUndefined(); // first read: nothing to advance from
    t += HEAD_REFRESH_MS;
    expect((await cache.head("linea"))!.advance).toBeUndefined(); // same number: no advance
    n = 11n;
    t += HEAD_REFRESH_MS;
    expect((await cache.head("linea"))!.advance).toEqual({ fromNumber: 10n, sinceMs: 0 });
    t += 4_000;
    expect((await cache.head("linea"))!.advance).toEqual({ fromNumber: 10n, sinceMs: 4_000 });
    t += HEAD_REFRESH_MS; // refreshed, number unchanged: the last advance is kept, aging
    expect((await cache.head("linea"))!.advance).toEqual({ fromNumber: 10n, sinceMs: 4_000 + HEAD_REFRESH_MS });
  });
});

describe("stale pre-advance head (S246, R-S245-8)", () => {
  // Five chains whose head number and timestamp rise 1 per second of the fake clock; the index trails by `lag` s.
  // The gate is the /ready/head composition: headCache -> frontierLags over every chain.
  const CHAINS = ["optimism", "polygon", "base", "arbitrum", "linea"];
  const rig = () => {
    let t = 2_000_000_000_000;
    const sec = () => Math.floor(t / 1000);
    const cache = headCache(async () => ({ number: BigInt(sec()), timestamp: BigInt(sec()) }), () => t);
    const gate = async (lag: number) => {
      const idx = { number: sec() - lag, timestamp: sec() - lag };
      return ready(frontierLags(await Promise.all(CHAINS.map(async (c) => ({ chain: c, indexed: idx, head: await cache.head(c) }))), t));
    };
    return { cache, gate, tick: (ms: number) => (t += ms) };
  };

  it("post-idle: the first read after an idle longer than the lag, lag > 15 s -> 503 (the 23:45:55Z 200)", async () => {
    const r = rig();
    expect(await r.gate(5_700)).toBe(false);
    r.tick(6 * 3_600_000);
    expect(await r.gate(5_700)).toBe(false); // before S246: 200, the advance measured from the 6 h old head
    r.tick(5_000);
    expect(await r.gate(5_700)).toBe(false);
    r.tick(2 * 3_600_000);
    expect(await r.gate(20)).toBe(false); // any lag past the tolerance, however short the idle was compared to it
  });

  it("60 s cadence: lags of 20, 45 and 59 s -> 503 (before S246 the tolerance was the polling interval)", async () => {
    const r = rig();
    await r.gate(0);
    for (const lag of [20, 45, 59]) {
      r.tick(60_000);
      expect(await r.gate(lag)).toBe(false);
    }
    r.tick(60_000);
    expect(await r.gate(10)).toBe(true); // within 15 s it is still current
  });

  it("the advance is not recorded from a pre-advance read older than the grace; it is from one at the grace", async () => {
    let t = 5_000_000;
    let n = 10n;
    const cache = headCache(async () => ({ number: n, timestamp: n }), () => t);
    await cache.head("linea");
    n = 11n;
    t += HEAD_ADVANCE_GRACE_SECONDS * 1000 + 1;
    expect((await cache.head("linea"))!.advance).toBeUndefined();
    n = 12n;
    t += HEAD_ADVANCE_GRACE_SECONDS * 1000;
    expect((await cache.head("linea"))!.advance).toEqual({ fromNumber: 11n, sinceMs: 0 });
  });

  it("Linea gap race at 2 s cadence still passes: head advances after a 16 s gap, index at the pre-advance head", async () => {
    // Linea's head sits at 100 (timestamp T) for 16 s, then 101 (T + 16); the index is at 100 until Ponder polls.
    // The other chains are current. The gate is read every 2 s, as the S232 race was measured.
    let t = 3_000_000_000_000;
    const T = Math.floor(t / 1000);
    let linea = { number: 100n, timestamp: BigInt(T) };
    const fast = () => ({ number: BigInt(Math.floor(t / 1000)), timestamp: BigInt(Math.floor(t / 1000)) });
    const cache = headCache(async (c) => (c === "linea" ? linea : fast()), () => t);
    const gate = async () =>
      ready(
        frontierLags(
          await Promise.all(
            CHAINS.map(async (c) => ({
              chain: c,
              indexed: c === "linea" ? { number: 100, timestamp: T } : { number: Math.floor(t / 1000), timestamp: Math.floor(t / 1000) },
              head: await cache.head(c),
            })),
          ),
          t,
        ),
      );
    for (let s = 0; s <= 16; s += 2) {
      expect(await gate()).toBe(true);
      t += 2_000;
    }
    linea = { number: 101n, timestamp: BigInt(T + 16) }; // the new block; the cache sees it at its next refresh
    for (let s = 0; s < 12; s += 2) {
      expect(await gate()).toBe(true); // GRACE: the advance came from a read at most one refresh old
      t += 2_000;
    }
  });
});

describe("headCache.start: background refresh (S246)", () => {
  afterEach(() => vi.useRealTimers());

  it("reads every chain at start and every HEAD_REFRESH_MS after, with no caller", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const cache = headCache(async (c) => (calls.push(c), { number: 1n, timestamp: 1n }));
    const stop = cache.start(["base", "linea"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["base", "linea"]);
    await vi.advanceTimersByTimeAsync(HEAD_REFRESH_MS * 3);
    expect(calls).toHaveLength(8);
    stop();
    await vi.advanceTimersByTimeAsync(HEAD_REFRESH_MS * 3);
    expect(calls).toHaveLength(8);
  });

  it("with the refresher on, a 60 s caller still gets the strict rule: a 20-59 s lag -> 503, a 10 s lag -> 200", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(4_000_000_000_000);
    const sec = () => Math.floor(Date.now() / 1000);
    const cache = headCache(async () => ({ number: BigInt(sec()), timestamp: BigInt(sec()) }));
    const stop = cache.start(["base", "linea"]);
    const gate = async (lag: number) =>
      ready(frontierLags(await Promise.all(["base", "linea"].map(async (c) => ({ chain: c, indexed: { number: sec() - lag, timestamp: sec() - lag }, head: await cache.head(c) }))), Date.now()));
    for (const lag of [20, 45, 59]) {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await gate(lag)).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await gate(10)).toBe(true);
    stop();
  });
});

describe("bounded index (READER_END_BLOCK)", () => {
  it("current once the indexed block reaches the end block; no head is involved", () => {
    expect(boundedLag("base", { number: 500, timestamp: 1 }, 500)).toEqual({ chain: "base", current: true, lagSeconds: 0 });
    expect(boundedLag("base", { number: 499, timestamp: 1 }, 500)).toMatchObject({ current: false, reason: "indexed block 499 is below the end block 500" });
    expect(boundedLag("base", undefined, 500)).toMatchObject({ current: false });
  });
  it("READER_END_BLOCK is read as ponder.config.ts reads it", () => {
    expect(endBlockOf({})).toBeUndefined();
    expect(endBlockOf({ READER_END_BLOCK: "" })).toBeUndefined();
    expect(endBlockOf({ READER_END_BLOCK: "53160200" })).toBe(53_160_200);
  });
});

describe("headCache", () => {
  const setup = () => {
    let t = 1_000_000;
    let n = 0;
    let fail = false;
    const calls: string[] = [];
    const cache = headCache(
      async (chain): Promise<HeadBlock> => {
        calls.push(chain);
        await new Promise((r) => setTimeout(r, 5));
        if (fail) throw new Error("rpc down");
        n++;
        return { number: BigInt(n), timestamp: BigInt(n) };
      },
      () => t,
    );
    return { cache, calls, tick: (ms: number) => (t += ms), setFail: (f: boolean) => (fail = f) };
  };

  it("reads once per chain per HEAD_REFRESH_MS, however many requests ask; concurrent requests share the read", async () => {
    const s = setup();
    const many = await Promise.all(Array.from({ length: 50 }, () => s.cache.head("base")));
    expect(s.calls).toEqual(["base"]);
    expect(new Set(many.map((h) => h!.block.number))).toEqual(new Set([1n]));
    s.tick(HEAD_REFRESH_MS - 1);
    await s.cache.head("base");
    expect(s.calls).toEqual(["base"]);
    expect((await s.cache.head("base"))!.sinceReadMs).toBe(HEAD_REFRESH_MS - 1);
    s.tick(1);
    expect((await s.cache.head("base"))!.block.number).toBe(2n);
    expect(s.calls).toEqual(["base", "base"]);
    await s.cache.head("arbitrum");
    expect(s.calls).toEqual(["base", "base", "arbitrum"]);
  });

  it("a failed refresh keeps the last head while it is within HEAD_STALE_MS, aged; then none; no retry storm", async () => {
    const s = setup();
    await s.cache.head("base");
    s.setFail(true);
    s.tick(HEAD_REFRESH_MS);
    expect(await s.cache.head("base")).toEqual({ block: { number: 1n, timestamp: 1n }, sinceReadMs: HEAD_REFRESH_MS });
    await s.cache.head("base");
    expect(s.calls).toHaveLength(2); // the failed attempt is not retried before HEAD_REFRESH_MS
    s.tick(HEAD_STALE_MS);
    expect(await s.cache.head("base")).toBeNull();
    s.setFail(false);
    s.tick(HEAD_REFRESH_MS);
    expect((await s.cache.head("base"))!.block.number).toBe(2n);
  });
});

describe("the /ready/head 503 cause line (S243 ruling 4, report-only)", () => {
  it("names which of the three causes fired, one line, URLs masked", () => {
    expect(headGateCauseLine("ponder-not-ready", "ponder /ready 503")).toBe("ready/head 503 cause=ponder-not-ready ponder /ready 503");
    expect(headGateCauseLine("indexed-head-unreadable", "ponder /status unreadable or missing a chain")).toBe("ready/head 503 cause=indexed-head-unreadable ponder /status unreadable or missing a chain");
    expect(headGateCauseLine("frontier-lag", "linea: 17 s behind the frontier via https://x.example/key")).toBe("ready/head 503 cause=frontier-lag linea: 17 s behind the frontier via [url]");
  });
});

describe("held position (S247 option 1, holdGate)", () => {
  // A five-chain world in chain time. Base/Optimism/Polygon: a block every 2 s; Arbitrum every 0.25 s (numbers *4);
  // Linea: blocks at the listed timestamps (a 60 s gap from S+10 to S+70, like the night gaps of S247 Diagnosis v3).
  const S = T0 + 50_000;
  const LINEA = [S - 4, S, S + 4, S + 6, S + 10, S + 70, S + 72, S + 76, S + 80, S + 84, S + 88, S + 92, S + 96, S + 100, S + 104, S + 108, S + 112, S + 116, S + 120, S + 124, S + 128, S + 132, S + 136, S + 140];
  const lineaAt = (ts: number) => LINEA.reduce((n, t, i) => (t <= ts ? i : n), 0); // latest Linea index with time <= ts
  const dense = (base: number, perSec: number) => ({ num: (ts: number) => base + Math.floor((ts - S) * perSec), ts: (n: number) => S + (n - base) / perSec });
  const CH = { base: dense(70_000_000, 0.5), optimism: dense(160_000_000, 0.5), polygon: dense(98_000_000, 0.5), arbitrum: dense(531_000_000, 4) };
  /** The world at wall time `w` (s) with the index processed through chain time `p` (omnichain: every chain <= p). */
  const world = (w: number, p: number, freeze: Partial<Record<string, number>> = {}): ChainHead[] => {
    const lh = lineaAt(w - 1); // the head cache sees a block 1 s after its timestamp
    const li = lineaAt(Math.min(p, freeze.linea ?? Infinity));
    // `next`: each chain's true block indexed + 1 (S248 QN), as the hosted reader reads it for a held chain.
    const lineaNext = li + 1 < LINEA.length ? { number: BigInt(32_800_000 + li + 1), timestamp: BigInt(LINEA[li + 1]!) } : null;
    const out: ChainHead[] = [{ chain: "linea", indexed: { number: 32_800_000 + li, timestamp: LINEA[li]! }, head: head(32_800_000 + lh, LINEA[lh]!, 0), next: lineaNext }];
    for (const [name, c] of Object.entries(CH)) {
      const ip = Math.min(p, freeze[name] ?? Infinity);
      const n = c.num(ip);
      out.push({ chain: name, indexed: { number: n, timestamp: Math.floor(c.ts(n)) }, head: head(c.num(w - 1), Math.floor(c.ts(c.num(w - 1))), 0), next: { number: BigInt(n + 1), timestamp: BigInt(Math.floor(c.ts(n + 1))) } });
    }
    return out;
  };
  /** Omnichain-held index: processes up to min(the newest Linea block Ponder has seen, wall time), at `rate` x realtime
   * of catch-up, after Ponder sees a Linea block `seeDelay` s after its timestamp. */
  const run = (opts: { from: number; to: number; step?: number; rate?: number; seeDelay?: number; freeze?: (w: number) => Partial<Record<string, number>> }) => {
    const g = holdGate();
    const step = opts.step ?? 1, rate = opts.rate ?? 4, seeDelay = opts.seeDelay ?? 3;
    let p = opts.from - 1;
    const out: { w: number; ready: boolean; strictReady: boolean; lags: ReturnType<typeof frontierLags> }[] = [];
    for (let w = opts.from; w <= opts.to; w += step) {
      const allowed = Math.min(LINEA[lineaAt(w - seeDelay)]!, w - 1);
      p = Math.min(allowed, p + rate * step);
      const chains = world(w, p, opts.freeze?.(w) ?? {});
      const lags = g.evaluate(chains, w * 1000);
      out.push({ w, ready: ready(lags), strictReady: ready(frontierLags(chains, w * 1000)), lags });
    }
    return out;
  };

  it("leaves the tolerance and the grace values unchanged", () => {
    expect(HEAD_TOLERANCE_SECONDS).toBe(15);
    expect(HEAD_ADVANCE_GRACE_SECONDS).toBe(12);
  });

  it("STRICT RULE FIRST: the same 60 s gap reads 503 under frontierLags alone (the S247 measured cause)", () => {
    const g = run({ from: S, to: S + 140 });
    const strictBad = g.filter((x) => !x.strictReady).map((x) => x.w - S);
    expect(strictBad.length).toBeGreaterThan(0);
    expect(Math.min(...strictBad)).toBeGreaterThanOrEqual(70); // only after the gap ends
  });

  it("GAP PIN: a 60 s Linea gap with a 4x catch-up is READY throughout (no 503 at 1 s sampling)", () => {
    const g = run({ from: S, to: S + 140 });
    expect(g.filter((x) => !x.ready).map((x) => x.w - S)).toEqual([]);
  });

  it("GAP PIN, slow catch-up (-next shape, 2x): still READY throughout", () => {
    const g = run({ from: S, to: S + 140, rate: 2 });
    expect(g.filter((x) => !x.ready).map((x) => x.w - S)).toEqual([]);
  });

  it("FREEZE ALL: an index that stops is a 503 within tolerance + grace + one step of the strict rule's first 503", () => {
    const stopAt = S + 20; // index stops at chain time S+20 (wall S+21): Linea regular afterwards in this world
    const g = run({ from: S, to: S + 140, freeze: () => ({ linea: stopAt, base: stopAt, optimism: stopAt, polygon: stopAt, arbitrum: stopAt }) });
    const first503 = g.find((x) => !x.ready)!.w;
    expect(first503).toBeLessThanOrEqual(stopAt + 1 + HEAD_TOLERANCE_SECONDS + HEAD_ADVANCE_GRACE_SECONDS + 1 + 60); // the gap holds the frontier until S+70
    // and once it is a 503 it stays a 503
    expect(g.filter((x) => x.w >= first503).every((x) => !x.ready)).toBe(true);
  });

  it("FREEZE ALL, no gap in sight: fails at most the grace after the strict rule does", () => {
    // Linea regular in [S+70, S+140]: freeze at chain time S+80.
    const g = run({ from: S + 60, to: S + 140, freeze: (w) => (w > S + 81 ? { linea: S + 80, base: S + 80, optimism: S + 80, polygon: S + 80, arbitrum: S + 80 } : {}) });
    // The strict rule's first 503 from which it never reads current again (the earlier ones are the gap's catch-up).
    const lastStrictReady = g.filter((x) => x.strictReady).at(-1)!.w;
    const strictFirst = lastStrictReady + 1;
    const first503 = g.find((x) => !x.ready && x.w > S + 81)!.w;
    expect(first503 - strictFirst).toBeLessThanOrEqual(HEAD_ADVANCE_GRACE_SECONDS + 1);
    expect(g.filter((x) => x.w >= first503).every((x) => !x.ready)).toBe(true);
  });

  it("FREEZE ONE CHAIN: Base stops while the others index on -> 503 naming base (rule c)", () => {
    const g = run({ from: S + 60, to: S + 140, freeze: (w) => (w > S + 81 ? { base: S + 80 } : {}) });
    const bad = g.filter((x) => !x.ready && x.w > S + 81);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad[0]!.w - (S + 81)).toBeLessThanOrEqual(HEAD_TOLERANCE_SECONDS + 2 + HEAD_ADVANCE_GRACE_SECONDS + 1);
    expect(bad.every((x) => x.lags.find((l) => l.chain === "base")!.current === false)).toBe(true);
    expect(g.filter((x) => x.w >= bad[0]!.w).every((x) => !x.ready)).toBe(true);
  });

  it("FREEZE LINEA ONLY: the others pass Linea's next block by more than the tolerance -> 503 naming linea", () => {
    const g = run({ from: S + 60, to: S + 140, freeze: (w) => (w > S + 81 ? { linea: S + 80 } : {}) });
    const bad = g.filter((x) => !x.ready && x.w > S + 81);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad[0]!.lags.find((l) => l.chain === "linea")!.current).toBe(false);
  });

  it("SLOW INDEX: catching up below 1x realtime is a 503 once the grace is spent", () => {
    // From S+70 the index processes at 0.5x: it falls behind the regular Linea blocks.
    const g = run({ from: S + 60, to: S + 140, rate: 0.5 });
    expect(g.some((x) => !x.ready)).toBe(true);
    const first = g.find((x) => !x.ready)!.w;
    expect(g.filter((x) => x.w >= first).every((x) => !x.ready)).toBe(true);
  });

  it("STALL DETECTOR is untouched inside a hold: a head older than the stall limit is never current", () => {
    const g = holdGate();
    const w0 = S + 10;
    g.evaluate(world(w0, w0 - 1), w0 * 1000); // all current: anchor
    const chains = world(w0 + 2, w0 - 1).map((c) => (c.chain === "linea" ? { ...c, head: head(Number(c.head!.block.number), w0 + 2 - HEAD_STALL_SECONDS - 1, 0) } : c));
    const lags = g.evaluate(chains, (w0 + 2) * 1000);
    expect(lags.find((l) => l.chain === "linea")).toMatchObject({ current: false, lagSeconds: null });
    expect(ready(lags)).toBe(false);
  });

  it("no checkpoint or no head is never rescued by a hold", () => {
    const g = holdGate();
    const w0 = S + 10;
    g.evaluate(world(w0, w0 - 1), w0 * 1000);
    const chains = world(w0 + 2, w0 - 1).map((c) => (c.chain === "base" ? { ...c, indexed: undefined } : c.chain === "polygon" ? { ...c, head: null } : c));
    const lags = g.evaluate(chains, (w0 + 2) * 1000);
    expect(lags.find((l) => l.chain === "base")).toEqual({ chain: "base", current: false, lagSeconds: null, reason: "no checkpoint for this chain" });
    expect(lags.find((l) => l.chain === "polygon")).toEqual({ chain: "polygon", current: false, lagSeconds: null, reason: "chain head not read" });
  });

  it("RARE CALLER: with the last all-current read older than the grace there is no hold, only the strict rule", () => {
    const g = holdGate();
    g.evaluate(world(S + 60, S + 59), (S + 60) * 1000); // current, Linea in its gap
    // 30 s later (> 12 s): the gap just ended, the index still at S+10 -> strict 503, no held position.
    const lags = g.evaluate(world(S + 90, S + 10), (S + 90) * 1000);
    expect(ready(lags)).toBe(false);
    expect(lags.every((l) => !("heldFrontier" in l) || l.heldFrontier === undefined)).toBe(true);
  });

  it("a single snapshot (no history) is the strict rule exactly", () => {
    const chains = world(S + 80, S + 10);
    expect(holdGate().evaluate(chains, (S + 80) * 1000)).toEqual(frontierLags(chains, (S + 80) * 1000));
  });

  // S248 QN, the measured case (2026-12-08 live, Linea frozen at 32837852), exact chain timestamps: Linea 32837852 at
  // 04:01:13, 32837853 (its TRUE next block) at 04:03:13, 32837854 at 04:03:17; the 10 s head cache first saw 854, at
  // 04:03:20. The other four chains then caught up as captured: 04:01:51 at 04:03:25, 04:02:48 at 04:03:30, exactly
  // 04:03:17 from 04:03:35 on, while Linea's index stayed at 852.
  const L852 = 1_796_702_473, L853 = L852 + 120, L854 = L852 + 124;
  /** The state at wall second `w`: Linea indexed at 852, head 854 (its advance from 852 read at `adv`), the other
   * chains indexed through `others` (chain time), their heads at w - 1. `next853`: Linea's next-block read. */
  const dec8 = (w: number, others: number, opts: { lineaHead?: [number, number]; adv?: number; next853?: HeadBlock | null } = {}): ChainHead[] => {
    const [lhN, lhTs] = opts.lineaHead ?? [32_837_854, L854];
    const adv = opts.adv;
    const lineaHead = { block: { number: BigInt(lhN), timestamp: BigInt(lhTs) }, sinceReadMs: 0, ...(adv !== undefined ? { advance: { fromNumber: 32_837_852n, sinceMs: (w - adv) * 1000 } } : {}) };
    const out: ChainHead[] = [{ chain: "linea", indexed: { number: 32_837_852, timestamp: L852 }, head: lineaHead, next: opts.next853 === undefined ? { number: 32_837_853n, timestamp: BigInt(L853) } : opts.next853 }];
    const base: Record<string, number> = { optimism: 160_551_000, polygon: 98_664_000, base: 67_561_000, arbitrum: 531_309_000 };
    for (const [name, b] of Object.entries(base)) {
      const n = b + (others - L852); // one block per chain-second: only timestamps matter here
      out.push({ chain: name, indexed: { number: n, timestamp: others }, head: head(b + (w - 1 - L852), w - 1, 0), next: { number: BigInt(n + 1), timestamp: BigInt(others + 1) } });
    }
    return out;
  };
  /** As captured: the others' indexed chain time at 5 s reads after the advance (04:03:25, :30, :35 ...). */
  const caughtUp = (k: number) => [L852 + 38, L852 + 95][k - 1] ?? L854;
  /** Anchor the hold as on 2026-12-08: all current at 04:03:15 (Linea head still 852), the advance read at 04:03:20. */
  const dec8Hold = () => {
    const g = holdGate();
    const w0 = L852 + 122; // 04:03:15
    expect(ready(g.evaluate(dec8(w0, L852, { lineaHead: [32_837_852, L852] }), w0 * 1000))).toBe(true);
    const w1 = w0 + 5; // 04:03:20: Linea's head reads 854, the others still at 04:01:13 -> the hold starts
    g.evaluate(dec8(w1, L852, { adv: w1 }), w1 * 1000);
    return { g, w1 };
  };

  it("QN 145 s CASE: Linea frozen, the others STRICTLY past its true next block (853) -> 503 after the grace", () => {
    const { g, w1 } = dec8Hold();
    const reads = [];
    for (let k = 1; k <= 10; k++) {
      const w = w1 + 5 * k;
      reads.push({ w, lags: g.evaluate(dec8(w, caughtUp(k), { adv: w1 }), w * 1000) });
    }
    const firstBad = reads.find((r) => !ready(r.lags))!;
    expect(firstBad).toBeDefined();
    expect(firstBad.w - w1).toBeLessThanOrEqual(HEAD_ADVANCE_GRACE_SECONDS + 5); // the grace, then the next 5 s read
    expect(firstBad.lags.find((l) => l.chain === "linea")!.current).toBe(false);
    expect(reads.filter((r) => r.w >= firstBad.w).every((r) => !ready(r.lags))).toBe(true);
  });

  it("QN LEGITIMATE WAIT: Linea waiting for the others (not strictly past its next block) stays current", () => {
    const { g, w1 } = dec8Hold();
    // The others catch up to 853's timestamp exactly, never past it: Linea must wait for them, as after every gap.
    for (let k = 1; k <= 8; k++) {
      const w = w1 + 5 * k;
      const lags = g.evaluate(dec8(w, Math.min(L853, caughtUp(k)), { adv: w1 }), w * 1000);
      expect(lags.find((l) => l.chain === "linea")).toMatchObject({ current: true });
    }
  });

  it("QN READ FAILURE: Linea's next block unread (null) -> no rescue, the strict answer stands", () => {
    const run = (next853: HeadBlock | null | undefined) => {
      const { g, w1 } = dec8Hold();
      let lags: ReturnType<typeof frontierLags> = [], chains: ChainHead[] = [];
      for (let k = 1; k <= 3; k++) {
        const w = w1 + 5 * k; // the third read is past the R-S232-6 grace of the advance at w1
        chains = dec8(w, Math.min(L853, caughtUp(k)), { adv: w1, next853 });
        lags = g.evaluate(chains, w * 1000);
      }
      return { lags, strict: frontierLags(chains, (w1 + 15) * 1000) };
    };
    const failed = run(null);
    expect(failed.lags.find((l) => l.chain === "linea")).toEqual(failed.strict.find((l) => l.chain === "linea"));
    expect(failed.lags.find((l) => l.chain === "linea")!.current).toBe(false);
    // the same reads with the next-block read succeeding are held: the failure, not the state, made it 503
    expect(run(undefined).lags.find((l) => l.chain === "linea")!.current).toBe(true);
  });
});

describe("nextBlockCache (S248 QN)", () => {
  afterEach(() => vi.useRealTimers());

  it("CACHE HIT: a block read once is not read again", async () => {
    const read = vi.fn(async (_chain: string, n: bigint) => ({ number: n, timestamp: 1_000n + n }));
    const c = nextBlockCache(read);
    expect(await c.get("linea", 853n)).toEqual({ number: 853n, timestamp: 1_853n });
    expect(await c.get("linea", 853n)).toEqual({ number: 853n, timestamp: 1_853n });
    expect(read).toHaveBeenCalledTimes(1);
    await c.get("base", 853n); // keyed per chain
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("concurrent gets of one block share one read", async () => {
    let release!: (b: HeadBlock) => void;
    const read = vi.fn(() => new Promise<HeadBlock>((r) => (release = r)));
    const c = nextBlockCache(read);
    const a = c.get("linea", 1n), b = c.get("linea", 1n);
    release({ number: 1n, timestamp: 5n });
    expect(await a).toEqual(await b);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a failed read resolves null, is not kept, and is read again next time", async () => {
    let fail = true;
    const read = vi.fn(async (_c: string, n: bigint) => {
      if (fail) throw new Error("rpc down");
      return { number: n, timestamp: 9n };
    });
    const errors: string[] = [];
    const c = nextBlockCache(read, { onError: (ch) => errors.push(ch) });
    expect(await c.get("linea", 2n)).toBeNull();
    expect(errors).toEqual(["linea"]);
    fail = false;
    expect(await c.get("linea", 2n)).toEqual({ number: 2n, timestamp: 9n });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a read over NEXT_BLOCK_TIMEOUT_MS resolves null", async () => {
    vi.useFakeTimers();
    const c = nextBlockCache(() => new Promise<HeadBlock>(() => {}));
    const p = c.get("linea", 3n);
    await vi.advanceTimersByTimeAsync(NEXT_BLOCK_TIMEOUT_MS + 1);
    expect(await p).toBeNull();
  });
});

describe("R-S232-6 reopen pin (S249): a FROZEN index on the pre-advance head, the open row in head.ts", () => {
  // The open row (head.ts, "Open row, not fixed here"; S248, live 2026-12-08 01:28:00): right after a head advance the
  // grace calls a FROZEN chain current while its index sits exactly on the pre-advance head. At that instant nothing
  // the gate reads tells it from a batch that has not yet logged the block. These tests PIN that behaviour and its
  // bound. If a change makes the gate catch the freeze, they fail: update them deliberately, with the ruling.
  const T = T0 + 2_000;
  const LINEA_PRE = 32718635;
  const others = (w: number): ChainHead[] => [at("base", [62637000, w - 2], [62637040, w]), at("arbitrum", [527799000, w - 2], [527799030, w])];

  it("PIN: frozen at the pre-advance head is READ CURRENT inside the grace (identical inputs to GRACE PIN)", () => {
    const frozen: ChainHead = { chain: "linea", indexed: { number: LINEA_PRE, timestamp: T - 16 }, head: { ...head(LINEA_PRE + 1, T), advance: { fromNumber: BigInt(LINEA_PRE), sinceMs: 2_000 } } };
    const lags = frontierLags([frozen, ...others(T + 2)], (T + 2) * 1000);
    expect(lags[0]).toEqual({ chain: "linea", current: true, lagSeconds: 16 });
    expect(ready(lags)).toBe(true);
  });

  it("BOUND: the grace ends it, and the NEXT advance gives a frozen index no new grace (it is behind the new pre-advance head)", () => {
    const frozenAt = (headNumber: number, headTs: number, fromNumber: number, sinceMs: number): ChainHead => ({
      chain: "linea",
      indexed: { number: LINEA_PRE, timestamp: T - 16 },
      head: { ...head(headNumber, headTs), advance: { fromNumber: BigInt(fromNumber), sinceMs } },
    });
    // Grace spent, no further advance: 503.
    expect(frontierLags([frozenAt(LINEA_PRE + 1, T, LINEA_PRE, 12_001), ...others(T + 12)], (T + 12) * 1000)[0]).toMatchObject({ current: false });
    // Linea's next block seen by the next refresh: the advance is from LINEA_PRE + 1, which the frozen index never
    // reached, so the proviso fails at once: 503 with no second window.
    expect(frontierLags([frozenAt(LINEA_PRE + 2, T + 10, LINEA_PRE + 1, 0), ...others(T + 10)], (T + 10) * 1000)[0]).toMatchObject({ current: false });
  });

  it("END TO END through headCache, 1 s samples: one reopen window, at most the grace long, then 503 until the index moves", async () => {
    // Linea: block LINEA_PRE at T-16, the next at T, the one after at T+25 (a 25 s gap). The index froze on LINEA_PRE.
    // Base and Arbitrum advance every second and their index keeps up. The head cache refreshes every 10 s as hosted.
    let t = (T - 30) * 1000;
    const lineaHead = (w: number): HeadBlock => (w < T ? { number: BigInt(LINEA_PRE), timestamp: BigInt(T - 16) } : w < T + 25 ? { number: BigInt(LINEA_PRE + 1), timestamp: BigInt(T) } : { number: BigInt(LINEA_PRE + 2), timestamp: BigInt(T + 25) });
    const cache = headCache(async (chain) => {
      const w = Math.floor(t / 1000);
      return chain === "linea" ? lineaHead(w) : { number: BigInt(1_000_000 + w), timestamp: BigInt(w) };
    }, () => t);
    const currentAt: number[] = [];
    for (let w = T - 30; w <= T + 60; w++) {
      t = w * 1000;
      const [l, b, a] = await Promise.all([cache.head("linea"), cache.head("base"), cache.head("arbitrum")]);
      const lags = frontierLags(
        [
          { chain: "linea", indexed: { number: LINEA_PRE, timestamp: T - 16 }, head: l },
          { chain: "base", indexed: { number: 1_000_000 + w - 1, timestamp: w - 1 }, head: b },
          { chain: "arbitrum", indexed: { number: 1_000_000 + w - 1, timestamp: w - 1 }, head: a },
        ],
        t,
      );
      if (lags[0]!.current && w >= T) currentAt.push(w - T);
    }
    // Measured S249: samples 0..12 s after the advance is observed (13 samples, the 12 s grace inclusive).
    // The pinned defect: some samples after Linea's block T read current although the index is frozen...
    expect(currentAt.length).toBeGreaterThan(0);
    // ...all inside ONE window that starts at the observed advance and lasts at most the grace...
    const first = currentAt[0]!;
    expect(currentAt).toEqual(Array.from({ length: currentAt.length }, (_, i) => first + i));
    expect(currentAt.length).toBeLessThanOrEqual(HEAD_ADVANCE_GRACE_SECONDS + 1);
    // ...and nothing after it, through the next Linea block and 35 s beyond.
    expect(Math.max(...currentAt)).toBeLessThanOrEqual(first + HEAD_ADVANCE_GRACE_SECONDS);
  });
});
