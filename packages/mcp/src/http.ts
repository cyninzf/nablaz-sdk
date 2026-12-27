// The HTTP front of one instance with two doors (R-S192-1). POST /mcp: Streamable HTTP onto the same read
// server, stateless, one fresh server and transport per request, the same single read_subject tool. GET
// /read/:chainId/:address, GET /read/:chainId/tx/:txHash, GET /feed, GET /search (S254, OFF unless NABLAZ_SEARCH=on, then
// gated strictly as the tx door), GET /count and GET /ready: relayed to the reader, so the reader itself need not be public; a
// reader-authored answer unchanged (status, content type, cache-control if set (S233), body bytes), a 5xx with a fixed body (relay below). GET /read
// and GET /feed answer 503 {"ready":false} with nothing read until the reader's readiness is 200 (R-S202-4, the check
// shared with the MCP tool). GET /feed is OFF unless feedEnabled (NABLAZ_FEED=on, S213-SE7): off, it answers 503
// {"ready":false} at once, with no readiness check and nothing relayed, until the index its queries need ships. GET
// /read/:chainId/tx/:txHash, the any-hash door (R-S219-6, R-S226-4), is routed always and OFF the same way unless
// txEnabled (NABLAZ_TX=on), until the tx_hash indexes its queries need ship; on, it is gated as GET /read. GET /count (S236,
// packages/reader/src/api/count.ts) is OFF with the feed (same flag: its counting reads the feed's *_feed indexes) and,
// on, relayed behind the readiness check since R-S245-1 (below; S236 relayed it without): the reader answers it from memory
// and issues no statement per request, and its body carries its own ready flag (the live count warming) beside the dated
// figure; its cache-control passes through. GET /ready is the reader's /ready/head (S213 B1): 200 only when the index is ready AND
// current with both chain heads. GET /live: 200 when the front is up and the reader process runs
// (by PID when readerPid is set, off the reader's event loop; else its /health answers), 503 otherwise, whatever the index progress (deploy health; /ready is index readiness). Every request is rate-limited per IP in process so the limit holds
// whatever sits in front. The IP is the socket peer, or, when MCP_CLIENT_IP_HEADER names a header the edge
// overwrites (Fly-Client-IP on Fly), that header's value. No CORS headers, no metrics endpoint, and no count of callers
// or requests in any answer (GET /count counts items of the record, never callers).
// P-GTM-4 (R-S214-11, R-S217-7, R-S221-5): every request at the four read doors (GET /read/*, GET /feed, the tx door, /mcp) gets
// a caller class from its own headers (caller.ts), in memory, before anything else; one log line per such request on
// stderr (door, class, status, truncated user-agent, time; no IP); and the class rides the front's own loopback
// fetches to the reader (the readiness check and the /read, /feed and tx relays) as internal headers, which the reader counts on /metrics/reader. Nothing of it
// is in any response: status, headers and body bytes are what they were.
// R-S245-1 (dated reads, S245): when the reader's readiness check is a 503 marked x-nablaz-gate: dated (a reader that WAS
// current, every chain checkpointed, now behind the head gate), GET /read/:chainId/:address, GET /feed and GET /count
// are relayed asking the reader for a dated answer (x-nablaz-serve: dated): 200 with top-level current:false and asOf
// (the served checkpoint's time, computed by the reader from its own checkpoint), headers nablaz-current: false and
// nablaz-as-of, cache-control no-store (packages/reader/src/api/dated.ts). The reader's own 503 {"ready":false} to it
// (nothing to date) is relayed as {"ready":false}. GET /count is now behind the same check: current, relayed byte for
// byte as before; not current and not datable, 503 {"ready":false}. The tx door stays strict: dated is not ready there.
// GET /ready is unchanged: the reader's 503 is still the front's own {"ready":false}, no header relayed.
// GET /.well-known/agent-registration.json: the ERC-8004 registration file at EIP-8004's own path (also its
// endpoint-domain verification artifact; packages/mcp/static/), the bytes read once at start-up. GET /favicon.ico: the
// committed NablaZ icon (R-S205-6), image/png, cached as immutable. GET and HEAD on
// exactly "/": 302 to SITE_READ_URL, the page a person reads the record on. A target that does not parse is 400; an
// error in the handler is the front's own 500, logged. Any other path, any other /.well-known path
// included, is 404.
// S261 saved reads (packages/reader/src/api/saved-read.ts): POST /saved-read and GET /saved-read/<id>, OFF unless
// savedReadEnabled (NABLAZ_SAVED_READ=on, the variable the reader's own routes read): off, 503 {"ready":false} at once,
// nothing relayed. On: POST is relayed with the caller's address in x-nablaz-client-ip, taken as the front's own limit
// takes it (the socket peer, or MCP_CLIENT_IP_HEADER's header on Fly), so the reader's per-IP limit (10 a minute, 100 a
// day) counts real callers. Every header the caller sent is dropped: a caller-sent x-nablaz-client-ip never reaches the
// reader, so no caller picks its own bucket. The body is read up to SAVED_READ_MAX_BODY bytes (413 past it, the reader's
// words). GET /saved-read/<id> is relayed byte for byte (the bytes hash to the id), cache-control passed through.
// On these two routes our own site is known by a key (site-key.ts): with it, the limits count by the visitor the site names,
// not by address, under one ceiling for the site.

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { callerLogLine, classify, doorOf, tagged } from "./caller.ts";
import { BAD_VISITOR, isSiteKey, SITE_KEY_HEADER, SITE_RATE_LIMIT_PER_MIN, VISITOR_HEADER, visitorOf } from "./site-key.ts";
import { SEARCH_RATE_LIMIT_PER_MIN, SEARCH_READY_TIMEOUT_MS, SEARCH_REFUSALS, searchFlagMismatch, searchLimitText, searchRefusalOf, searchUnavailableOf, windowLimiter } from "./search-limits.ts";
import {
  AS_OF_HEADER,
  CURRENT_HEADER,
  DEFAULT_READER_URL,
  logReaderError,
  NOT_READY_BODY,
  READ_TIMEOUT_HEADER,
  READ_TIMEOUT_MARK,
  READ_TIMEOUT_TEXT,
  READER_READY_PATH,
  readerReadiness,
  readServer,
  SERVE_DATED,
  SERVE_HEADER,
  type ReadServerOptions,
} from "./server.ts";

