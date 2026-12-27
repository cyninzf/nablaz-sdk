// S261: the front's saved-read relay (src/http.ts) onto the reader's routes (packages/reader/src/api/saved-read.ts). The
// front passes POST /saved-read and GET /saved-read/<id> through, sets x-nablaz-client-ip from the real client address
// (the socket peer, or MCP_CLIENT_IP_HEADER's header), and drops whatever x-nablaz-client-ip the caller sent, so no
// caller chooses its own bucket of the reader's per-IP limit. Off unless savedReadEnabled.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as reader from "../../../reader/src/api/saved-read.ts";
import { CLIENT_IP_HEADER, SAVED_READ_BODY_TOO_LARGE, SAVED_READ_ENV, SAVED_READ_MAX_BODY, readHttpServer } from "../../src/http.ts";

const ID = "ab".repeat(32);
const FROZEN = '{"format":"nablaz.saved-read/0","kind":"statement"}';
const seen: { method: string; url: string; headers: IncomingMessage["headers"]; body: string }[] = [];
/** What the stub reader answers next to a POST. */
let next: { status: number; body: string; headers?: Record<string, string> } = { status: 201, body: `{"id":"${ID}","url":"https://nablaz.io/r/${ID}"}` };

let stub: Server;
const fronts: Server[] = [];
let readerUrl: string;
const start = async (opts: Parameters<typeof readHttpServer>[0]) => {
  const f = readHttpServer({ readerUrl, ...opts });
  await new Promise<void>((r) => f.listen(0, "127.0.0.1", r));
  fronts.push(f);
  return `http://127.0.0.1:${(f.address() as { port: number }).port}`;
};

