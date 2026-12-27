// Saved reads from our own site (src/site-key.ts, src/http.ts): the site's server is known by a key, of which the front
// holds only the SHA-256, and names each visitor by a keyed hash. With the right key the limits count per visitor, under
// one ceiling for the site; with a wrong key or none, every answer is what it is without this feature. The key and the
// visitor's value are never logged, and the key is never sent to the reader.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as reader from "../../../reader/src/api/saved-read.ts";
import { CLIENT_IP_HEADER, readHttpServer } from "../../src/http.ts";
import { BAD_VISITOR, SITE_KEY_HEADER, VISITOR_HEADER, isSiteKey, siteKeyHashes } from "../../src/site-key.ts";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const KEY = "k1-0123456789abcdef0123456789abcdef";
const NEXT_KEY = "k2-0123456789abcdef0123456789abcdef";
const HASHES = siteKeyHashes(`${sha(KEY)},${sha(NEXT_KEY)}`)!;
const visitor = (n: number) => n.toString(16).padStart(64, "0");
const ID = "ab".repeat(32);

const seen: { method: string; url: string; headers: IncomingMessage["headers"] }[] = [];
let status = 201;
let stub: Server;
let readerUrl: string;
const fronts: Server[] = [];
const start = async (opts: Parameters<typeof readHttpServer>[0]) => {
  const f = readHttpServer({ readerUrl, savedReadEnabled: true, siteKeyHashes: HASHES, ...opts });
  await new Promise<void>((r) => f.listen(0, "127.0.0.1", r));
  fronts.push(f);
  return `http://127.0.0.1:${(f.address() as { port: number }).port}`;
};
const save = (url: string, headers: Record<string, string> = {}) =>
  fetch(`${url}/saved-read`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: '{"kind":"statement"}' });
const open = (url: string, headers: Record<string, string> = {}) => fetch(`${url}/saved-read/${ID}`, { headers });
const site = (n: number, key = KEY) => ({ [SITE_KEY_HEADER]: key, [VISITOR_HEADER]: visitor(n) });

