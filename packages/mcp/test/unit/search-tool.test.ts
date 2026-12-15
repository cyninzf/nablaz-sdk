// S254 record search, the MCP and HTTP halves (packages/reader/src/api/search.ts is the reader's): the search_record tool
// beside read_subject, with GET /search's parameters and nothing else (no name parameter), a description that says it
// matches amounts, dates, tokens and address prefixes and never names, the reader's body returned byte for byte, and the
// front's GET /search: off unless searchEnabled, on behind the strict readiness gate, counted at its own door, and
// under the same per-IP rate limit as every other request.

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { GATE_DATED, GATE_HEADER, READER_READY_PATH, SEARCH_TOOL, SEARCH_TOOL_DESCRIPTION, readServer, searchPath } from "../../src/server.ts";
import { SEARCH_ENV, SEARCH_PATH, readHttpServer } from "../../src/http.ts";
import { DOOR_HEADER } from "../../src/caller.ts";
import { bannedHits } from "../../../reader/lib/wording.ts";
import * as readerSearch from "../../../reader/src/api/search.ts";

// Not the reader's formatting on purpose: the body must come back byte for byte.
const BODY = `{"query":{"from":"2026-10-25","to":"2026-10-25","amountMin":"0.01","amountMax":"0.01"},"chains":[42161, 8453],"asOfBlock":{"42161":"530000000","8453":"39000000"},"facts":[{"source":"nablaz:vault_payment"}],"more":false,"notes":[]}`;
const BAD = `{"error":"counterparty must have at least 6 hex characters after 0x"}`;

let stub: Server;
let base: string;
const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
let ready: "ready" | "dated" | "not" = "ready";