export const DEFAULT_PORT = 3042;
export const DEFAULT_RATE_LIMIT_PER_MIN = 60;
export const MCP_PATH = "/mcp";
/** Where GET and HEAD on exactly "/" are sent: the site's page for reading the record. */
export const SITE_READ_URL = "https://nablaz.io/read";
/** The ERC-8004 registration file's path, EIP-8004's conventional name (R-S201-6): the agentURI of agentId 1650 points here. */
export const REGISTRATION_PATH = "/.well-known/agent-registration.json";
/** The committed registration file, read once at module load; served as these bytes, never re-read per request. */
const REGISTRATION_FILE = readFileSync(new URL("../static/agent-registration.json", import.meta.url));
/** R-S205-6: the favicon path and the committed icon (nablaz.io/press-kit/nablaz-icon-256.png, sha256 31af057a…8e97,
 * checked before commit), read once at module load like the registration file. */
export const FAVICON_PATH = "/favicon.ico";
const FAVICON_PNG = readFileSync(new URL("../static/nablaz-icon-256.png", import.meta.url));
/** The reader paths the front relays: the read (READ_PATH), the any-hash read (TX_PATH), the feed (FEED_PATH, with its
 * query), the record count (COUNT_PATH, no query) and the readiness probe /ready (the reader's READER_READY_PATH).
 * Nothing else of the reader is public. */
const READ_PATH = /^\/read\/[^/]+\/[^/]+$/;
export const TX_PATH = /^\/read\/[^/]+\/tx\/[^/]+$/;
export const FEED_PATH = "/feed";
export const COUNT_PATH = "/count";
/** S261 saved reads: the reader's paths, header, body cap and words (packages/reader/src/api/saved-read.ts; a test pins them equal). */
export const SAVED_READ_PATH = "/saved-read";
export const SAVED_READ_ID_PATH = /^\/saved-read\/[^/]+$/;
export const SAVED_READ_ENV = "NABLAZ_SAVED_READ";
export const CLIENT_IP_HEADER = "x-nablaz-client-ip";
export const SAVED_READ_MAX_BODY = 4096;
export const SAVED_READ_BODY_TOO_LARGE = `the request body is larger than ${SAVED_READ_MAX_BODY} bytes`;
/** Record search (S254, packages/reader/src/api/search.ts), with its query. */
export const SEARCH_PATH = "/search";