beforeAll(async () => {
  stub = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    if (req.method === "GET" && req.url === `/saved-read/${ID}`) return res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" }).end(FROZEN);
    if (req.method === "POST" && req.url === "/saved-read") return res.writeHead(next.status, { "content-type": "application/json", ...(next.headers ?? {}) }).end(next.body);
    return res.writeHead(404, { "content-type": "application/json" }).end('{"error":"no saved read with this id"}');
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  readerUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(async () => {
  for (const f of fronts) await new Promise<void>((r) => f.close(() => r()));
  await new Promise<void>((r) => stub.close(() => r()));
});

const body = JSON.stringify({ subject: "0x27978dacf9627bbfdc3d536aae52fecc750e5fc0", kind: "statement" });
const postTo = (url: string, headers: Record<string, string> = {}, b = body) => fetch(`${url}/saved-read`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: b });

describe("the front's saved-read relay (S261)", () => {
  it("names the reader's header, body cap, words and flag exactly (packages/reader/src/api/saved-read.ts)", () => {
    expect(CLIENT_IP_HEADER).toBe(reader.CLIENT_IP_HEADER);
    expect(SAVED_READ_MAX_BODY).toBe(reader.SAVED_READ_MAX_BODY);
    expect(SAVED_READ_BODY_TOO_LARGE).toBe(reader.SAVED_READ_BODY_TOO_LARGE);
    expect(SAVED_READ_ENV).toBe(reader.SAVED_READ_ENV);
  });

  it("off by default: 503 {\"ready\":false} on both routes, nothing relayed", async () => {
    const url = await start({});
    const before = seen.length;
    const p = await postTo(url);
    expect([p.status, await p.text()]).toEqual([503, '{"ready":false}']);
    const g = await fetch(`${url}/saved-read/${ID}`);
    expect(g.status).toBe(503);
    expect(seen.length).toBe(before);
  });

  it("POST: the body and the socket peer reach the reader; a caller-sent x-nablaz-client-ip is dropped; the answer comes back unchanged", async () => {
    const url = await start({ savedReadEnabled: true });
    const r = await postTo(url, { [CLIENT_IP_HEADER]: "203.0.113.66", "x-nablaz-serve": "dated", cookie: "a=b" });
    expect([r.status, await r.text()]).toEqual([201, next.body]);
    const got = seen.at(-1)!;
    expect(got).toMatchObject({ method: "POST", url: "/saved-read", body });
    expect(got.headers[CLIENT_IP_HEADER]).toBe("127.0.0.1");
    expect(got.headers["x-nablaz-serve"]).toBeUndefined();
    expect(got.headers.cookie).toBeUndefined();
  });

  it("behind an edge (MCP_CLIENT_IP_HEADER=Fly-Client-IP): the edge's address is sent, never the caller's own x-nablaz-client-ip", async () => {
    const url = await start({ savedReadEnabled: true, clientIpHeader: "Fly-Client-IP" });
    await postTo(url, { "fly-client-ip": "192.0.2.5", [CLIENT_IP_HEADER]: "198.51.100.1" });
    expect(seen.at(-1)!.headers[CLIENT_IP_HEADER]).toBe("192.0.2.5");
    // Two callers that send the same x-nablaz-client-ip still land in their own buckets.
    await postTo(url, { "fly-client-ip": "192.0.2.6", [CLIENT_IP_HEADER]: "192.0.2.5" });
    expect(seen.at(-1)!.headers[CLIENT_IP_HEADER]).toBe("192.0.2.6");
  });

  it("the reader's refusals pass through as JSON, with retry-after on a 429", async () => {
    const url = await start({ savedReadEnabled: true });
    next = { status: 429, body: JSON.stringify({ error: reader.SAVED_READ_RATE_LIMITED }), headers: { "retry-after": "42" } };
    const r = await postTo(url);
    expect([r.status, r.headers.get("retry-after"), await r.json()]).toEqual([429, "42", { error: reader.SAVED_READ_RATE_LIMITED }]);
    // The limits over all callers, each in the reader's words.
    for (const [status, error, wait] of [[429, reader.SAVED_READ_BUSY, "10"], [429, reader.SAVED_READ_DAY_FULL, "3600"], [413, reader.SAVED_READ_TOO_LARGE, null], [413, reader.SAVED_READ_RECORD_TOO_LARGE, null]] as const) {
      expect(error).toEqual(expect.any(String));
      next = { status, body: JSON.stringify({ error }), headers: wait ? { "retry-after": wait } : {} };
      const a = await postTo(url);
      expect([a.status, a.headers.get("retry-after"), await a.json()]).toEqual([status, wait, { error }]);
    }
    next = { status: 400, body: JSON.stringify({ error: reader.SAVED_READ_PERIOD_TOO_LONG }) };
    const p = await postTo(url);
    expect([p.status, await p.json()]).toEqual([400, { error: reader.SAVED_READ_PERIOD_TOO_LONG }]);
    next = { status: 503, body: '{"ready":false}' };
    expect((await postTo(url)).status).toBe(503);
    // The storage down: the reader's two fixed sentences pass, and no other 503's words.
    for (const error of [reader.SAVE_FAILED, reader.OPEN_FAILED]) {
      next = { status: 503, body: JSON.stringify({ error }) };
      const d = await postTo(url);
      expect([d.status, await d.json()]).toEqual([503, { error }]);
    }
    for (const error of [reader.STORAGE_MISSING, reader.WRITE_NOT_SET_UP, `${reader.SAVE_FAILED} at /srv/db`]) {
      next = { status: 503, body: JSON.stringify({ error }) };
      const d = await postTo(url);
      expect([d.status, await d.json()]).toEqual([503, { error: "internal error" }]);
    }
    next = { status: 500, body: '{"error":"relation \\"x\\" at /srv/db"}' };
    const e = await postTo(url);
    expect([e.status, await e.json()]).toEqual([500, { error: "internal error" }]);
    next = { status: 201, body: `{"id":"${ID}","url":"https://nablaz.io/r/${ID}"}` };
  });

  it("a body over 4,096 bytes: 413 in the reader's words, and nothing relayed", async () => {
    const url = await start({ savedReadEnabled: true });
    const before = seen.length;
    const r = await postTo(url, {}, JSON.stringify({ subject: "0x00", kind: "statement", pad: "x".repeat(5000) }));
    expect([r.status, await r.json()]).toEqual([413, { error: SAVED_READ_BODY_TOO_LARGE }]);
    expect(seen.length).toBe(before);
  });

  it("GET /saved-read/<id>: the frozen bytes and their cache-control, unchanged; 404 passes; other methods 405", async () => {
    const url = await start({ savedReadEnabled: true });
    const g = await fetch(`${url}/saved-read/${ID}`, { headers: { [CLIENT_IP_HEADER]: "203.0.113.66" } });
    expect([g.status, g.headers.get("cache-control"), await g.text()]).toEqual([200, "public, max-age=31536000, immutable", FROZEN]);
    expect(seen.at(-1)!.headers[CLIENT_IP_HEADER]).toBeUndefined();
    expect((await fetch(`${url}/saved-read/${"cd".repeat(32)}`)).status).toBe(404);
    expect((await fetch(`${url}/saved-read`)).status).toBe(405);
    expect((await fetch(`${url}/saved-read/${ID}`, { method: "POST" })).status).toBe(405);
  });
});
