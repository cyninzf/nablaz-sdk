// S255 round 2, items 6 and 7: the tool's arguments go through the front to a reader that parses them with the
// reader's own parseSearch (packages/reader/src/api/search.ts), so a value is checked end to end: 78 raw digits are
// searched exactly and 79 refused; 12 whole dollar digits searched and 13 refused. The reader's marked not-ready and
// off 503s are answered as not ready on both doors, never as an internal error; a search's readiness check has its own
// short limit. And the stdio entry point (main.ts), in both flag states: on, search_record reaches the reader and
// returns its body byte for byte; off, the tool does not exist and the reader is never asked.

import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { READER_READY_PATH, READ_TOOL, SEARCH_INPUT, SEARCH_TOOL, readServer, searchPath } from "../../src/server.ts";
import { readHttpServer } from "../../src/http.ts";
import { SEARCH_READY_TIMEOUT_MS, SEARCH_UNAVAILABLE, searchFlagMismatch } from "../../src/search-limits.ts";
import * as reader from "../../../reader/src/api/search.ts";

const SERVED = [42161, 8453, 137, 10, 59144];
const TOKEN = "0x1111111111111111111111111111111111111111"; // not on the verified-standard list: amounts in raw units
const W = { from: "2026-11-01", to: "2026-11-02" };
const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const NODE_ARGS = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];

let stub: Server;
let base: string;
const seen: string[] = [];
let mode: "parse" | "off" | "not-ready" | "slow-ready" = "parse";

/** A reader stub whose GET /search is the reader's own parser: 400 with its error, or 200 with what it understood. */
beforeAll(async () => {
  stub = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === READER_READY_PATH) {
      if (mode === "slow-ready") return; // never answers
      return res.writeHead(200).end("");
    }
    const u = new URL(req.url!, "http://x");
    if (u.pathname !== "/search") return res.writeHead(404).end();
    if (mode === "off" || mode === "not-ready")
      return res.writeHead(503, { "content-type": "application/json", [reader.SEARCH_TIMEOUT_HEADER]: mode }).end(`{"ready":false}`);
    const params: Record<string, string[]> = {};
    for (const [k, v] of u.searchParams) params[k] = [...(params[k] ?? []), v];
    const q = reader.parseSearch(params, SERVED);
    if ("error" in q) return res.writeHead(q.status ?? 400, { "content-type": "application/json" }).end(JSON.stringify({ error: q.error }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ chains: q.chains, asOfBlock: {}, facts: [], more: false, amount: q.amount && { min: String(q.amount.min), max: String(q.amount.max) }, unit: q.unit }));
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => stub.close(() => r())));
beforeEach(() => {
  seen.length = 0;
  mode = "parse";
});

async function tool() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await readServer({ readerUrl: base, searchEnabled: true }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const texts = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { type: string; text: string }[]).map((c) => c.text);
const call = async (args: Record<string, unknown>) => {
  const c = await tool();
  try {
    return await c.callTool({ name: SEARCH_TOOL, arguments: args });
  } finally {
    await c.close();
  }
};

describe("7. amounts round-trip through the front to the reader's parser (S255 round 2)", () => {
  const digits = (n: number) => "9".repeat(n);
  it("78 raw digits are searched exactly (no rounding anywhere); 79 are refused by the reader", async () => {
    const ok = await call({ ...W, token: TOKEN, amountMin: digits(78), amountMax: digits(78) });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(texts(ok)[1]!)).toMatchObject({ unit: "token-units", amount: { min: digits(78), max: digits(78) } });
    const no = await call({ ...W, token: TOKEN, amountMin: digits(79), amountMax: digits(79) });
    expect(no.isError).toBe(true);
    expect(texts(no)).toEqual(["GET /search: HTTP 400", JSON.stringify({ error: "amountMin must be an integer in the token's smallest unit" })]);
  });
  it("12 whole dollar digits are searched (as 18-digit USDC units); 13 are refused by the reader", async () => {
    const ok = await call({ ...W, amountMin: `${digits(12)}.5`, amountMax: `${digits(12)}.5` });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(texts(ok)[1]!)).toMatchObject({ unit: "usd", amount: { min: `${digits(12)}500000`, max: `${digits(12)}500000` } });
    const no = await call({ ...W, amountMin: digits(13), amountMax: digits(13) });
    expect(no.isError).toBe(true);
    expect(texts(no)[1]).toBe(JSON.stringify({ error: "amountMin must be dollars, at most 6 decimals (for example 12 or 0.01)" }));
  });
  it("the same values through the HTTP front's GET /search: the reader's 200 and 400, relayed as they are", async () => {
    const front = readHttpServer({ readerUrl: base, searchEnabled: true });
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
    try {
      for (const [args, status] of [
        [{ ...W, token: TOKEN, amountMin: digits(78), amountMax: digits(78) }, 200],
        [{ ...W, token: TOKEN, amountMin: digits(79), amountMax: digits(79) }, 400],
        [{ ...W, amountMin: digits(12), amountMax: digits(12) }, 200],
        [{ ...W, amountMin: digits(13), amountMax: digits(13) }, 400],
      ] as const) {
        expect(SEARCH_INPUT.safeParse(args).success).toBe(true); // the tool's own schema lets each through: the reader decides
        const r = await fetch(`${url}${searchPath(args)}`);
        expect(r.status, JSON.stringify(args)).toBe(status);
      }
    } finally {
      await new Promise<void>((r) => front.close(() => r()));
    }
  });
});