export type HttpServerOptions = ReadServerOptions & {
  /** Requests per IP per minute. Default DEFAULT_RATE_LIMIT_PER_MIN. */
  rateLimitPerMin?: number;
  /** A header the proxy in front sets to the client IP, overwriting any the client sent. Unset: the socket peer. */
  clientIpHeader?: string;
  /**
   * The reader process's PID (NABLAZ_READER_PID, set by scripts/reader-start.sh). Set: GET /live is 200 while that
   * process runs, without an HTTP call into it, so a stalled Ponder event loop does not fail deploy health
   * (R-S194-15). Unset: /live asks the reader's /health.
   */
  readerPid?: number;
  /**
   * GET /feed is served (S213-SE7). Default false: every /feed request answers 503 {"ready":false} at once and the
   * reader is not asked. main.ts sets it from FEED_ENV ("on" only), the variable the reader's own /feed reads.
   */
  feedEnabled?: boolean;
  /**
   * GET /read/:chainId/tx/:txHash is served (R-S226-4). Default false: every such request answers 503 {"ready":false}
   * at once and the reader is not asked. main.ts sets it from TX_ENV ("on" only), the variable the reader's own door reads.
   */
  txEnabled?: boolean;
  /**
   * GET /search is served (S254). Default false: every such request answers 503 {"ready":false} at once and the reader
   * is not asked. main.ts sets it from SEARCH_ENV ("on" only), the variable the reader's own door reads.
   */
  searchEnabled?: boolean;
  /**
   * POST /saved-read and GET /saved-read/<id> are served (S261). Default false: every such request answers 503
   * {"ready":false} at once and the reader is not asked. main.ts sets it from SAVED_READ_ENV ("on" only).
   */
  savedReadEnabled?: boolean;
  /** The SHA-256 of our site's key, two during a change of key (site-key.ts). None: every caller is counted by address. */
  siteKeyHashes?: readonly Buffer[];
  /** The site's saved-read calls a minute, all visitors together. Default SITE_RATE_LIMIT_PER_MIN. */
  siteRateLimitPerMin?: number;
};

/** The variable that turns GET /feed on, here and in the reader (packages/reader/src/api/feed.ts). */
export const FEED_ENV = "NABLAZ_FEED";
/** The variable that turns the any-hash door on, here and in the reader (packages/reader/src/api/tx.ts). */
export const TX_ENV = "NABLAZ_TX";
/** The variable that turns record search on, here and in the reader (packages/reader/src/api/search.ts). */
export const SEARCH_ENV = "NABLAZ_SEARCH";

/** The rate-limit key: the named header's value when one is named and present, else the socket peer. */
export function clientIp(req: IncomingMessage, clientIpHeader?: string): string {
  const v = clientIpHeader ? req.headers[clientIpHeader.toLowerCase()] : undefined;
  const header = (Array.isArray(v) ? v[0] : v)?.trim();
  return header || (req.socket.remoteAddress ?? "");
}

/** Fixed one-minute window per remote address; 0 when allowed, else the seconds to Retry-After (search-limits.ts). */
const rateLimiter = (perMin: number) => windowLimiter(perMin);

function plain(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
}

