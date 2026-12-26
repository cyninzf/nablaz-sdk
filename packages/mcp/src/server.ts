// The MCP server core over the reader's GET /read, shared by the stdio and Streamable HTTP doors (R-S192-1). Reads
// only: two tools (read_subject; search_record, S254, over GET /search), no write, no signing, no key. The reader's JSON is returned byte for byte, after one line naming
// the chain and the as-of block; a reader 4xx body as-is; a reader 5xx as a fixed text, its body logged only.
// Until the index is ready (the reader's /ready/head, R-S202-4, S213 B1) the tool answers {"ready":false} and reads nothing.
// R-S245-1 (dated reads): a reader that WAS current and fell behind the head gate says so on its loopback 503
// (x-nablaz-gate: dated); the tool then reads dated, and the result never claims current: its first line names the
// read not current with the body's own asOf, and the body carries top-level current:false and asOf
// (packages/reader/src/api/dated.ts). A reader with nothing to date stays {"ready":false}.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SEARCH_READY_TIMEOUT_MS, SEARCH_REFUSALS, searchFlagMismatch, searchLimitText, searchRefusalOf, searchUnavailableOf } from "./search-limits.ts";

/** The reader `pnpm start` serves locally (ponder's default port). */
export const DEFAULT_READER_URL = "http://localhost:42069";

/** The name both transports report at `initialize` (serverInfo.name): server.json's, held equal by test/unit/registration.test.ts. */
export const SERVER_NAME = "io.nablaz/reader";
/** The version reported beside it (serverInfo.version): server.json's, held equal by the same test. */
export const SERVER_VERSION = "0.1.3";

export const READ_TOOL = "read_subject";

/** The tool's display title: top level and annotations.title carry the same string (directory portals read the latter). */
export const READ_TOOL_TITLE = "Read indexed facts about an address";

/** Three sentences: the source-and-label model, what a nothing-indexed note means, and the label of NablaZ's own accounts. */
export const READ_TOOL_DESCRIPTION =
  "Returns the facts the reader has indexed about an address on one chain, as GET /read/:chainId/:address JSON (all of them, or one page of them when limit is given or when the answer starts with partial: true, as it can, newest facts first, for a record of more than 10,000 facts; that is never the whole record: total, on the first page, says how many there are, or that it was not computed, and next is the cursor of the following page): each fact names its source, carries a label of shape (a) to (f), and cites the block, transaction and log index with a command that returns the same log from any RPC. " +
  "A note reading nothing indexed (blocks X..Y) covers only that block range, and does not mean nothing happened on chain. " +
  "An account NablaZ operates itself is named as NablaZ's own in ownSubject (the address read) or ownCounterparties (another party of a fact), a label NablaZ states that is not itself a fact and changes none.";

/**
 * S256: read_subject pages as GET /read does (packages/reader/src/api/read-page.ts): limit 1..READ_MAX_LIMIT gives the
 * subject's totals first, then that many facts and `next`; cursor, group, permission and order go with limit. Without limit the
 * reader's answer is every fact, as before, with totals last. The reader's wire names, held equal by
 * test/unit/read-paging.test.ts.
 */
export const READ_MAX_LIMIT = 200;
export const READ_TIMEOUT_HEADER = "x-nablaz-read";
export const READ_TIMEOUT_MARK = "timeout";
export const READ_TIMEOUT_TEXT = "this read took too long (more than 3 s) and was stopped before it finished, so no page is served: ask again, or a smaller limit";

/**
 * What the tool's first line adds when the reader says its answer is only a part of the record (partial: true,
 * packages/reader/src/api/read-page.ts partFields): how much of it, and how to read on. "" for any other answer.
 */
