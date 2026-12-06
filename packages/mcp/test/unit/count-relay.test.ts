// S236: GET /count at the front. Off with the feed (same flag): 503 {"ready":false} at once, the reader never asked.
// On: behind the readiness check since R-S245-1 (S236 relayed it without). Current: status, body bytes and cache-control
// unchanged, the query dropped (the S236 contract, byte for byte); not current and not datable: 503 {"ready":false};
// dated: test/unit/dated-relay.test.ts. Still inside the shared per-IP window.

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COUNT_PATH, readHttpServer } from "../../src/http.ts";
import { READER_READY_PATH } from "../../src/server.ts";

const COUNTED = `{"live":{"ready":true},"dated":{"facts":16505801}}`;
const WARMING = `{"live":{"ready":false,"progress":{"partial":true}},"dated":{"facts":16505801}}`;

let stub: Server;
let readerUrl: string;
let body = COUNTED;
let cache = "public, max-age=60";
let ready = true;
const hits: string[] = [];

beforeAll(async () => {
  stub = createServer((req, res) => {
    hits.push(req.url!);
    if (req.url === READER_READY_PATH) return ready ? res.writeHead(200, { "content-type": "text/plain" }).end("") : res.writeHead(503, { "content-type": "text/plain" }).end("Historical indexing is not complete.");
    if (req.url === COUNT_PATH) return res.writeHead(200, { "content-type": "application/json", "cache-control": cache }).end(body);
    return res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  readerUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => stub.close(() => r()));
});

async function front(opts: { feedEnabled?: boolean; rateLimitPerMin?: number }, f: (url: string) => Promise<void>) {
  const s = readHttpServer({ readerUrl, ...opts });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  try {
    await f(`http://127.0.0.1:${(s.address() as { port: number }).port}`);
  } finally {
    await new Promise<void>((r) => s.close(() => r()));
  }
}

describe("GET /count relay (S236)", () => {
  it("is /count", () => expect(COUNT_PATH).toBe("/count"));

  it("off with the feed: 503 {\"ready\":false} at once, the reader never asked", async () => {
    await front({}, async (url) => {
      hits.length = 0;
      const r = await fetch(`${url}/count`);
      expect([r.status, r.headers.get("content-type"), await r.text()]).toEqual([503, "application/json", `{"ready":false}`]);
      expect(hits).toEqual([]);
    });
  });

  it("on and current: relayed after the readiness check, bytes and cache-control unchanged, query dropped", async () => {
    ready = true;
    await front({ feedEnabled: true }, async (url) => {
      for (const [b, c] of [
        [COUNTED, "public, max-age=60"],
        [WARMING, "no-store"],
      ] as const) {
        body = b;
        cache = c;
        hits.length = 0;
        const r = await fetch(`${url}/count?x=1`);
        expect([r.status, r.headers.get("cache-control"), await r.text()]).toEqual([200, c, b]);
        expect(r.headers.get("nablaz-current")).toBeNull();
        expect(hits).toEqual([READER_READY_PATH, COUNT_PATH]);
      }
    });
  });

  it("R-S245-1: on, not current and not datable (no x-nablaz-gate): 503 {\"ready\":false}, the count never asked", async () => {
    ready = false;
    try {
      await front({ feedEnabled: true }, async (url) => {
        hits.length = 0;
        const r = await fetch(`${url}/count`);
        expect([r.status, r.headers.get("content-type"), await r.text()]).toEqual([503, "application/json", `{"ready":false}`]);
        expect(hits).toEqual([READER_READY_PATH]);
      });
    } finally {
      ready = true;
    }
  });

  it("inside the shared per-IP window", async () => {
    await front({ feedEnabled: true, rateLimitPerMin: 2 }, async (url) => {
      const s = [];
      for (let i = 0; i < 3; i++) s.push((await fetch(`${url}/count`)).status);
      expect(s).toEqual([200, 200, 429]);
    });
  });

  it("only GET", async () => {
    await front({ feedEnabled: true }, async (url) => {
      expect((await fetch(`${url}/count`, { method: "POST" })).status).toBe(404);
    });
  });
});