/** True while process `pid` exists (signal 0 checks, sends nothing). EPERM: it exists under another user. */
export function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 200 when the reader process answers GET /health (it does from start-up, before the index has caught up). */
async function live(res: ServerResponse, readerUrl: string, get: typeof fetch) {
  try {
    const r = await get(new URL("/health", readerUrl), { signal: AbortSignal.timeout(2_000) });
    if (r.ok) return plain(res, 200, "live\n");
  } catch {}
  plain(res, 503, "reader process not answering\n");
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const notReady = (res: ServerResponse) => res.writeHead(503, { "content-type": "application/json" }).end(NOT_READY_BODY);

/**
 * GET /read/*, the tx door, GET /feed and GET /count behind the readiness gate (R-S202-4): the shared readerReadiness check first, the read
 * relayed only when the index is ready; otherwise 503 {"ready":false} and nothing read. `path` may carry a query.
 * R-S245-1: `datedOk` doors, on a "dated" check, are relayed asking for a dated answer; any other door reads it as not ready.
 */
async function gatedRead(res: ServerResponse, readerUrl: string, path: string, get: typeof fetch, datedOk: boolean, readyTimeoutMs?: number) {
  const readiness = await readerReadiness(readerUrl, get, readyTimeoutMs);
  if (readiness === "unreachable") return plain(res, 502, "reader unreachable\n");
  if (readiness === "not ready" || (readiness === "dated" && !datedOk)) return notReady(res);
  return relay(res, readerUrl, path, get, readiness === "dated");
}

/**
 * GET `path` on the reader (R-S198-3/4). Below 500 the answer is reader-authored and goes back unchanged (status,
 * content type, cache-control when the reader set one (S233), body bytes). READER_READY_PATH at 503 is the index not caught up: the front's own {"ready":false}. Any other
 * 5xx: {"error":"internal error"}, the reader's body (a driver message, a filesystem path) to the server log only.
 */
async function relay(res: ServerResponse, readerUrl: string, path: string, get: typeof fetch, dated = false) {
  let r: Response;
  try {
    r = dated ? await get(new URL(path, readerUrl), { headers: { [SERVE_HEADER]: SERVE_DATED } }) : await get(new URL(path, readerUrl));
  } catch {
    return plain(res, 502, "reader unreachable\n");
  }
  const body = Buffer.from(await r.arrayBuffer());
  if (r.status < 500) {
    // S233: the reader's cache-control (a settled-history /feed page only, packages/reader/src/api/feed.ts) passes
    // through; an answer without one is relayed with no such header, as before. R-S245-1: so do a dated answer's
    // nablaz-current and nablaz-as-of, which the reader sets on dated answers only.
    const pass: Record<string, string> = {};
    for (const h of ["cache-control", CURRENT_HEADER, AS_OF_HEADER]) {
      const v = r.headers.get(h);
      if (v) pass[h] = v;
    }
    return res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/octet-stream", ...pass }).end(body);
  }
  if (path === READER_READY_PATH && r.status === 503) return notReady(res);
  // S256: a paged /read or tx read stopped by the reader's time limit (503, marked): the front's own copy of the words,
  // never the reader's body; not an internal error, and never a partial page.
  const p = new URL(path, "http://x").pathname;
  if (r.status === 503 && r.headers.get(READ_TIMEOUT_HEADER) === READ_TIMEOUT_MARK && (READ_PATH.test(p) || TX_PATH.test(p)))
    return res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: READ_TIMEOUT_TEXT, reason: READ_TIMEOUT_MARK }));
  // S255: a search stopped by the reader's time limit (503, marked): the front's own copy of the reader's words, never
  // the reader's body; not an internal error, and never an empty answer.
  const refusal = new URL(path, "http://x").pathname === SEARCH_PATH ? searchRefusalOf(r.status, r.headers) : null;
  if (refusal) return json(res, 503, { error: SEARCH_REFUSALS[refusal], reason: refusal }, refusal === "busy" ? { "retry-after": "2" } : {});
  // S255 round 2: the reader's marked not-ready (no checkpoint) or off (a flag mismatch, logged): the front's own
  // {"ready":false}, never an internal error.
  const unavailable = new URL(path, "http://x").pathname === SEARCH_PATH ? searchUnavailableOf(r.status, r.headers) : null;
  if (unavailable === "off") console.error(searchFlagMismatch("GET /search"));
  if (unavailable) return notReady(res);
  // R-S245-1: asked dated, the reader's {"ready":false} (nothing to date) is the front's own not-ready answer.
  if (dated && r.status === 503 && body.toString("utf8") === NOT_READY_BODY) return notReady(res);
  logReaderError(r.status, path, body.toString("utf8"));
  json(res, r.status, { error: "internal error" });
}

