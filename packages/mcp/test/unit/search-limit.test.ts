// S255 search hardening, the front's part (src/search-limits.ts): one per-caller search budget shared by GET /search and
// search_record, refused with 429 and Retry-After (and the same words from the tool); every 429 of the front carries
// Retry-After; a reader search timeout (503, marked) answered with the reader's own words, never as an internal error
// and never as an empty result. The reader's part is packages/reader/test/unit/search-hardening.test.ts.

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { READER_READY_PATH, SEARCH_TOOL, SEARCH_TOOL_DESCRIPTION, readServer } from "../../src/server.ts";
import { DEFAULT_RATE_LIMIT_PER_MIN, readHttpServer } from "../../src/http.ts";
import { SEARCH_RATE_LIMIT_PER_MIN, SEARCH_REFUSALS, SEARCH_TIMEOUT_ERROR, SEARCH_TIMEOUT_HEADER, SEARCH_TIMEOUT_MARK, searchLimitText, windowLimiter } from "../../src/search-limits.ts";
import * as readerSearch from "../../../reader/src/api/search.ts";

const BODY = `{"query":{},"chains":[8453],"asOfBlock":{"8453":"39000000"},"facts":[],"more":false,"notes":[]}`;
let stub: Server;
let base: string;
const seen: string[] = [];
let timeout: false | true | "deadline" | "busy" | "bogus" = false;

beforeAll(async () => {
  stub = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === READER_READY_PATH) return res.writeHead(200).end("");
    if (req.url!.startsWith("/search?") && timeout) {
      const why = timeout === true ? SEARCH_TIMEOUT_MARK : timeout;
      const words = (readerSearch.SEARCH_REFUSALS as Record<string, string>)[why] ?? "driver: secret detail";
      return res.writeHead(503, { "content-type": "application/json", [SEARCH_TIMEOUT_HEADER]: why }).end(JSON.stringify({ error: words, reason: why }));
    }
    if (req.url!.startsWith("/search?unmarked")) return res.writeHead(503, { "content-type": "text/plain" }).end("driver: connection to 10.0.0.1 lost");
    if (req.url!.startsWith("/search?")) return res.writeHead(200, { "content-type": "application/json" }).end(BODY);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => stub.close(() => r())));
beforeEach(() => {
  seen.length = 0;
  timeout = false;
});

async function front(opts: Parameters<typeof readHttpServer>[0], f: (url: string) => Promise<void>) {
  const server = readHttpServer({ readerUrl: base, searchEnabled: true, clientIpHeader: "x-client", ...opts });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await f(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}
const Q = "/search?from=2026-11-01&to=2026-11-30";
const as = (ip: string) => ({ headers: { "x-client": ip } });

/** One search_record call over the front's POST /mcp (stateless, JSON responses), as caller `ip`. */
async function mcpSearch(url: string, ip: string) {
  const r = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-client": ip },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: SEARCH_TOOL, arguments: { from: "2026-11-01", to: "2026-11-30" } } }),
  });
  const j = (await r.json()) as { result?: { isError?: boolean; content: { text: string }[] } };
  return { status: r.status, isError: j.result?.isError ?? false, texts: (j.result?.content ?? []).map((c) => c.text) };
}

describe("the limiter (search-limits.ts windowLimiter)", () => {
  it("allows perMin a window per key, then answers the whole seconds to the window's end; a new window starts afresh", () => {
    let now = 1_000_000;
    const allow = windowLimiter(2, () => now);
    expect([allow("a"), allow("a"), allow("b")]).toEqual([0, 0, 0]);
    now += 15_500;
    expect(allow("a")).toBe(45); // 44.5 s left, rounded up
    now += 44_400;
    expect(allow("a")).toBe(1); // never 0 while refused
    now += 100;
    expect(allow("a")).toBe(0);
  });
  it(`the search budget is ${SEARCH_RATE_LIMIT_PER_MIN} a minute, within the front's ${DEFAULT_RATE_LIMIT_PER_MIN}`, () => {
    expect(SEARCH_RATE_LIMIT_PER_MIN).toBe(10);
    expect(SEARCH_RATE_LIMIT_PER_MIN).toBeLessThan(DEFAULT_RATE_LIMIT_PER_MIN);
    expect(searchLimitText(42)).toBe("search rate limit exceeded: at most 10 searches a minute per caller (GET /search and search_record together); try again in 42 s");
  });
});

