// R-S245-1 (S245): dated reads at the front. A stub reader in three states: current (/ready/head 200), dated (a 503
// marked x-nablaz-gate: dated: the reader WAS current, every chain checkpointed, now behind the head gate) and not
// datable (a plain 503: fresh deploy mid-backfill, index rebuild). (c) current: every door byte for byte as before, no
// dated request sent; dated: /read, /feed, /count and the MCP tool relayed asking dated, the reader's labelled body and
// headers passed through, the reader's own {"ready":false} (nothing to date) relayed as {"ready":false}; (b) not datable:
// 503 {"ready":false}, nothing read. The tx door stays strict; GET /ready is unchanged in every state.

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readHttpServer } from "../../src/http.ts";
import { AS_OF_HEADER, CURRENT_HEADER, GATE_DATED, GATE_HEADER, READ_TOOL, READER_READY_PATH, SERVE_DATED, SERVE_HEADER, readServer } from "../../src/server.ts";
import * as reader from "../../../reader/src/api/dated.ts";

const SUBJECT = "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c";
const HASH = `0x${"cd".repeat(32)}`;
const AS_OF = "2026-12-06T10:41:05Z";
// Not re-serialized on purpose: bodies must come back byte for byte.
const READ = `{"subject":"${SUBJECT}",  "chainId":42161,"asOfBlock":"523296543","facts":[],"notes":[]}`;
const READ_DATED = `{"current":false,"asOf":"${AS_OF}", "subject":"${SUBJECT}","chainId":42161,"asOfBlock":"523296543","facts":[],"notes":[]}`;
const FEED = `{"asOfBlock":{"42161":"523296543"}, "items":[],"nextBefore":null}`;
const FEED_DATED = `{"current":false,"asOf":"${AS_OF}","asOfBlock":{"42161":"523296543"}, "items":[],"nextBefore":null}`;
const COUNT = `{"live":{"ready":true}, "dated":{"facts":16505801}}`;
const COUNT_DATED = `{"current":false,"asOf":"${AS_OF}","live":{"ready":true}, "dated":{"facts":16505801}}`;
const TX = `{"chainId":42161,"asOfBlock":"7","facts":[]}`;

let gate: "current" | "dated" | "none" = "current";
let countWarm = true;
const seen: [string, string | null][] = [];
let stub: Server;
let readerUrl: string;

/** The reader's dated answer (src/api/dated.ts): 200, the labelled body, the echo headers, no-store. */
const dated = (body: string) => [200, { "content-type": "application/json", "cache-control": "no-store", [CURRENT_HEADER]: "false", [AS_OF_HEADER]: AS_OF }, body] as const;