/** The exception (message and stack) is the server's, not the caller's (R-S198-4): to the server log only. */
function logFailure(e: unknown) {
  console.error(`request failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
}

/** The front's own answer to an error in its handler: 500 with a fixed text; an answer already begun is cut, not completed. */
function failed(res: ServerResponse, e: unknown) {
  logFailure(e);
  if (res.headersSent) res.destroy();
  else plain(res, 500, "internal error\n");
}

/** The request body, or null once it passes `max` bytes (the rest is not read). */
async function bodyUpTo(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** The reader's two sentences for a storage that does not answer (packages/reader/src/api/saved-read.ts; a test pins them): fixed text, so they pass. */
const SAVED_READ_STORAGE_DOWN = [
  "saved reads: the write failed, nothing is known to be saved; try again later",
  "saved reads: the storage did not answer, so whether this one exists is not known; try again later",
];

/**
 * S261: a saved-read call to the reader. Only the headers named here are sent (the caller's are dropped, so a
 * caller-sent x-nablaz-client-ip never reaches the reader, nor a visitor named without the site's key). Below 500 the reader's answer goes back unchanged (status,
 * content type, cache-control, retry-after, body bytes); its 503 {"ready":false} is the front's own, and SAVED_READ_STORAGE_DOWN passes; any other 5xx is
 * {"error":"internal error"}, the reader's body to the server log only.
 */
async function relaySavedRead(res: ServerResponse, readerUrl: string, path: string, get: typeof fetch, post: { body: Buffer; clientIp: string; visitor: string | null } | null) {
  let r: Response;
  try {
    r = post
      ? await get(new URL(path, readerUrl), { method: "POST", headers: { "content-type": "application/json", [CLIENT_IP_HEADER]: post.clientIp, ...(post.visitor ? { [VISITOR_HEADER]: post.visitor } : {}) }, body: new Uint8Array(post.body) })
      : await get(new URL(path, readerUrl));
  } catch {
    return plain(res, 502, "reader unreachable\n");
  }
  const body = Buffer.from(await r.arrayBuffer());
  if (r.status < 500) {
    const pass: Record<string, string> = {};
    for (const h of ["cache-control", "retry-after"]) {
      const v = r.headers.get(h);
      if (v) pass[h] = v;
    }
    return res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/octet-stream", ...pass }).end(body);
  }
  if (r.status === 503 && body.toString("utf8") === NOT_READY_BODY) return notReady(res);
  const down = r.status === 503 && SAVED_READ_STORAGE_DOWN.find((error) => body.toString("utf8") === JSON.stringify({ error }));
  if (down) return json(res, 503, { error: down });
  logReaderError(r.status, path, body.toString("utf8"));
  json(res, r.status, { error: "internal error" });
}

export function readHttpServer(opts: HttpServerOptions = {}): Server {
  const allow = rateLimiter(opts.rateLimitPerMin ?? DEFAULT_RATE_LIMIT_PER_MIN);
  // S255: one search budget per caller, shared by GET /search and the MCP tool search_record.
  const searchAllow = windowLimiter(opts.searchRateLimitPerMin ?? SEARCH_RATE_LIMIT_PER_MIN);
  const siteAllow = rateLimiter(opts.siteRateLimitPerMin ?? SITE_RATE_LIMIT_PER_MIN);
  /** A saved-read call that carries the site's key: the visitor it names. Null: a caller like any other. */
  const fromSite = (req: IncomingMessage): { visitor: string | null | "bad" } | null => {
    if (!opts.savedReadEnabled || !opts.siteKeyHashes?.length) return null;
    const path = (req.url ?? "").split("?")[0]!;
    const route = (req.method === "POST" && path === SAVED_READ_PATH) || (req.method === "GET" && SAVED_READ_ID_PATH.test(path));
    return route && isSiteKey(req.headers[SITE_KEY_HEADER], opts.siteKeyHashes) ? { visitor: visitorOf(req.headers[VISITOR_HEADER]) } : null;
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // P-GTM-4: header parsing only (no I/O); the line is written when the response closes, 429s included.
    const door = doorOf(req.method, req.url, READ_PATH, MCP_PATH, FEED_PATH, TX_PATH, SEARCH_PATH);
    const cls = door ? classify(req.headers) : null;
    if (door && cls) {
      const ua = req.headers["user-agent"];
      res.on("close", () => console.error(callerLogLine(door, cls, res.writableFinished ? res.statusCode : "aborted", ua)));
    }
    const ip = clientIp(req, opts.clientIpHeader);
    const site = fromSite(req);
    // The visitor first: one over its own limit uses up nothing of the site's.
    const wait = site ? (site.visitor && site.visitor !== "bad" && allow(`visitor-${site.visitor}`)) || siteAllow("site") : allow(ip);
    // S255: every 429 says when to retry (Retry-After: whole seconds to the end of the caller's window).
    if (wait) return res.writeHead(429, { "content-type": "text/plain; charset=utf-8", "retry-after": String(wait) }).end("rate limit exceeded, try again in a minute\n");
    if (site && (site.visitor === "bad" || (req.method === "POST" && !site.visitor))) return json(res, 400, { error: BAD_VISITOR });
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://x");
    } catch {
      return plain(res, 400, "bad request\n");
    }
    const path = url.pathname;
    if (req.method === "GET" && path === "/live") {
      if (opts.readerPid !== undefined) return processRunning(opts.readerPid) ? plain(res, 200, "live\n") : plain(res, 503, "reader process not running\n");
      return live(res, opts.readerUrl ?? DEFAULT_READER_URL, opts.fetch ?? fetch);
    }
    // The raw request path, not the parsed one: "/x/.." parses to "/" and stays a 404.
    if ((req.method === "GET" || req.method === "HEAD") && (req.url ?? "").split("?")[0] === "/") return res.writeHead(302, { location: SITE_READ_URL }).end();
    if (req.method === "GET" && path === REGISTRATION_PATH) return res.writeHead(200, { "content-type": "application/json" }).end(REGISTRATION_FILE);
    if (req.method === "GET" && path === FAVICON_PATH) return res.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" }).end(FAVICON_PNG);
    // S256: /read and the tx door are relayed with their query (?limit, ?cursor, ?group, ?permission), as /feed is.
    if (req.method === "GET" && READ_PATH.test(path)) return gatedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, `${path}${url.search}`, tagged(opts.fetch ?? fetch, "read", cls ?? "unclassified"), true);
    if (req.method === "GET" && TX_PATH.test(path) && !opts.txEnabled) return notReady(res);
    if (req.method === "GET" && TX_PATH.test(path)) return gatedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, `${path}${url.search}`, tagged(opts.fetch ?? fetch, "tx", cls ?? "unclassified"), false);
    if (req.method === "GET" && path === FEED_PATH && !opts.feedEnabled) return notReady(res);
    if (req.method === "GET" && path === FEED_PATH) return gatedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, `${path}${url.search}`, tagged(opts.fetch ?? fetch, "feed", cls ?? "unclassified"), true);
    // S254: record search, OFF unless searchEnabled; on, gated strictly as the tx door (dated is not ready here).
    if (req.method === "GET" && path === SEARCH_PATH && !opts.searchEnabled) return notReady(res);
    if (req.method === "GET" && path === SEARCH_PATH) {
      const searchWait = searchAllow(ip);
      if (searchWait) return json(res, 429, { error: searchLimitText(searchWait, opts.searchRateLimitPerMin) }, { "retry-after": String(searchWait) });
      return gatedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, `${path}${url.search}`, tagged(opts.fetch ?? fetch, "search", cls ?? "unclassified"), false, SEARCH_READY_TIMEOUT_MS);
    }
    if (req.method === "GET" && path === COUNT_PATH && !opts.feedEnabled) return notReady(res);
    // R-S245-1: /count behind the readiness check too (untagged: it is not a counted door), dated when datable.
    if (req.method === "GET" && path === COUNT_PATH) return gatedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, COUNT_PATH, opts.fetch ?? fetch, true);
    // S261: saved reads, OFF unless savedReadEnabled.
    if ((path === SAVED_READ_PATH || SAVED_READ_ID_PATH.test(path)) && !opts.savedReadEnabled) return notReady(res);
    if (req.method === "POST" && path === SAVED_READ_PATH) {
      const body = await bodyUpTo(req, SAVED_READ_MAX_BODY);
      if (body === null) return json(res, 413, { error: SAVED_READ_BODY_TOO_LARGE }, { connection: "close" });
      return relaySavedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, SAVED_READ_PATH, opts.fetch ?? fetch, { body, clientIp: ip, visitor: site?.visitor ?? null });
    }
    if (req.method === "GET" && SAVED_READ_ID_PATH.test(path)) return relaySavedRead(res, opts.readerUrl ?? DEFAULT_READER_URL, path, opts.fetch ?? fetch, null);
    if (path === SAVED_READ_PATH || SAVED_READ_ID_PATH.test(path)) return res.writeHead(405, { allow: path === SAVED_READ_PATH ? "POST" : "GET", "content-type": "text/plain; charset=utf-8" }).end("method not allowed\n");
    if (req.method === "GET" && path === "/ready") return relay(res, opts.readerUrl ?? DEFAULT_READER_URL, READER_READY_PATH, opts.fetch ?? fetch);
    if (path !== MCP_PATH) return plain(res, 404, "not found\n");
    // Stateless: no session, no server-initiated stream, so only POST carries a request.
    if (req.method !== "POST") return res.writeHead(405, { allow: "POST", "content-type": "text/plain; charset=utf-8" }).end("method not allowed\n");
    const server = readServer({ ...opts, fetch: tagged(opts.fetch ?? fetch, "mcp", cls ?? "unclassified"), searchAllow: () => searchAllow(ip) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(logFailure);
      server.close().catch(logFailure);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      failed(res, e);
    }
  };
  // Every error of the handler, thrown or rejected at any point, ends here: one request's answer, never the process.
  return createServer((req, res) => {
    handle(req, res).catch((e) => failed(res, e));
  });
}
