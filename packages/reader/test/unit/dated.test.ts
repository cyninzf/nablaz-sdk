// R-S245-1 (S245): dated reads (src/api/dated.ts). (a) a dated answer's asOf is the served checkpoint's own time, never
// the clock; (b) a reader with no checkpoint to date has nothing to date (the door stays 503 {"ready":false}); (c) the
// current answer is untouched: nothing is added unless the front asked for a dated answer.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AS_OF_HEADER,
  CURRENT_HEADER,
  DATED_CACHE_CONTROL,
  GATE_DATED,
  GATE_HEADER,
  SERVE_DATED,
  SERVE_HEADER,
  datable,
  datedBody,
  datedCountAsOf,
  datedHeaders,
  datedRequested,
  servedAsOf,
} from "../../src/api/dated.ts";
import { countBody, liveCounter, type CountDeps } from "../../src/api/count.ts";
import { HISTORY_SETTLED_SECONDS } from "../../src/api/feed.ts";

const utc = (s: number | bigint) => new Date(Number(s) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
// A checkpoint far from the clock the tests set, so a clock-derived asOf could never pass.
const CHECKPOINT = { number: 523_296_543, timestamp: 1_764_201_230 }; // 2025-11-26T23:53:50Z
const CLOCK = Date.UTC(2026, 11, 6, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(CLOCK);
});
afterEach(() => vi.useRealTimers());

describe("wire names", () => {
  it("are fixed", () => {
    expect([GATE_HEADER, GATE_DATED, SERVE_HEADER, SERVE_DATED, CURRENT_HEADER, AS_OF_HEADER, DATED_CACHE_CONTROL]).toEqual([
      "x-nablaz-gate",
      "dated",
      "x-nablaz-serve",
      "dated",
      "nablaz-current",
      "nablaz-as-of",
      "no-store",
    ]);
  });
});

describe("datable: a reader that WAS current, every chain checkpointed", () => {
  const names = ["arbitrum", "base"];
  const both = { arbitrum: CHECKPOINT, base: { number: 39_000_000, timestamp: 1_764_201_229 } };
  it("Ponder ready and a checkpoint on every enabled chain", () => expect(datable(true, both, names)).toBe(true));
  it("(b) Ponder not ready (fresh deploy mid-backfill, index rebuild): not datable", () => expect(datable(false, both, names)).toBe(false));
  it("(b) /status unreadable: not datable", () => expect(datable(true, null, names)).toBe(false));
  it("(b) a chain with no checkpoint: not datable", () => expect(datable(true, { arbitrum: CHECKPOINT }, names)).toBe(false));
  it("no enabled chain: not datable", () => expect(datable(true, both, [])).toBe(false));
});

describe("(a) servedAsOf: the served checkpoint's own time, never the clock", () => {
  it("one chain (/read): its indexed block's timestamp", () => {
    const asOf = servedAsOf([CHECKPOINT]);
    expect(asOf).toBe(utc(CHECKPOINT.timestamp));
    expect(asOf).not.toBe(utc(Math.floor(Date.now() / 1000)));
  });
  it("several chains (/feed): the earliest indexed timestamp, everything at or before it indexed on every chain", () => {
    expect(servedAsOf([CHECKPOINT, { number: 1, timestamp: CHECKPOINT.timestamp - 7 }, { number: 2, timestamp: CHECKPOINT.timestamp + 3 }])).toBe(utc(CHECKPOINT.timestamp - 7));
  });
  it("does not move with the clock", () => {
    const before = servedAsOf([CHECKPOINT]);
    vi.setSystemTime(CLOCK + 86_400_000);
    expect(servedAsOf([CHECKPOINT])).toBe(before);
  });
  it("(b) nothing to date: a missing chain, no chains, or an invalid time is null (the door answers 503)", () => {
    expect(servedAsOf([CHECKPOINT, undefined])).toBeNull();
    expect(servedAsOf([])).toBeNull();
    expect(servedAsOf([{ number: 1, timestamp: -1 }])).toBeNull();
  });
});

describe("datedBody and datedHeaders", () => {
  it("current:false and asOf first, the answer's own members after, unchanged", () => {
    const body = { subject: "0xabc", chainId: 42161, asOfBlock: "523296543", facts: [{ a: 1 }], notes: ["n"] };
    const asOf = servedAsOf([CHECKPOINT])!;
    const d = datedBody(body, asOf);
    expect(Object.keys(d)).toEqual(["current", "asOf", ...Object.keys(body)]);
    expect(d).toEqual({ current: false, asOf, ...body });
    const { current, asOf: a, ...rest } = d;
    expect([current, a]).toEqual([false, utc(CHECKPOINT.timestamp)]);
    expect(JSON.stringify(rest)).toBe(JSON.stringify(body));
  });
  it("the header echoes the body (L4: the body is the contract); never cached", () => {
    expect(datedHeaders("2025-11-26T23:53:50Z")).toEqual({ "cache-control": "no-store", "nablaz-current": "false", "nablaz-as-of": "2025-11-26T23:53:50Z" });
  });
  it("(c) only the front's dated request asks for it: no header, any other value, answers as before", () => {
    expect(datedRequested(SERVE_DATED)).toBe(true);
    expect([datedRequested(undefined), datedRequested(null), datedRequested(""), datedRequested("1"), datedRequested("Dated")]).toEqual([false, false, false, false, false]);
  });
});

describe("GET /count dated: the live count's own cutoff", () => {
  // A record of one item per day on one chain, the checkpoint at CHECKPOINT.timestamp.
  function counter(ready = true) {
    const deps: CountDeps = {
      chainIds: [42161],
      now: () => Date.now(),
      log: () => {},
      ready: async () => ready,
      cutoff: async () => BigInt(CHECKPOINT.timestamp) - BigInt(HISTORY_SETTLED_SECONDS),
      first: async () => BigInt(CHECKPOINT.timestamp) - 10n * 86_400n,
      count: async (t, from, to) => (t === "vault_payments" ? [{ chain_id: 42161, n: Number((to - from) / 86_400n) }] : []),
    };
    return liveCounter(deps);
  }

  it("(a) counted: asOf is the cutoff the count was counted through (the checkpoint minus the settled hour), never the clock", async () => {
    const c = counter();
    for (let i = 0; i < 50 && !c.snapshot().ready; i++) await c.step();
    const live = c.snapshot();
    expect(live.ready).toBe(true);
    const asOf = datedCountAsOf(live);
    expect(asOf).toBe(utc(CHECKPOINT.timestamp - HISTORY_SETTLED_SECONDS));
    expect(asOf).toBe(live.ready ? live.asOf.cutoffUtc : "unreachable");
    expect(asOf).not.toBe(utc(Math.floor(Date.now() / 1000)));
    // The dated /count body: the S236 body unchanged after current:false and asOf.
    const { body } = countBody(live);
    const d = datedBody(body, asOf!);
    expect(Object.keys(d)).toEqual(["current", "asOf", "live", "dated"]);
    expect(JSON.stringify({ live: d.live, dated: d.dated })).toBe(JSON.stringify(body));
  });

  it("(b) warming (no counted cutoff yet): nothing to date, null (the door answers 503 {\"ready\":false})", async () => {
    expect(datedCountAsOf(counter().snapshot())).toBeNull();
    const notReady = counter(false);
    await notReady.step();
    expect(datedCountAsOf(notReady.snapshot())).toBeNull();
  });
});