describe("GET /search: per caller, 429 with Retry-After", () => {
  it(`the ${SEARCH_RATE_LIMIT_PER_MIN + 1}th search of a caller in a minute is refused, the reader not asked; another caller is not`, async () => {
    await front({}, async (url) => {
      for (let i = 0; i < SEARCH_RATE_LIMIT_PER_MIN; i++) expect((await fetch(`${url}${Q}`, as("1.1.1.1"))).status).toBe(200);
      const asked = seen.length;
      const r = await fetch(`${url}${Q}`, as("1.1.1.1"));
      expect(r.status).toBe(429);
      const wait = Number(r.headers.get("retry-after"));
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(60);
      expect(await r.json()).toEqual({ error: searchLimitText(wait) });
      expect(seen.length).toBe(asked);
      expect((await fetch(`${url}${Q}`, as("2.2.2.2"))).status).toBe(200);
    });
  });
  it("other doors are not spent by searches: /read and /ready still answer for that caller", async () => {
    await front({ searchRateLimitPerMin: 1 }, async (url) => {
      expect((await fetch(`${url}${Q}`, as("3.3.3.3"))).status).toBe(200);
      expect((await fetch(`${url}${Q}`, as("3.3.3.3"))).status).toBe(429);
      expect((await fetch(`${url}/ready`, as("3.3.3.3"))).status).toBe(200);
    });
  });
  it("every 429 of the front carries Retry-After, the global limit's too", async () => {
    await front({ rateLimitPerMin: 1 }, async (url) => {
      await fetch(`${url}/ready`, as("4.4.4.4"));
      const r = await fetch(`${url}/ready`, as("4.4.4.4"));
      expect(r.status).toBe(429);
      expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("search_record: the same budget as GET /search", () => {
  it("over the front, a caller's searches at either door count together; past it the tool says 429 and when to retry", async () => {
    await front({ searchRateLimitPerMin: 3 }, async (url) => {
      expect((await fetch(`${url}${Q}`, as("5.5.5.5"))).status).toBe(200);
      expect((await mcpSearch(url, "5.5.5.5")).isError).toBe(false);
      expect((await fetch(`${url}${Q}`, as("5.5.5.5"))).status).toBe(200);
      const asked = seen.length;
      const r = await mcpSearch(url, "5.5.5.5");
      expect(r.isError).toBe(true);
      expect(r.texts[0]).toMatch(/^GET \/search: HTTP 429 \(retry after \d+ s\)$/);
      expect(r.texts[1]).toMatch(/^search rate limit exceeded: at most 3 searches a minute per caller/);
      expect(seen.length).toBe(asked); // the reader was not asked
      expect((await mcpSearch(url, "6.6.6.6")).isError).toBe(false);
    });
  });
  it("without a budget (stdio, a local process) there is no limit", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await readServer({ readerUrl: base, searchEnabled: true }).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    for (let i = 0; i < SEARCH_RATE_LIMIT_PER_MIN + 2; i++) expect((await client.callTool({ name: SEARCH_TOOL, arguments: { from: "2026-11-01", to: "2026-11-30" } })).isError).toBeFalsy();
  });
  it("its description states the window rule, the time limit and the per-caller limit", () => {
    expect(SEARCH_TOOL_DESCRIPTION).toContain("An amount or a prefix without a window is refused");
    expect(SEARCH_TOOL_DESCRIPTION).toContain("Each database statement of a search is stopped after three seconds, and the whole search after ten; either is answered as an error asking for narrower dates, never as an empty result");
    expect(SEARCH_TOOL_DESCRIPTION).not.toContain("more than 3 s");
    expect(readerSearch.SEARCH_DEADLINE_MS).toBe(10_000);
    expect(SEARCH_TOOL_DESCRIPTION).toContain("limited per caller (10 a minute)");
    expect(readerSearch.SEARCH_TIMEOUT_MS).toBe(3_000);
  });
});

describe("a reader search timeout", () => {
  it("the front's words are the reader's", () => {
    expect(SEARCH_TIMEOUT_ERROR).toBe(readerSearch.SEARCH_TIMEOUT_ERROR);
    expect([SEARCH_TIMEOUT_HEADER, SEARCH_TIMEOUT_MARK]).toEqual([readerSearch.SEARCH_TIMEOUT_HEADER, readerSearch.SEARCH_TIMEOUT_MARK]);
  });
  it("GET /search: 503 with the timeout words, not internal error, not an empty result", async () => {
    timeout = true;
    await front({}, async (url) => {
      const r = await fetch(`${url}${Q}`, as("7.7.7.7"));
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: SEARCH_TIMEOUT_ERROR, reason: "timeout" });
    });
  });
  it("an unmarked reader 5xx is still the fixed internal error, its body never relayed", async () => {
    await front({}, async (url) => {
      const r = await fetch(`${url}/search?unmarked=1`, as("8.8.8.8"));
      expect(r.status).toBe(503);
      expect(await r.text()).toBe(`{"error":"internal error"}`);
    });
  });
  it("search_record: an error with the timeout words, never a found-nothing answer", async () => {
    timeout = true;
    await front({}, async (url) => {
      const r = await mcpSearch(url, "9.9.9.9");
      expect(r).toMatchObject({ isError: true, texts: ["GET /search: HTTP 503 (timeout)", SEARCH_TIMEOUT_ERROR] });
    });
  });
});

describe("the reader's other refusals: past the deadline, busy (S255)", () => {
  it("the front's words are the reader's, for every refusal", () => {
    expect(SEARCH_REFUSALS).toEqual(readerSearch.SEARCH_REFUSALS);
  });
  for (const why of ["deadline", "busy"] as const)
    it(`${why}: GET /search answers 503 with the reader's words${why === "busy" ? " and Retry-After" : ""}; search_record says which`, async () => {
      timeout = why;
      await front({}, async (url) => {
        const r = await fetch(`${url}${Q}`, as(`10.0.0.${why.length}`));
        expect(r.status).toBe(503);
        expect(await r.json()).toEqual({ error: SEARCH_REFUSALS[why], reason: why });
        expect(r.headers.get("retry-after")).toBe(why === "busy" ? "2" : null);
        expect(await mcpSearch(url, `10.0.1.${why.length}`)).toMatchObject({ isError: true, texts: [`GET /search: HTTP 503 (${why})`, SEARCH_REFUSALS[why]] });
      });
    });
  it("a mark the front does not know is an internal error, its body never relayed", async () => {
    timeout = "bogus";
    await front({}, async (url) => {
      const r = await fetch(`${url}${Q}`, as("10.0.2.1"));
      expect(await r.text()).toBe(`{"error":"internal error"}`);
    });
  });
});

describe("search_record amounts are decimal strings only (S255)", () => {
  async function local() {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await readServer({ readerUrl: base, searchEnabled: true }).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    return client;
  }
  const W = { from: "2026-11-01", to: "2026-11-30" };
  it("a JSON number is refused, and the reader is never asked", async () => {
    const client = await local();
    for (const args of [{ ...W, amountMin: 1, amountMax: "1" }, { ...W, amountMin: "1", amountMax: 1.25 }, { ...W, amountMin: 9007199254740993, amountMax: 9007199254740993 }]) {
      const r = await client.callTool({ name: SEARCH_TOOL, arguments: args }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }));
      expect(r.isError, JSON.stringify(args)).toBe(true);
    }
    expect(seen.filter((u) => u.startsWith("/search"))).toEqual([]);
  });
  it("above 2^53 the decimal string reaches the reader digit for digit (a number would arrive as 9007199254740992)", async () => {
    const client = await local();
    const big = "9007199254740993"; // 2^53 + 1: no JSON number can carry it
    expect(Number(big)).toBe(9007199254740992);
    const r = await client.callTool({ name: SEARCH_TOOL, arguments: { ...W, token: "0x" + "ab".repeat(20), amountMin: big, amountMax: "11258999068426241" } });
    expect(r.isError).toBeFalsy();
    expect(seen.find((u) => u.startsWith("/search"))).toBe(`/search?from=2026-11-01&to=2026-11-30&amountMin=${big}&amountMax=11258999068426241&token=0x${"ab".repeat(20)}`);
  });
  it("only digits with at most one point: no sign, exponent, blank or comma", async () => {
    const client = await local();
    for (const v of ["-1", "1e3", " 1", "1,000", "1.", ".5", "0x10", ""]) {
      const r = await client.callTool({ name: SEARCH_TOOL, arguments: { ...W, amountMin: v, amountMax: v } }).catch((e: Error) => ({ isError: true, thrown: e.message }));
      expect(r.isError, v).toBe(true);
    }
    expect(seen.filter((u) => u.startsWith("/search"))).toEqual([]);
  });
});

describe("search_record follows the search switch (S255)", () => {
  it("readServer without searchEnabled offers only read_subject; a search_record call is an unknown tool, the reader not asked", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await readServer({ readerUrl: base }).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["read_subject"]);
    const r = await client.callTool({ name: SEARCH_TOOL, arguments: { from: "2026-11-01", to: "2026-11-02" } }).catch((e: Error) => ({ isError: true, thrown: e.message }));
    expect(r.isError).toBe(true);
    expect(seen).toEqual([]);
  });
  it("the HTTP front with search off: tools/list over POST /mcp does not name search_record", async () => {
    await front({ searchEnabled: false }, async (url) => {
      const r = await fetch(`${url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-client": "10.0.3.1" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      const j = (await r.json()) as { result: { tools: { name: string }[] } };
      expect(j.result.tools.map((t) => t.name)).toEqual(["read_subject"]);
    });
  });
});
