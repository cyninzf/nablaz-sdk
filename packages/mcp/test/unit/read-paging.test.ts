// S256: paging through the front and the MCP tool. GET /read and the tx door are relayed WITH their query (?limit,
// ?cursor, ?group, ?permission), byte for byte; read_subject passes limit, cursor, group and permission in the reader's own
// names, and nothing when none is given (the no-limit read, as before). A page the reader stopped for time (503, marked
// x-nablaz-read: timeout) reaches the caller as the front's own words at both doors, never the reader's body or "internal
// error". The wire names are the reader's (packages/reader/src/api/read-page.ts), held equal here.

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readHttpServer } from "../../src/http.ts";
import { READ_MAX_LIMIT, READ_TIMEOUT_HEADER, READ_TIMEOUT_MARK, READ_TIMEOUT_TEXT, READ_TOOL, READER_READY_PATH, partLine, readQuery, readServer } from "../../src/server.ts";
import * as reader from "../../../reader/src/api/read-page.ts";

const SUBJECT = "0x3b711a0a59506d0d0f0b3ce06e5ff54529be2f35";
const HASH = `0x${"e6".repeat(32)}`;
const PAGE = `{"subject":"${SUBJECT}", "chainId":8453,"asOfBlock":"1","totals":{"facts":3210},"facts":[],"next":"cjEuYy4wLi4xLjIuMw","notes":[]}`;
const PART = `{"partial":true,"partialNote":"x","total":10001,"shown":200,"order":"newest","nextPage":"/read/137/${SUBJECT}?limit=200&order=newest&cursor=abc","subject":"${SUBJECT}","chainId":137,"asOfBlock":"1","facts":[],"next":"abc","notes":[]}`;
const seen: string[] = [];
let stub: Server;
let readerUrl: string;
let front: Server;
let url: string;

beforeAll(async () => {
  stub = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === READER_READY_PATH) return res.writeHead(200, { "content-type": "text/plain" }).end("");
    if (req.url!.includes("limit=9")) return res.writeHead(503, { "content-type": "application/json", [READ_TIMEOUT_HEADER]: READ_TIMEOUT_MARK }).end(`{"error":"the reader's own words, /internal/path"}`);
    return res.writeHead(200, { "content-type": "application/json" }).end(req.url!.startsWith("/read/137/") ? PART : PAGE);
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  readerUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
  front = readHttpServer({ readerUrl, txEnabled: true });
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => front.close(() => r()));
  await new Promise<void>((r) => stub.close(() => r()));
});

async function tool() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await readServer({ readerUrl }).connect(a);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(b);
  return client;
}
const texts = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { text: string }[]).map((c) => c.text);