beforeAll(async () => {
  stub = createServer((req, res) => {
    const serve = (req.headers[SERVE_HEADER] as string | undefined) ?? null;
    seen.push([req.url!, serve]);
    const asked = serve === SERVE_DATED;
    const send = ([s, h, b]: readonly [number, Record<string, string>, string]) => res.writeHead(s, h).end(b);
    if (req.url === READER_READY_PATH) {
      if (gate === "current") return res.writeHead(200, { "content-type": "text/plain" }).end("");
      if (gate === "dated") return res.writeHead(503, { "content-type": "text/plain", [GATE_HEADER]: GATE_DATED }).end("Indexed head is not current: arbitrum: indexed block 1 is 900 s behind");
      return res.writeHead(503, { "content-type": "text/plain" }).end("Historical indexing is not complete.");
    }
    if (req.url === `/read/42161/${SUBJECT}`) return send(asked ? dated(READ_DATED) : [200, { "content-type": "application/json" }, READ]);
    if (req.url!.startsWith("/feed")) return send(asked ? dated(FEED_DATED) : [200, { "content-type": "application/json", "cache-control": "public, max-age=86400, immutable" }, FEED]);
    if (req.url === "/count") {
      if (asked && !countWarm) return send([503, { "content-type": "application/json" }, `{"ready":false}`]);
      return send(asked ? dated(COUNT_DATED) : [200, { "content-type": "application/json", "cache-control": "public, max-age=60" }, COUNT]);
    }
    if (req.url === `/read/42161/tx/${HASH}`) return send([200, { "content-type": "application/json" }, TX]);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  readerUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => stub.close(() => r())));
beforeEach(() => {
  gate = "current";
  countWarm = true;
  seen.length = 0;
});

async function front(f: (url: string) => Promise<void>) {
  const s = readHttpServer({ readerUrl, feedEnabled: true, txEnabled: true });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  try {
    await f(`http://127.0.0.1:${(s.address() as { port: number }).port}`);
  } finally {
    await new Promise<void>((r) => s.close(() => r()));
  }
}
const answer = async (r: Response) => ({
  status: r.status,
  type: r.headers.get("content-type"),
  cache: r.headers.get("cache-control"),
  current: r.headers.get(CURRENT_HEADER),
  asOf: r.headers.get(AS_OF_HEADER),
  gate: r.headers.get(GATE_HEADER),
  body: await r.text(),
});
const NOT_READY = { status: 503, type: "application/json", cache: null, current: null, asOf: null, gate: null, body: `{"ready":false}` };

describe("wire names", () => {
  it("the front's copies equal the reader's (packages/reader/src/api/dated.ts)", () => {
    expect([GATE_HEADER, GATE_DATED, SERVE_HEADER, SERVE_DATED, CURRENT_HEADER, AS_OF_HEADER]).toEqual([
      reader.GATE_HEADER,
      reader.GATE_DATED,
      reader.SERVE_HEADER,
      reader.SERVE_DATED,
      reader.CURRENT_HEADER,
      reader.AS_OF_HEADER,
    ]);
  });
});

describe("(c) current: byte for byte as before, no dated request", () => {
  it("/read, /feed, /count", async () => {
    await front(async (url) => {
      expect(await answer(await fetch(`${url}/read/42161/${SUBJECT}`))).toEqual({ status: 200, type: "application/json", cache: null, current: null, asOf: null, gate: null, body: READ });
      expect(await answer(await fetch(`${url}/feed?limit=5`))).toEqual({ status: 200, type: "application/json", cache: "public, max-age=86400, immutable", current: null, asOf: null, gate: null, body: FEED });
      expect(await answer(await fetch(`${url}/count`))).toEqual({ status: 200, type: "application/json", cache: "public, max-age=60", current: null, asOf: null, gate: null, body: COUNT });
      expect(seen.filter(([u]) => u !== READER_READY_PATH).map(([, s]) => s)).toEqual([null, null, null]);
    });
  });
});

describe("dated: a reader that WAS current, now behind the head gate", () => {
  it("/read, /feed, /count relayed asking dated; the reader's labelled body and headers pass through, no-store", async () => {
    gate = "dated";
    await front(async (url) => {
      for (const [path, body] of [
        [`/read/42161/${SUBJECT}`, READ_DATED],
        ["/feed?limit=5", FEED_DATED],
        ["/count", COUNT_DATED],
      ] as const) {
        seen.length = 0;
        expect(await answer(await fetch(`${url}${path}`))).toEqual({ status: 200, type: "application/json", cache: "no-store", current: "false", asOf: AS_OF, gate: null, body });
        expect(seen).toEqual([
          [READER_READY_PATH, null],
          [path, SERVE_DATED],
        ]);
        const parsed = JSON.parse(body) as Record<string, unknown>;
        expect([Object.keys(parsed).slice(0, 2), parsed.current, parsed.asOf]).toEqual([["current", "asOf"], false, AS_OF]);
      }
    });
  });

  it("/count with nothing to date (warming): the reader's {\"ready\":false} is the front's 503 {\"ready\":false}", async () => {
    gate = "dated";
    countWarm = false;
    await front(async (url) => {
      expect(await answer(await fetch(`${url}/count`))).toEqual(NOT_READY);
    });
  });

  it("the tx door stays strict: 503 {\"ready\":false}, the reader never asked", async () => {
    gate = "dated";
    await front(async (url) => {
      expect(await answer(await fetch(`${url}/read/42161/tx/${HASH}`))).toEqual(NOT_READY);
      expect(seen.map(([u]) => u)).toEqual([READER_READY_PATH]);
    });
  });
});

describe("(b) not datable (fresh deploy mid-backfill, index rebuild): 503 {\"ready\":false}, nothing read", () => {
  it("/read, /feed, /count, tx", async () => {
    gate = "none";
    await front(async (url) => {
      for (const path of [`/read/42161/${SUBJECT}`, "/feed", "/count", `/read/42161/tx/${HASH}`]) expect(await answer(await fetch(`${url}${path}`))).toEqual(NOT_READY);
      expect(new Set(seen.map(([u]) => u))).toEqual(new Set([READER_READY_PATH]));
    });
  });
});

describe("GET /ready is unchanged in every state", () => {
  it("200 empty when current; 503 {\"ready\":false} otherwise, dated or not, no gate header relayed", async () => {
    await front(async (url) => {
      expect((await answer(await fetch(`${url}/ready`))).status).toBe(200);
      for (const g of ["dated", "none"] as const) {
        gate = g;
        expect(await answer(await fetch(`${url}/ready`))).toEqual(NOT_READY);
      }
    });
  });
});

describe("the MCP tool", () => {
  async function call() {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await readServer({ readerUrl }).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const r = await client.callTool({ name: READ_TOOL, arguments: { chainId: 42161, address: SUBJECT } });
    await client.close();
    return { isError: !!r.isError, texts: (r.content as { text: string }[]).map((c) => c.text) };
  }

  it("(c) current: as before", async () => {
    expect(await call()).toEqual({ isError: false, texts: ["chain 42161, as of block 523296543", READ] });
    expect(seen.map(([, s]) => s)).toEqual([null, null]);
  });

  it("dated: reads dated; the first line says NOT CURRENT with the body's own asOf; the body byte for byte", async () => {
    gate = "dated";
    expect(await call()).toEqual({ isError: false, texts: [`chain 42161, as of block 523296543, NOT CURRENT: indexed as of ${AS_OF}`, READ_DATED] });
    expect(seen).toEqual([
      [READER_READY_PATH, null],
      [`/read/42161/${SUBJECT}`, SERVE_DATED],
    ]);
  });

  it("(b) not datable: the not-ready result, nothing read", async () => {
    gate = "none";
    expect(await call()).toEqual({ isError: true, texts: [`GET /read/42161/${SUBJECT}: HTTP 503 {"ready":false}`, `{"ready":false}`] });
    expect(seen.map(([u]) => u)).toEqual([READER_READY_PATH]);
  });
});