beforeAll(async () => {
  stub = createServer((req, res) => {
    seen.push({ url: req.url!, headers: req.headers });
    if (req.url === READER_READY_PATH) {
      if (ready === "ready") return res.writeHead(200).end("");
      return res.writeHead(503, ready === "dated" ? { [GATE_HEADER]: GATE_DATED } : {}).end("Indexed head is not current");
    }
    if (req.url!.startsWith("/search?") && req.url!.endsWith("counterparty=0xabc")) return res.writeHead(400, { "content-type": "application/json" }).end(BAD);
    if (req.url!.startsWith("/search?")) return res.writeHead(200, { "content-type": "application/json" }).end(BODY);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => stub.close(() => r())));
beforeEach(() => {
  seen.length = 0;
  ready = "ready";
});

async function connected() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await readServer({ readerUrl: base, searchEnabled: true }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const texts = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { type: string; text: string }[]).map((c) => c.text);

describe("search_record", () => {
  it("is listed beside read_subject, read-only, with GET /search's parameters and no name parameter", async () => {
    const tool = (await (await connected()).listTools()).tools.find((t) => t.name === SEARCH_TOOL)!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    const props = Object.keys(tool.inputSchema.properties ?? {}).sort();
    expect(props).toEqual(["amountMax", "amountMin", "chainId", "counterparty", "from", "to", "token"]);
    expect(props.some((p) => /name|query|q|text|company/i.test(p))).toBe(false);
    // The reader's own parameter list, in its names (chainId is the reader's chain).
    expect(props.map((p) => (p === "chainId" ? "chain" : p)).sort()).toEqual([...readerSearch.SEARCH_PARAMS].sort());
  });

  it("says plainly that it matches amounts, dates, tokens and address prefixes, not names, and states the bounds", () => {
    expect(SEARCH_TOOL_DESCRIPTION).toContain("it matches only amounts, dates, tokens and address prefixes, never names");
    expect(SEARCH_TOOL_DESCRIPTION).toContain("at most 31 days");
    expect(SEARCH_TOOL_DESCRIPTION).toContain("at least 6 hex characters");
    expect(SEARCH_TOOL_DESCRIPTION).toContain("1.25 times amountMin");
    expect(SEARCH_TOOL_DESCRIPTION).toContain("at most 20");
    expect(bannedHits(SEARCH_TOOL_DESCRIPTION)).toEqual([]);
    // The bounds it states are the reader's.
    expect(readerSearch.SEARCH_MAX_WINDOW_DAYS).toBe(31);
    expect(readerSearch.SEARCH_MIN_PREFIX).toBe(6);
    expect(readerSearch.SEARCH_LIMIT).toBe(20);
    expect([readerSearch.SEARCH_AMOUNT_RATIO.num, readerSearch.SEARCH_AMOUNT_RATIO.den]).toEqual([5n, 4n]);
  });

  it("rejects a name argument: the schema is strict, and the reader is never asked", async () => {
    const r = await (await connected()).callTool({ name: SEARCH_TOOL, arguments: { name: "Acme Corp", from: "2026-10-25", to: "2026-10-25" } });
    expect(r.isError).toBe(true);
    expect(texts(r).join("\n")).toMatch(/name/);
    expect(seen.filter((s) => s.url.startsWith("/search"))).toEqual([]);
  });

  it("calls GET /search with the reader's parameter names and returns the body byte for byte after one line", async () => {
    const r = await (await connected()).callTool({ name: SEARCH_TOOL, arguments: { from: "2026-10-25", to: "2026-10-25", amountMin: "0.01", amountMax: "0.01" } });
    expect(r.isError).toBeFalsy();
    expect(seen.map((s) => s.url)).toEqual([READER_READY_PATH, "/search?from=2026-10-25&to=2026-10-25&amountMin=0.01&amountMax=0.01"]);
    expect(texts(r)).toEqual(["1 fact found; chain 42161 as of block 530000000, chain 8453 as of block 39000000", BODY]);
  });

  it("maps chainId to chain and passes token and counterparty as given", () => {
    expect(searchPath({ chainId: 42161, token: "USDC", counterparty: "0x46414c", from: "2026-10-01", to: "2026-10-31" })).toBe(
      "/search?chain=42161&from=2026-10-01&to=2026-10-31&token=USDC&counterparty=0x46414c",
    );
  });

  it("relays a reader 400 as an error with the reader's own body", async () => {
    const r = await (await connected()).callTool({ name: SEARCH_TOOL, arguments: { counterparty: "0xabc", from: "2026-10-25", to: "2026-10-25" } });
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(["GET /search: HTTP 400", BAD]);
  });

  it('answers {"ready":false} and reads nothing when the reader is not ready, or only datable (no dated search)', async () => {
    for (const state of ["not", "dated"] as const) {
      ready = state;
      seen.length = 0;
      const r = await (await connected()).callTool({ name: SEARCH_TOOL, arguments: { from: "2026-10-25", to: "2026-10-25" } });
      expect(r.isError).toBe(true);
      expect(texts(r)).toEqual([`GET /search: HTTP 503 {"ready":false}`, `{"ready":false}`]);
      expect(seen.map((s) => s.url)).toEqual([READER_READY_PATH]);
    }
  });
});

describe("the front's GET /search", () => {
  async function front(opts: { searchEnabled?: boolean; rateLimitPerMin?: number }, f: (url: string) => Promise<void>) {
    const server = readHttpServer({ readerUrl: base, ...opts });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      await f(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  it("is the variable the reader reads", () => {
    expect(SEARCH_ENV).toBe(readerSearch.SEARCH_ENV);
    expect(SEARCH_PATH).toBe("/search");
  });

  it('off: 503 {"ready":false} at once, the reader not asked', async () => {
    await front({}, async (url) => {
      const r = await fetch(`${url}/search?from=2026-10-25&to=2026-10-25`);
      expect([r.status, await r.text()]).toEqual([503, `{"ready":false}`]);
      expect(seen).toEqual([]);
    });
  });

  it("on: relayed with its query behind the readiness gate, tagged as the search door, byte for byte", async () => {
    await front({ searchEnabled: true }, async (url) => {
      const r = await fetch(`${url}/search?from=2026-10-25&to=2026-10-25&amountMin=0.01&amountMax=0.01`);
      expect([r.status, await r.text()]).toEqual([200, BODY]);
      expect(seen.map((s) => s.url)).toEqual([READER_READY_PATH, "/search?from=2026-10-25&to=2026-10-25&amountMin=0.01&amountMax=0.01"]);
      expect(seen.map((s) => s.headers[DOOR_HEADER])).toEqual(["search", "search"]);
    });
  });

  it('on but only datable: 503 {"ready":false}, nothing read (strict, as the tx door)', async () => {
    ready = "dated";
    await front({ searchEnabled: true }, async (url) => {
      const r = await fetch(`${url}/search?from=2026-10-25&to=2026-10-25`);
      expect([r.status, await r.text()]).toEqual([503, `{"ready":false}`]);
      expect(seen.map((s) => s.url)).toEqual([READER_READY_PATH]);
    });
  });

  it("is under the same per-IP rate limit as every request", async () => {
    await front({ searchEnabled: true, rateLimitPerMin: 1 }, async (url) => {
      expect((await fetch(`${url}/search?from=2026-10-25&to=2026-10-25`)).status).toBe(200);
      expect((await fetch(`${url}/search?from=2026-10-25&to=2026-10-25`)).status).toBe(429);
    });
  });
});