describe("S256 paging at the front", () => {
  it("the wire names are the reader's", () => {
    expect([READ_MAX_LIMIT, READ_TIMEOUT_HEADER, READ_TIMEOUT_MARK, READ_TIMEOUT_TEXT]).toEqual([reader.READ_MAX_LIMIT, reader.READ_TIMEOUT_HEADER, reader.READ_TIMEOUT_MARK, reader.READ_TIMEOUT_ERROR]);
    expect([...reader.READ_PAGE_PARAMS]).toEqual(["limit", "cursor", "group", "permission", "order"]);
  });
  it("GET /read and the tx door reach the reader with their query, and come back byte for byte", async () => {
    for (const p of [`/read/8453/${SUBJECT}?limit=200`, `/read/8453/${SUBJECT}?limit=200&cursor=cjEuYy4wLi4xLjIuMw&group=permission`, `/read/8453/tx/${HASH}?limit=50`, `/read/8453/${SUBJECT}`]) {
      seen.length = 0;
      const r = await fetch(`${url}${p}`);
      expect([r.status, await r.text()], p).toEqual([200, PAGE]);
      expect(seen.at(-1), p).toBe(p);
    }
  });
  it("a page stopped for time: 503 with the front's own words at the HTTP door, never the reader's body", async () => {
    for (const p of [`/read/8453/${SUBJECT}?limit=9`, `/read/8453/tx/${HASH}?limit=9`]) {
      const r = await fetch(`${url}${p}`);
      expect([r.status, await r.json()], p).toEqual([503, { error: READ_TIMEOUT_TEXT, reason: "timeout" }]);
    }
  });
  it("read_subject: limit, cursor, group and permission in the reader's names; none given, no query at all", async () => {
    const client = await tool();
    seen.length = 0;
    await client.callTool({ name: READ_TOOL, arguments: { chainId: 8453, address: SUBJECT } });
    expect(seen.at(-1)).toBe(`/read/8453/${SUBJECT}`);
    const r = await client.callTool({ name: READ_TOOL, arguments: { chainId: 8453, address: SUBJECT, limit: 200, cursor: "cjEuYy4wLi4xLjIuMw", group: "permission", permission: "0xAB", order: "newest" } });
    expect(seen.at(-1)).toBe(`/read/8453/${SUBJECT}?limit=200&cursor=cjEuYy4wLi4xLjIuMw&group=permission&permission=0xAB&order=newest`);
    expect(texts(r)).toEqual(["chain 8453, as of block 1", PAGE]);
    expect(readQuery({})).toBe("");
  });
  it("read_subject: a limit outside 1..200 is refused before the reader is asked", async () => {
    const client = await tool();
    for (const limit of [0, 201]) {
      seen.length = 0;
      const r = await client.callTool({ name: READ_TOOL, arguments: { chainId: 8453, address: SUBJECT, limit } });
      expect(r.isError).toBe(true);
      expect(seen.filter((s) => s.startsWith("/read/"))).toEqual([]);
    }
  });
  it("read_subject: an answer that is only a part says so in its first line, with how to read on", async () => {
    const line = (o: Parameters<typeof partLine>[0]) => partLine(o);
    expect(line({})).toBe("");
    expect(line({ partial: false, total: 45, shown: 45, next: null })).toBe("");
    expect(line({ partial: true, total: 10001, shown: 200, next: "abc", nextPage: "/read/8453/0x1?limit=200&cursor=abc" })).toBe(
      ", ONLY A PART OF THE RECORD: 200 of 10001 facts; for the next page call again with the same arguments, limit 200 and cursor abc",
    );
    expect(line({ partial: true, total: null, totalNote: "not computed: x", shown: 200, next: "abc", nextPage: "/read/8453/0x1?limit=200&cursor=abc" })).toContain("200 facts (total: not computed: x)");
    expect(line({ partial: true, total: 10001, shown: 1, next: null, nextPage: null })).toBe(", ONLY A PART OF THE RECORD: 1 of 10001 facts; there is no next page");
    // Through the tool, asked for with no limit.
    const r = await (await tool()).callTool({ name: READ_TOOL, arguments: { chainId: 137, address: SUBJECT } });
    expect(texts(r)[0]).toBe("chain 137, as of block 1, ONLY A PART OF THE RECORD: 200 of 10001 facts, newest first; for the next page call again with the same arguments, limit 200 and cursor abc");
    expect(texts(r)[1]).toBe(PART);
  });
  it("read_subject: its description and its limit say that an answer can be a part", async () => {
    const t = (await (await tool()).listTools()).tools.find((x) => x.name === READ_TOOL)!;
    expect(t.description).not.toMatch(/^Returns every fact/);
    expect(t.description).toMatch(/partial: true/);
    expect((t.inputSchema.properties as any).limit.description).toMatch(/partial: true/);
    expect((t.inputSchema.properties as any).order.enum).toEqual(["oldest", "newest"]);
  });
  it("read_subject: a page stopped for time is an error result with this server's words", async () => {
    const r = await (await tool()).callTool({ name: READ_TOOL, arguments: { chainId: 8453, address: SUBJECT, limit: 9 } });
    expect([r.isError, texts(r)]).toEqual([true, [`GET /read/8453/${SUBJECT}: HTTP 503`, READ_TIMEOUT_TEXT]]);
  });
});
