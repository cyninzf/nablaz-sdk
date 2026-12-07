// S213 B1 / R-S232-2 / R-S232-6: the readiness head gate (src/api/head.ts): the omnichain-frontier rule, its stall
// detector and the head-advance grace,
// the bounded-index rule, and the cached head
// (refreshed no more often than every HEAD_REFRESH_MS, one call in flight per chain, a failed refresh falling back
// to a head read within HEAD_STALE_MS).

import { afterEach, describe, expect, it, vi } from "vitest";
import { HEAD_ADVANCE_GRACE_SECONDS, HEAD_REFRESH_MS, HEAD_STALE_MS, HEAD_STALL_SECONDS, HEAD_TOLERANCE_SECONDS, boundedLag, endBlockOf, frontierLags, headCache, headGateCauseLine, omnichainFrontier, type ChainHead, type HeadBlock } from "../../src/api/head";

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