describe("6. the reader's not-ready and off 503s are marked, and answered as not ready (S255 round 2)", () => {
  it("the marks are the reader's own", () => {
    expect([...SEARCH_UNAVAILABLE]).toEqual([...reader.SEARCH_UNAVAILABLE]);
  });
  for (const m of ["not-ready", "off"] as const) {
    it(`${m}: search_record answers {"ready":false}; GET /search answers 503 {"ready":false}; never "internal error"`, async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      mode = m;
      try {
        const r = await call(W);
        expect(r.isError).toBe(true);
        expect(texts(r)).toEqual([`GET /search: HTTP 503 {"ready":false}`, `{"ready":false}`]);
        const front = readHttpServer({ readerUrl: base, searchEnabled: true });
        await new Promise<void>((res) => front.listen(0, "127.0.0.1", res));
        try {
          const h = await fetch(`http://127.0.0.1:${(front.address() as { port: number }).port}${searchPath(W)}`);
          expect([h.status, await h.text()]).toEqual([503, `{"ready":false}`]);
        } finally {
          await new Promise<void>((res) => front.close(() => res()));
        }
        const lines = log.mock.calls.map((c) => String(c[0]));
        expect(lines.some((l) => l.includes("internal error") || l.startsWith("reader 503"))).toBe(false);
        // A flag mismatch is logged on each door; a missing checkpoint is not a fault.
        expect(lines.filter((l) => l === searchFlagMismatch("search_record") || l === searchFlagMismatch("GET /search"))).toHaveLength(m === "off" ? 2 : 0);
      } finally {
        log.mockRestore();
      }
    });
  }
});

describe("2. the front's readiness wait for a search has its own short limit (S255 round 2)", () => {
  it(`a readiness check that does not answer is "the reader did not answer" after about ${SEARCH_READY_TIMEOUT_MS} ms; the search is not relayed`, async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mode = "slow-ready";
    try {
      const s = Date.now();
      const r = await call(W);
      expect(texts(r)).toEqual(["the reader did not answer"]);
      expect(Date.now() - s).toBeLessThan(SEARCH_READY_TIMEOUT_MS + 1_000);
      expect(seen.some((u) => u.startsWith("/search"))).toBe(false);
    } finally {
      log.mockRestore();
    }
  }, 10_000);
});

describe("7. the stdio entry point in both flag states (S255 round 2)", () => {
  async function overStdio(search: string | undefined) {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), NABLAZ_READER_URL: base };
    delete env.NABLAZ_SEARCH;
    if (search !== undefined) env.NABLAZ_SEARCH = search;
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...NODE_ARGS, MAIN], env, stderr: "pipe" }));
    return client;
  }
  it("NABLAZ_SEARCH=on: search_record reaches the reader through stdio and returns its body byte for byte", async () => {
    const c = await overStdio("on");
    try {
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual([READ_TOOL, SEARCH_TOOL]);
      const r = await c.callTool({ name: SEARCH_TOOL, arguments: { ...W, token: TOKEN, amountMin: "9".repeat(78), amountMax: "9".repeat(78) } });
      expect(r.isError).toBeFalsy();
      const direct = await (await fetch(`${base}${searchPath({ ...W, token: TOKEN, amountMin: "9".repeat(78), amountMax: "9".repeat(78) })}`)).text();
      expect(texts(r)[1]).toBe(direct);
      expect(seen.filter((u) => u.startsWith("/search?"))).toHaveLength(2); // the tool's, then the direct one
    } finally {
      await c.close();
    }
  }, 30_000);
  it("NABLAZ_SEARCH unset or anything but on: no search_record, a call to it is an error, the reader is never asked", async () => {
    for (const flag of [undefined, "off", "ON"]) {
      const c = await overStdio(flag);
      try {
        expect((await c.listTools()).tools.map((t) => t.name), String(flag)).toEqual([READ_TOOL]);
        const r = await c.callTool({ name: SEARCH_TOOL, arguments: W }).catch((e: Error) => ({ isError: true, thrown: e.message }));
        expect(r.isError, String(flag)).toBe(true);
        expect(seen.filter((u) => u.startsWith("/search")), String(flag)).toEqual([]);
      } finally {
        await c.close();
      }
    }
  }, 60_000);
});
