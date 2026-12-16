// S251: the grounding reads split a range only when the RPC refuses it for its size; any other error fails at once,
// so a rate limit or an auth failure never fans out into a call per block.
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { isRangeRefusal, transfersFrom } from "../../src/api/grounding-rpc";

const fake = (fail: (from: bigint, to: bigint) => Error | null) => {
  const calls: [bigint, bigint][] = [];
  const client = {
    request: async ({ params }: { params: [{ fromBlock: string; toBlock: string }] }) => {
      const from = BigInt(params[0].fromBlock), to = BigInt(params[0].toBlock);
      calls.push([from, to]);
      const e = fail(from, to);
      if (e) throw e;
      return [];
    },
  } as unknown as PublicClient;
  return { client, calls };
};
const RATER = "0x00000000000000000000000000000000000000a1";

describe("S251: getLogs splits only on a range refusal", () => {
  it("a rate limit fails after one call, never splitting", async () => {
    const { client, calls } = fake(() => Object.assign(new Error("HTTP request failed. Status: 429"), { code: 429 }));
    await expect(transfersFrom(client, 8453, RATER, 0n, 1023n)).rejects.toThrow(/429/);
    expect(calls).toHaveLength(1);
  });
  it("a range refusal halves until the RPC accepts", async () => {
    const { client, calls } = fake((from, to) => (to - from > 255n ? new Error("query returned more than 10000 results") : null));
    await expect(transfersFrom(client, 8453, RATER, 0n, 1023n)).resolves.toEqual([]);
    expect(calls.length).toBe(1 + 2 + 4); // 1024 → 2×512 → 4×256
  });
  it("what counts as a range refusal", () => {
    for (const m of ["query returned more than 10000 results", "Log response size exceeded.", "block range is too wide", "exceed maximum block range: 5000"])
      expect(isRangeRefusal(new Error(m)), m).toBe(true);
    // S251 B5: -32005 alone is not a range refusal (providers use it for rate limits); with range text it is.
    expect(isRangeRefusal(Object.assign(new Error("x"), { code: -32005 }))).toBe(false);
    expect(isRangeRefusal(Object.assign(new Error("query returned more than 10000 results"), { code: -32005 }))).toBe(true);
    for (const m of ["HTTP request failed. Status: 401", "fetch failed", "execution reverted"]) expect(isRangeRefusal(new Error(m)), m).toBe(false);
  });
});