export function partLine(b: { partial?: boolean; total?: number | null; totalNote?: string; shown?: number; order?: string; next?: string | null; nextPage?: string | null }): string {
  if (b.partial !== true) return "";
  const held = typeof b.total === "number" ? `${b.shown} of ${b.total} facts` : `${b.shown} facts (total: ${b.totalNote ?? "not computed"})`;
  const limit = /[?&]limit=(\d+)/.exec(b.nextPage ?? "")?.[1];
  const on = b.next && limit ? `for the next page call again with the same arguments, limit ${limit} and cursor ${b.next}` : "there is no next page";
  return `, ONLY A PART OF THE RECORD: ${held}${b.order ? `, ${b.order} first` : ""}; ${on}`;
}

/** The query of a paged read, in the reader's parameter names; nothing when no paging argument is given. */
export function readQuery(args: { limit?: number; cursor?: string; group?: string; permission?: string; order?: string }): string {
  const q = new URLSearchParams();
  for (const k of ["limit", "cursor", "group", "permission", "order"] as const) if (args[k] !== undefined) q.set(k, String(args[k]));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const SEARCH_TOOL = "search_record";

export const SEARCH_TOOL_TITLE = "Search indexed facts by amount, date, token or address prefix";

/** Says plainly what it matches and what it does not: no names. */
export const SEARCH_TOOL_DESCRIPTION =
  "Finds indexed facts when there is no link or transaction hash, as GET /search JSON: it matches only amounts, dates, tokens and address prefixes, never names (the reader holds addresses, not company names, and does no fuzzy match). " +
  "Always give a UTC time window (from and to, at most 31 days); within it, optionally an amount range (amountMin and amountMax; in US dollars for the verified-standard stablecoin USDC on Arbitrum One and Base, otherwise in the token's smallest unit with token set as an address; amountMax at most 1.25 times amountMin) and a counterparty address prefix of at least 6 hex characters after 0x, matched on either side. An amount or a prefix without a window is refused. " +
  "Each database statement of a search is stopped after three seconds, and the whole search after ten; either is answered as an error asking for narrower dates, never as an empty result; searches are limited per caller (10 a minute). " +
  "Each fact is exactly the fact read_subject returns for the same entry (source, label, citation, explanations), newest first, at most 20, with more:true when there were others; nothing found is an empty list with the block each chain was checked at.";

/** The parameters GET /search accepts, in its own names; nothing else is passed (no name parameter exists). */
/** A non-negative decimal written as a string (S255): digits, at most one point, digits after it. */
export const DECIMAL = z.string().regex(/^[0-9]+(\.[0-9]+)?$/, "a decimal string such as \"12\" or \"0.01\"");

export const SEARCH_INPUT = z
  .object({
    chainId: z.number().int().positive().optional().describe("EVM chain id, for example 42161 (Arbitrum One), 8453 (Base), 137 (Polygon), 10 (OP Mainnet) or 59144 (Linea); omitted: every served chain"),
    from: z.string().optional().describe("Window start, a UTC date YYYY-MM-DD (its first second) or time YYYY-MM-DDTHH:MM[:SS]Z; give with to"),
    to: z.string().optional().describe("Window end, a UTC date YYYY-MM-DD (its last second) or time; at most 31 days after from"),
    // S255: a decimal string only, never a JSON number: a number above 2^53 (a token's smallest unit) is already rounded
    // when it arrives, and the search would then match an amount nobody asked for.
    amountMin: DECIMAL.optional().describe('Lowest amount, inclusive, as a decimal string (never a number): dollars such as "12" or "0.01" (USDC), or the token\'s smallest unit when token is a non-listed address'),
    amountMax: DECIMAL.optional().describe('Highest amount, inclusive, as a decimal string, at most 1.25 times amountMin; an exact amount is amountMin = amountMax'),
    token: z.string().optional().describe("USDC (the verified-standard list) or a token address"),
    counterparty: z.string().optional().describe("An address prefix, 0x and at least 6 hex characters, matched against either party of a fact"),
  })
  .strict();

/** The GET /search path and query for the tool's arguments, in the reader's parameter names. */
export function searchPath(args: z.infer<typeof SEARCH_INPUT>): string {
  const q = new URLSearchParams();
  if (args.chainId !== undefined) q.set("chain", String(args.chainId));
  for (const k of ["from", "to", "amountMin", "amountMax", "token", "counterparty"] as const) if (args[k] !== undefined) q.set(k, String(args[k]));
  return `/search?${q.toString()}`;
}

/** How much of a reader error body the server-side log keeps. */
const LOGGED_BODY_MAX = 2_000;

/**
 * A reader 5xx body is the reader's internals (a driver message, a filesystem path), not an answer (R-S198-3/4):
 * it goes to stderr only, first LOGGED_BODY_MAX characters. A 4xx body is reader-authored and is relayed.
 */
export function logReaderError(status: number, path: string, body: string): void {
  console.error(`reader ${status} on GET ${path}: ${body.slice(0, LOGGED_BODY_MAX)}`);
}

/** The not-ready answer of both doors (R-S202-4), in /ready's vocabulary (R-S193-13): no record, never an empty one. */
export const NOT_READY_BODY = `{"ready":false}`;

/** R-S245-1 wire names, the reader's own (packages/reader/src/api/dated.ts; test/unit/dated-relay.test.ts holds them equal). */
export const GATE_HEADER = "x-nablaz-gate";
export const GATE_DATED = "dated";
export const SERVE_HEADER = "x-nablaz-serve";
export const SERVE_DATED = "dated";
export const CURRENT_HEADER = "nablaz-current";
export const AS_OF_HEADER = "nablaz-as-of";

/** "dated": not current, but the reader may answer from its last settled checkpoint, labelled (R-S245-1). */
export type Readiness = "ready" | "dated" | "not ready" | "unreachable";

/**
 * The reader's readiness with the head gate (S213 B1, packages/reader/src/api/head.ts): 200 only when Ponder's own
 * /ready is 200 (the running app's is_ready) AND every chain's indexed block is current with the omnichain frontier
 * (R-S232-2/6: the minimum of the chains' cached heads; stall detector, head-advance grace), never per request. The public GET /ready relays this path.
 */
export const READER_READY_PATH = "/ready/head";

/**
 * The one readiness check of every door (R-S202-4): the reader's READER_READY_PATH. An unready schema's tables are
 * partial, and an index behind the head is not the record yet, so a read from either is absence, not a record
 * (R-S189-6). Any answer but 200 is not ready; a 5xx other than 503 is logged, its body never relayed.
 */
export async function readerReadiness(base: string, get: typeof fetch, timeoutMs?: number): Promise<Readiness> {
  let r: Response;
  try {
    // S255 round 2: a search's check has its own short limit (SEARCH_READY_TIMEOUT_MS); the other doors wait as before.
    r = timeoutMs === undefined ? await get(new URL(READER_READY_PATH, base)) : await get(new URL(READER_READY_PATH, base), { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    console.error(`reader unreachable on GET ${READER_READY_PATH}: ${String(e)}`);
    return "unreachable";
  }
  const body = await r.text();
  if (r.status === 200) return "ready";
  if (r.status === 503 && r.headers.get(GATE_HEADER) === GATE_DATED) return "dated";
  if (r.status >= 500 && r.status !== 503) logReaderError(r.status, READER_READY_PATH, body);
  return "not ready";
}

export type ReadServerOptions = {
  /** Reader base URL. Default DEFAULT_READER_URL. */
  readerUrl?: string;
  fetch?: typeof fetch;
  /**
   * S255: the caller's search budget (search-limits.ts), spent by each search_record call: 0 allowed, else the seconds
   * to retry after. The HTTP front binds it to the caller's address; absent (stdio, a local process), no limit.
   */
  searchAllow?: () => number;
  /** Searches per caller per minute, GET /search and search_record together (S255). Default SEARCH_RATE_LIMIT_PER_MIN. */
  searchRateLimitPerMin?: number;
  /**
   * S255: search_record is offered (S254 GET /search's switch, NABLAZ_SEARCH=on; main.ts reads it for stdio and HTTP
   * alike). Default false: the tool is not registered, so tools/list does not name it and a call is an unknown tool.
   */
  searchEnabled?: boolean;
};

export function readServer(opts: ReadServerOptions = {}): McpServer {
  const base = opts.readerUrl ?? DEFAULT_READER_URL;
  const get = opts.fetch ?? fetch;
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  server.registerTool(
    READ_TOOL,
    {
      title: READ_TOOL_TITLE,
      description: READ_TOOL_DESCRIPTION,
      inputSchema: {
        chainId: z.number().int().positive().describe("EVM chain id, for example 42161 (Arbitrum One), 8453 (Base), 137 (Polygon), 10 (OP Mainnet) or 59144 (Linea)"),
        address: z.string().describe("The subject address, 0x-prefixed"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(READ_MAX_LIMIT)
          .optional()
          .describe(
            "At most this many facts (1 to 200): the answer starts with totals for the whole subject (facts by kind, source and permission, distinct counterparties, the first and last block, sums per token where there are payments) and gives next for the following page. Omitted: every fact, with totals last; for a very large record it can be the first page instead, newest facts first, which then starts with partial: true",
          ),
        cursor: z.string().optional().describe("The next value of the previous page, to read the following one; give with limit"),
        group: z.enum(["permission", "date"]).optional().describe("permission: the facts permission by permission; date: in time order, each UTC day named with its whole count; give with limit"),
        permission: z
          .string()
          .optional()
          .describe("Only the facts under this permission, as a fact names it: a delegation or spend permission hash, a grant id, or the policy hash an entry was written under; give with limit"),
        order: z.enum(["oldest", "newest"]).optional().describe("Which facts come first: oldest (when omitted) or newest; give with limit. A cursor keeps the order of the page it came from"),
      },
      annotations: { title: READ_TOOL_TITLE, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ chainId, address, limit, cursor, group, permission, order }) => {
      const url = new URL(`/read/${chainId}/${encodeURIComponent(address)}${readQuery({ limit, cursor, group, permission, order })}`, base);
      const readiness = await readerReadiness(base, get);
      if (readiness === "unreachable") return { isError: true, content: [{ type: "text", text: "the reader did not answer" }] };
      // R-S202-4: not ready is the same {"ready":false} as /read's 503, never an empty record. The literal is in the
      // error text itself too (S213-SE7), so the signal is byte-identical on both doors.
      const notReady = { isError: true, content: [{ type: "text" as const, text: `GET ${url.pathname}: HTTP 503 ${NOT_READY_BODY}` }, { type: "text" as const, text: NOT_READY_BODY }] };
      if (readiness === "not ready") return notReady;
      const dated = readiness === "dated";
      let res: Response;
      try {
        res = dated ? await get(url, { headers: { [SERVE_HEADER]: SERVE_DATED } }) : await get(url);
      } catch (e) {
        // The reader's URL (a loopback address) and the fetch error text are the server's, not the caller's (row K).
        console.error(`reader unreachable on GET ${url.pathname}: ${String(e)}`);
        return { isError: true, content: [{ type: "text", text: "the reader did not answer" }] };
      }
      const body = await res.text();
      // R-S245-1: asked dated, a reader with nothing to date answers its own {"ready":false}: the same not-ready result.
      if (dated && res.status === 503 && body === NOT_READY_BODY) return notReady;
      // S256: a page stopped by the reader's time limit (503, marked): this server's own copy of the words, never the body.
      if (res.status === 503 && res.headers.get(READ_TIMEOUT_HEADER) === READ_TIMEOUT_MARK)
        return { isError: true, content: [{ type: "text", text: `GET ${url.pathname}: HTTP 503` }, { type: "text", text: READ_TIMEOUT_TEXT }] };
      if (res.status >= 500) logReaderError(res.status, url.pathname, body);
      if (!res.ok) {
        const text = res.status >= 500 ? `reader error (status ${res.status})` : body;
        return { isError: true, content: [{ type: "text", text: `GET ${url.pathname}: HTTP ${res.status}` }, { type: "text", text }] };
      }
      const parsed = JSON.parse(body) as { asOfBlock?: string; current?: boolean; asOf?: string } & Parameters<typeof partLine>[0];
      const { asOfBlock, current, asOf } = parsed;
      // R-S245-1: the line says not current whenever the body does; its time is the body's asOf, never the clock.
      const line = current === false ? `chain ${chainId}, as of block ${asOfBlock}, NOT CURRENT: indexed as of ${asOf}` : `chain ${chainId}, as of block ${asOfBlock}`;
      return { content: [{ type: "text", text: line + partLine(parsed) }, { type: "text", text: body }] };
    },
  );
  if (!opts.searchEnabled) return server;
  server.registerTool(
    SEARCH_TOOL,
    {
      title: SEARCH_TOOL_TITLE,
      description: SEARCH_TOOL_DESCRIPTION,
      inputSchema: SEARCH_INPUT,
      annotations: { title: SEARCH_TOOL_TITLE, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      // S255: the per-caller search budget, before the reader is asked anything.
      const wait = opts.searchAllow?.() ?? 0;
      if (wait) return { isError: true, content: [{ type: "text", text: `GET /search: HTTP 429 (retry after ${wait} s)` }, { type: "text", text: searchLimitText(wait, opts.searchRateLimitPerMin) }] };
      const path = searchPath(args);
      const url = new URL(path, base);
      const readiness = await readerReadiness(base, get, SEARCH_READY_TIMEOUT_MS);
      if (readiness === "unreachable") return { isError: true, content: [{ type: "text", text: "the reader did not answer" }] };
      // As the tx door: a reader behind the head gate is not ready here (no dated search).
      const searchNotReady = { isError: true, content: [{ type: "text" as const, text: `GET /search: HTTP 503 ${NOT_READY_BODY}` }, { type: "text" as const, text: NOT_READY_BODY }] };
      if (readiness !== "ready") return searchNotReady;
      let res: Response;
      try {
        res = await get(url);
      } catch (e) {
        console.error(`reader unreachable on GET /search: ${String(e)}`);
        return { isError: true, content: [{ type: "text", text: "the reader did not answer" }] };
      }
      const body = await res.text();
      // S255: stopped by the reader's time limit: say so (never an empty result, never "reader error").
      // S255: refused by the reader (a statement past its limit, the search past its deadline, too many at once): say
      // which, in the reader's words (never an empty result, never "reader error").
      const refusal = searchRefusalOf(res.status, res.headers);
      if (refusal) return { isError: true, content: [{ type: "text", text: `GET /search: HTTP 503 (${refusal})` }, { type: "text", text: SEARCH_REFUSALS[refusal] }] };
      // S255 round 2: the reader's marked not-ready (no checkpoint) or off (a flag mismatch): not ready, never "reader error".
      const unavailable = searchUnavailableOf(res.status, res.headers);
      if (unavailable === "off") console.error(searchFlagMismatch("search_record"));
      if (unavailable) return searchNotReady;
      if (res.status >= 500) logReaderError(res.status, "/search", body);
      if (!res.ok) {
        const text = res.status >= 500 ? `reader error (status ${res.status})` : body;
        return { isError: true, content: [{ type: "text", text: `GET /search: HTTP ${res.status}` }, { type: "text", text }] };
      }
      const { chains, asOfBlock, facts, more } = JSON.parse(body) as { chains?: number[]; asOfBlock?: Record<string, string>; facts?: unknown[]; more?: boolean };
      // In the body's own chain order (an object's integer keys would come back sorted).
      const at = (chains ?? Object.keys(asOfBlock ?? {}).map(Number)).map((c) => `chain ${c} as of block ${asOfBlock?.[String(c)]}`).join(", ");
      const line = `${facts?.length ?? 0} fact${facts?.length === 1 ? "" : "s"} found${more ? " (more not shown)" : ""}; ${at}`;
      return { content: [{ type: "text", text: line }, { type: "text", text: body }] };
    },
  );
  return server;
}