beforeAll(async () => {
  stub = createServer(async (req, res) => {
    for await (const _ of req);
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    if (req.url === "/ready/head") return res.writeHead(503).end();
    return res.writeHead(req.method === "POST" ? status : 200, { "content-type": "application/json" }).end('{"id":"x"}');
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  readerUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
beforeEach(() => {
  seen.length = 0;
  status = 201;
});
afterAll(async () => {
  for (const f of [...fronts, stub]) await new Promise<void>((r) => f.close(() => r()));
});

describe("the hashes the front holds", () => {
  it("one or two SHA-256 hashes, or the setting is not usable; none set is none", () => {
    expect(siteKeyHashes(undefined)).toEqual([]);
    expect(siteKeyHashes("  ")).toEqual([]);
    expect(siteKeyHashes(sha(KEY))).toHaveLength(1);
    expect(siteKeyHashes(` ${sha(KEY)} , ${sha(NEXT_KEY)} `)).toHaveLength(2);
    // Two hold during a change of key; a third is a mistake. A key in place of its hash is one too.
    for (const bad of [`${sha("a")},${sha("b")},${sha("c")}`, KEY, sha(KEY).slice(1), `${sha(KEY)},`, sha(KEY).toUpperCase()]) expect(siteKeyHashes(bad), bad).toBeNull();
  });

  it("the right key, or the next one, and nothing else", () => {
    expect(isSiteKey(KEY, HASHES)).toBe(true);
    expect(isSiteKey(NEXT_KEY, HASHES)).toBe(true);
    // The hash itself is not a key.
    for (const no of [undefined, "", "k", `${KEY} `, KEY.toUpperCase(), sha(KEY), [KEY, KEY]]) expect(isSiteKey(no, HASHES), String(no)).toBe(false);
    expect(isSiteKey(KEY, [])).toBe(false);
  });

  it("the visitor's header is the one the reader counts by", () => {
    expect(VISITOR_HEADER).toBe(reader.VISITOR_HEADER);
  });
});

describe("with the right key", () => {
  it("the reader is given the visitor, never the key", async () => {
    const url = await start({});
    for (const key of [KEY, NEXT_KEY]) {
      expect((await save(url, site(1, key))).status).toBe(201);
      const h = seen.at(-1)!.headers;
      expect(h[VISITOR_HEADER]).toBe(visitor(1));
      expect(h[SITE_KEY_HEADER]).toBeUndefined();
      expect(JSON.stringify(h)).not.toContain(key);
    }
    expect((await open(url, site(1))).status).toBe(200);
    expect(JSON.stringify(seen.at(-1)!.headers)).not.toContain(KEY);
  });

  it("each visitor has a limit of its own, though all come from one address; the site has one ceiling above them", async () => {
    const url = await start({ rateLimitPerMin: 3, siteRateLimitPerMin: 8 });
    for (let i = 0; i < 3; i++) expect((await save(url, site(1))).status).toBe(201);
    const over = await save(url, site(1));
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await open(url, site(1))).status).toBe(429);
    // A refused visitor uses up nothing of the site's: five are left.
    for (let n = 2; n < 7; n++) expect((await save(url, site(n))).status).toBe(201);
    const all = await open(url, site(9));
    expect(all.status).toBe(429);
    expect(Number(all.headers.get("retry-after"))).toBeGreaterThan(0);
    // The site's calls used nothing of its address's own limit, and the address nothing of the site's.
    for (const want of [200, 200, 200, 429]) expect((await open(url)).status).toBe(want);
  });

  it("a save must name its visitor, in 64 hex characters; opening may leave it out", async () => {
    const url = await start({});
    for (const v of [undefined, "", "x", visitor(1).slice(1), visitor(0xabc).toUpperCase()]) {
      const r = await save(url, { [SITE_KEY_HEADER]: KEY, ...(v === undefined ? {} : { [VISITOR_HEADER]: v }) });
      expect([r.status, await r.json()], String(v)).toEqual([400, { error: BAD_VISITOR }]);
    }
    expect((await open(url, { [SITE_KEY_HEADER]: KEY, [VISITOR_HEADER]: "x" })).status).toBe(400);
    expect(seen).toEqual([]);
    expect((await open(url, { [SITE_KEY_HEADER]: KEY })).status).toBe(200);
  });

  it("the key opens nothing else: every other path counts by address, and with saved reads off it is 503 as before", async () => {
    const url = await start({ rateLimitPerMin: 2 });
    for (const want of [404, 404, 429]) expect((await fetch(`${url}/nothing`, { headers: site(1) })).status).toBe(want);
    const off = await start({ savedReadEnabled: false, rateLimitPerMin: 2 });
    for (const want of [503, 503, 429]) expect((await save(off, site(1))).status).toBe(want);
  });
});

describe("with a wrong key or none", () => {
  const wrong: [string, Record<string, string>][] = [
    ["none", {}],
    ["a visitor and no key", { [VISITOR_HEADER]: visitor(1) }],
    ["a wrong key", site(1, "k3")],
    ["the hash in place of the key", site(1, sha(KEY))],
    ["the caller's own word that it is the site", { "x-nablaz-caller": "site", [VISITOR_HEADER]: visitor(1) }],
  ];
  it.each(wrong)("%s: counted by address, and the reader is given no visitor", async (_, headers) => {
    const url = await start({ rateLimitPerMin: 2 });
    const plain = await start({ rateLimitPerMin: 2, siteKeyHashes: undefined });
    for (const u of [url, plain]) {
      const got = [];
      for (let i = 0; i < 3; i++) {
        const r = await save(u, { ...headers, ...(VISITOR_HEADER in headers ? { [VISITOR_HEADER]: visitor(i) } : {}) });
        got.push([r.status, r.headers.get("retry-after") !== null, await r.text()]);
      }
      expect(got).toEqual([[201, false, '{"id":"x"}'], [201, false, '{"id":"x"}'], [429, true, "rate limit exceeded, try again in a minute\n"]]);
    }
    expect(seen).toHaveLength(4);
    for (const s of seen) {
      expect(Object.keys(s.headers).filter((k) => k.startsWith("x-nablaz"))).toEqual([CLIENT_IP_HEADER]);
      expect(s.headers[CLIENT_IP_HEADER]).toBe("127.0.0.1");
    }
  });
});

it("nothing of the key, its hash or the visitor is written to the log, whatever happens", async () => {
  const lines: string[] = [];
  const spies = (["error", "warn", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" "))));
  try {
    const url = await start({ rateLimitPerMin: 2 });
    await save(url, site(0xfeed));
    status = 500;
    await save(url, site(0xfeed));
    await save(url, site(0xfeed));
    await save(url, { [SITE_KEY_HEADER]: KEY });
    await fetch(`${url}/read/1/0x00`, { headers: site(0xfeed) });
    const dead = await start({ readerUrl: "http://127.0.0.1:1" });
    expect((await save(dead, site(0xfeed))).status).toBe(502);
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
  expect(lines.length).toBeGreaterThan(0);
  for (const secret of [KEY, sha(KEY), visitor(0xfeed)]) expect(lines.join("\n")).not.toContain(secret);
});
