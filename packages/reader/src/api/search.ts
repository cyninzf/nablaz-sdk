// GET /search, record search (the AI design §4, tool search_record): entries found by plain facts when a visitor has no
// link and no hash: a UTC time window, an amount, a token and an address prefix. Every answer is the same fact GET /read
// serves for the same row (src/api/read.ts builders, the same labels and explanations, R11–R15 included), newest first,
// at most SEARCH_LIMIT, with `more` when cut. Nothing found is an empty list with the block each chain was checked at,
// never a guess. src/api/index.ts runs the statements and builds the rows; this file holds the flag, the parsing, the
// bounds, the SQL text and the answer. Here, beside src/api/read.ts: src/api/** is outside Ponder's build id
// (scripts/bid.mjs); the indexes it needs are in ponder.schema.ts (`*_amount`, `*_time` and the per-side indexes).
//
// OFF unless SEARCH_ENV is exactly "on" (the NABLAZ_TX pattern): off, every request answers 503 {"ready":false} at
// once and issues no statement. It stays off until the schema that carries its indexes is the one served, and a plain
// EXPLAIN there shows them used.
//
// What is matched, and nothing else (no names, no fuzzy match): the time window on the block time; the amount and the
// token on a fact's own amount and token columns; the address prefix on each party column of the fact (SEARCH_TABLES).
//
// Hardening (S255), before the flag can ever be on: an amount or an address prefix needs a time window (at most
// SEARCH_MAX_WINDOW_DAYS). One budget per request (S255 round 2, src/api/search-route.ts): a slot is taken at admission
// (at most SEARCH_MAX_CONCURRENT searches at once; one more is refused, never queued), and one deadline
// (SEARCH_DEADLINE_MS) starts there and covers the checkpoint read, the statements and the enrichment together. Every
// database statement, the search statements and every enrichment read alike, runs in a transaction under SET LOCAL
// statement_timeout of at most SEARCH_TIMEOUT_MS and never past the time left; a statement stopped by it is an error
// that says so (SEARCH_REFUSALS), never a 200 with missing data. A search makes at most SEARCH_PROVIDER_CALLS provider
// (RPC) calls for NablaZ labels, each one counted as made (a (chain, mandate, block) code hash once, the canonical
// hashes once per chain); a fact past the budget carries no label and says the label was not looked up
// (LABEL_NOT_LOOKED_UP), never a guessed one. A fact whose key or set subject GET /read refuses (422, R5) is withheld,
// with a note, and never takes an eligible fact's place: the cut at SEARCH_LIMIT and `more` count eligible facts only
// (runSearch). The per-caller rate limit is the front's (packages/mcp/src/search-limits.ts), on GET /search and
// search_record together.

import type { Address, Hex } from "viem";
import { STANDARD_TOKENS } from "../standard-tokens";
import type { NablaLabel } from "./nabla-label";
import { codeHashNeed, labelsFrom, type AccountHistory } from "./label-history";
import { isV3Row, notDeterminableNotes, paymentFacts, railFacts, recordFacts, redemptionFacts, signersView, vaultPaymentFacts, type CiteResolution, type Fact } from "./read";
import { permissionIdOf as permissionIdOfRow } from "./feed";
import { subjectRef } from "./tx";
import { withUtc } from "./utc";
import { withOwnParties } from "./own-subject";
import { GRANT_NOT_IN_SEARCH, emptyTermsContext, type TermsContext } from "./permission-terms";

export const SEARCH_ENV = "NABLAZ_SEARCH";
export const searchEnabled = (env: Record<string, string | undefined> = process.env) => env[SEARCH_ENV] === "on";

/** At most this many facts per answer; `more` says when there were others. */
export const SEARCH_LIMIT = 20;
/** The longest time window, in days, counted inclusively (a from=to date is one day). */
export const SEARCH_MAX_WINDOW_DAYS = 31;
/** The shortest address prefix, in hex characters after 0x. */
export const SEARCH_MIN_PREFIX = 6;
/** The widest amount range: amountMax <= amountMin × 5/4 (a ±11% band around a centre value). */
export const SEARCH_AMOUNT_RATIO = { num: 5n, den: 4n } as const;
/** The only parameters accepted. Any other (a name, a free-text query) is a 400. */
export const SEARCH_PARAMS = ["chain", "from", "to", "amountMin", "amountMax", "token", "counterparty"] as const;

/**
 * The time limit of each search statement, milliseconds (S255). The S254 measurement (docs/reader/search.md) put every
 * representative search at 7-17 ms on a 4M-row test database with its indexes; 3 s is about 175 times the slowest,
 * room for a cold cache and a busier database, and short enough that a statement the indexes cannot serve is stopped
 * long before Ponder's own 30 s read-pool limit.
 */
export const SEARCH_TIMEOUT_MS = 3_000;
/** The answer when a statement hits SEARCH_TIMEOUT_MS: an error, never an empty list (nothing was searched to the end). */
export const SEARCH_TIMEOUT_ERROR = `the search took too long (more than ${SEARCH_TIMEOUT_MS / 1000} s) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again`;
/** Set by the reader on a refused search (with 503): timeout, deadline or busy (SEARCH_REFUSALS), so the front can
 * tell it from an internal error and answer with the same words. */
export const SEARCH_TIMEOUT_HEADER = "x-nablaz-search";
export const SEARCH_TIMEOUT_MARK = "timeout";
/** An amount or an address prefix is matched only within a time window (S255). */
export const WINDOW_REQUIRED = `an amount (amountMin, amountMax) or a counterparty prefix needs a time window: give from and to as well, at most ${SEARCH_MAX_WINDOW_DAYS} days apart`;

/**
 * The most provider (RPC) calls one search makes for NablaZ labels (S255). Per chain with a label to read: the
 * canonical mandates' code hashes at the read block, read once (SEARCH_CANONICAL_CALLS); then one call per distinct
 * (chain, account, block) labelled, cached for the search. Rows past the budget carry no label (LABEL_NOT_LOOKED_UP).
 */
export const SEARCH_PROVIDER_CALLS = 5;
export const SEARCH_CANONICAL_CALLS = 2;
/**
 * Thrown by a provider client counting toward SEARCH_PROVIDER_CALLS when one more call would pass it. enrichSearch
 * plans within the budget, so this is the guard behind the plan: the row is served without a label and the note,
 * never a 500 (S255 round 2).
 */
export class LabelBudgetError extends Error {
  constructor() {
    super(`search label reads past ${SEARCH_PROVIDER_CALLS} provider calls`);
    this.name = "LabelBudgetError";
  }
}
/** On a fact past the budget, in place of a label: none is given, and none is guessed. */
export const LABEL_NOT_LOOKED_UP = `label not looked up: a search makes at most ${SEARCH_PROVIDER_CALLS} provider calls for NablaZ labels; GET /read/:chainId/:address gives this subject's label`;

/**
 * One end-to-end limit per search (S255), milliseconds: its statements, the reads of its rows and the enrichment
 * (labels, cites, signers) together; the statement limit (SEARCH_TIMEOUT_MS) still bounds each statement. 10 s: far
 * above a normal search (tens of ms measured, plus at most SEARCH_PROVIDER_CALLS RPC reads), below the proxies' and
 * clients' own timeouts, and it bounds how long a search can hold one of the reader's read connections.
 */
export const SEARCH_DEADLINE_MS = 10_000;
export const SEARCH_DEADLINE_ERROR = `the search took too long (more than ${SEARCH_DEADLINE_MS / 1000} s in all) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again`;
/**
 * At most this many searches run at once in one reader (S255); one more is refused at once (SEARCH_BUSY_ERROR), not
 * queued. Two of the read-only pool's 9 connections (packages/mcp/src/search-limits.ts), leaving the rest to GET /read,
 * /feed, /count and the tx door.
 */
export const SEARCH_MAX_CONCURRENT = 2;
export const SEARCH_BUSY_ERROR = "search is busy (too many searches at once), so nothing was searched: try again in a few seconds";
/** The three refusals the reader marks (SEARCH_TIMEOUT_HEADER) on its 503, and the words of each. */
export const SEARCH_REFUSALS = { timeout: SEARCH_TIMEOUT_ERROR, deadline: SEARCH_DEADLINE_ERROR, busy: SEARCH_BUSY_ERROR } as const;
export type SearchRefusal = keyof typeof SEARCH_REFUSALS;
/**
 * S255 round 2: the reader's other 503s on GET /search, {"ready":false}, carry the same header: `off`, the reader's
 * NABLAZ_SEARCH is not "on" (a front that relays search while its reader does not: a flag mismatch); `not-ready`, no
 * checkpoint for a searched chain yet (or no served schema). The front answers both as not ready, never as an internal
 * error (packages/mcp/src/search-limits.ts searchUnavailableOf).
 */
export const SEARCH_UNAVAILABLE = ["off", "not-ready"] as const;
export type SearchUnavailable = (typeof SEARCH_UNAVAILABLE)[number];

/**
 * S255 round 2: how deep the record_entries arms read, round by round, when withheld facts (key or set subjects GET
 * /read refuses) fill them: SEARCH_LIMIT + 1 first, as every arm, then twice as deep each round. Only record entries
 * can be withheld, so only their arms go deeper. Past the last round, `more` is true and a note says the rows examined
 * were filled with withheld facts (SCAN_STOPPED).
 */
export const SEARCH_SCAN_LIMITS = [SEARCH_LIMIT + 1, 2 * (SEARCH_LIMIT + 1), 4 * (SEARCH_LIMIT + 1), 8 * (SEARCH_LIMIT + 1)] as const;
export const SCAN_STOPPED = `withheld facts filled the newest ${SEARCH_SCAN_LIMITS[SEARCH_SCAN_LIMITS.length - 1]} record entries examined per party column, so the search stopped there; more facts may match: narrow the dates or the prefix`;

/**
 * The verified-standard stablecoin amounts in dollars are read against: Circle's native USDC (6 decimals) on Arbitrum
 * One and Base (src/standard-tokens.ts). The list's other tokens are searched by address, in their smallest unit.
 */
export const USD_SYMBOL = "USDC";
export const USD_DECIMALS = 6;
/** By address: bridged USDC.e calls itself USDC too. */
const NATIVE_USDC: Record<number, Hex> = { 42161: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", 8453: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" };
const USD_CHAINS = [42161, 8453];
export const usdTokensOn = (chainId: number): Hex[] =>
  STANDARD_TOKENS.filter((e) => e.chainId === chainId && e.token.toLowerCase() === NATIVE_USDC[chainId]).map((e) => e.token.toLowerCase() as Hex);

/** The tables searched, the kind each serves, its amount and token columns, and its party columns (snake_case). */
export const SEARCH_TABLES = {
  record_entries: { rank: 0, token: "asset", amount: "amount", sides: ["subject", "counterparty"] },
  vault_payments: { rank: 1, token: "token", amount: "value", sides: ["account", "payee"] },
  external_payments: { rank: 2, token: "token", amount: "amount", sides: ["payer", "payee"] },
  rail_settlements: { rank: 3, token: "token", amount: "amount", sides: ["authorizer", "intake", "final_receiver"] },
  external_redemptions: { rank: 4, token: null, amount: null, sides: ["root_delegator", "delegator", "delegate"] },
} as const satisfies Record<string, { rank: number; token: string | null; amount: string | null; sides: readonly string[] }>;
export type SearchTable = keyof typeof SEARCH_TABLES;
export const SEARCH_TABLE_NAMES = Object.keys(SEARCH_TABLES) as SearchTable[];

/** On every answer past the flag: what is searched, and what is not. */
export const SEARCH_SCOPE_NOTE =
  "searched: NablaZ record entries and vault payments, spend-permission and delegation payments, EIP-3009 rail settlements and delegation redemptions, by block time, amount, token and address prefix; never by name; spend permissions and their approvals and revocations, credit-line events and ERC-8004 feedback are read on a subject's own page only";
export const REDEMPTIONS_NOT_BY_AMOUNT = "delegation redemptions carry no amount or token, so they are not matched when amountMin, amountMax or token is given; their payments are";
export const usdNote = (chains: number[]) =>
  `amounts in US dollars, matched only on the verified-standard list: native ${USD_SYMBOL} (${USD_DECIMALS} decimals) on chain${chains.length === 1 ? "" : "s"} ${chains.join(", ")}`;
export const UNITS_NOTE = "amounts in the token's smallest unit, the integer the facts' amount and value carry (decimals are not indexed)";
export const NOTHING_FOUND = "nothing found: no indexed fact matches, at or below the block asOfBlock gives for each chain searched";

export type SearchQuery = {
  chains: number[];
  /** Block-time bounds, UTC epoch seconds, both inclusive. */
  window: { from: bigint; to: bigint } | null;
  /** In the token's smallest unit, both inclusive (dollars already converted). */
  amount: { min: bigint; max: bigint } | null;
  unit: "usd" | "token-units" | null;
  /** The token addresses matched on each chain (lowercase); null: any token. */
  tokens: Map<number, Hex[]> | null;
  /** The prefix, lowercase with 0x, and the half-open range [lo, hi) of every string that starts with it (hi null: no upper end). */
  counterparty: { prefix: string; lo: string; hi: string | null } | null;
  /** Chains of the request left out, with why. */
  skipped: { chainId: number; reason: string }[];
  /** The request as understood, for the answer. */
  echo: Record<string, string>;
};

type Err = { error: string; status?: 400 | 404 };
const err = (error: string, status: 400 | 404 = 400): Err => ({ error, status });

const DAY = 86_400n;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z?$/;

/** A UTC date (whole day: its first second, or with `end` its last) or a UTC time, as epoch seconds; null if neither. */
export function parseUtc(s: string, end: boolean): bigint | null {
  const d = DATE.exec(s);
  const t = d ? null : TIME.exec(s);
  const m = d ?? t;
  if (!m) return null;
  const [y, mo, da, h, mi, se] = [m[1], m[2], m[3], t?.[4] ?? "0", t?.[5] ?? "0", t?.[6] ?? "0"].map(Number) as number[];
  const ms = Date.UTC(y!, mo! - 1, da!, h!, mi!, se!);
  const back = new Date(ms);
  // Round trip: 2026-02-30 or 25:00 is not a time.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo! - 1 || back.getUTCDate() !== da || back.getUTCHours() !== h || back.getUTCMinutes() !== mi || back.getUTCSeconds() !== se) return null;
  const sec = BigInt(ms / 1000);
  return d && end ? sec + DAY - 1n : sec;
}

/** "12", "12.5", "0.01" dollars → smallest USDC units; null when not such a number. */
export function parseUsd(s: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1]!) * 10n ** BigInt(USD_DECIMALS) + BigInt((m[2] ?? "").padEnd(USD_DECIMALS, "0"));
}

/** The half-open range of strings starting with `prefix` (lowercase hex after 0x): [prefix, prefix + 1). */
export function prefixRange(prefix: string): { lo: string; hi: string | null } {
  const digits = prefix.slice(2);
  const next = (BigInt(`0x${digits}`) + 1n).toString(16).padStart(digits.length, "0");
  return { lo: prefix, hi: next.length > digits.length ? null : `0x${next}` };
}

/** The query string, every value as given: one value per name. */
export function parseSearch(params: Record<string, string[]>, served: number[]): SearchQuery | Err {
  for (const [k, v] of Object.entries(params)) {
    if (!(SEARCH_PARAMS as readonly string[]).includes(k))
      return err(`unknown parameter "${k}": search matches only ${SEARCH_PARAMS.join(", ")}; it holds addresses, not names, and matches no name`);
    if (v.length !== 1) return err(`parameter "${k}" given ${v.length} times`);
  }
  const p = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v[0]!])) as Partial<Record<(typeof SEARCH_PARAMS)[number], string>>;
  const echo: Record<string, string> = {};

  // chain
  let chains = served;
  if (p.chain !== undefined) {
    if (!/^\d{1,10}$/.test(p.chain) || !served.includes(Number(p.chain))) return err(`chain ${p.chain} is not read here`, 404);
    chains = [Number(p.chain)];
    echo.chain = p.chain;
  }

  // from, to
  let window: SearchQuery["window"] = null;
  if (p.from !== undefined || p.to !== undefined) {
    if (p.from === undefined || p.to === undefined) return err("from and to go together: give both (a single day is from=to=YYYY-MM-DD)");
    const from = parseUtc(p.from, false);
    const to = parseUtc(p.to, true);
    if (from === null) return err("from must be a UTC date (YYYY-MM-DD) or time (YYYY-MM-DDTHH:MM[:SS]Z)");
    if (to === null) return err("to must be a UTC date (YYYY-MM-DD) or time (YYYY-MM-DDTHH:MM[:SS]Z)");
    if (to < from) return err("to is before from");
    if (to - from + 1n > BigInt(SEARCH_MAX_WINDOW_DAYS) * DAY) return err(`the time window may be at most ${SEARCH_MAX_WINDOW_DAYS} days`);
    window = { from, to };
    echo.from = p.from;
    echo.to = p.to;
  }

  // token
  const skipped: SearchQuery["skipped"] = [];
  let tokens: SearchQuery["tokens"] = null;
  let unit: SearchQuery["unit"] = null;
  const usdOn = (cs: number[], why: string) => {
    const on = cs.filter((c) => usdTokensOn(c).length > 0);
    for (const c of cs) if (!on.includes(c)) skipped.push({ chainId: c, reason: why });
    return on;
  };
  if (p.token !== undefined) {
    if (/^0x[0-9a-fA-F]{40}$/.test(p.token)) {
      const t = p.token.toLowerCase() as Hex;
      const listedOn = USD_CHAINS.filter((c) => usdTokensOn(c).includes(t));
      // A listed address is that chain's USDC; on another chain the same address is another contract, if any. Without a
      // chain, the listed address is searched where it is listed.
      if (listedOn.length && p.chain === undefined) chains = chains.filter((c) => listedOn.includes(c));
      unit = chains.every((c) => listedOn.includes(c)) ? "usd" : "token-units";
      tokens = new Map(chains.map((c) => [c, [t]]));
    } else if (/^[A-Za-z][A-Za-z0-9.]{0,10}$/.test(p.token)) {
      if (p.token.toUpperCase() !== USD_SYMBOL)
        return err(`token ${p.token} is not searched by symbol (${USD_SYMBOL} on chains ${USD_CHAINS.join(", ")}); give the token's address instead`);
      chains = usdOn(chains, `${USD_SYMBOL} is not searched by symbol on this chain; give the token's address`);
      if (!chains.length) return err(`${USD_SYMBOL} is searched by symbol only on chains ${USD_CHAINS.join(", ")}`);
      unit = "usd";
      tokens = new Map(chains.map((c) => [c, usdTokensOn(c)]));
    } else return err("token must be a symbol on the verified-standard list or a token address");
    echo.token = p.token;
  }

  // amountMin, amountMax
  let amount: SearchQuery["amount"] = null;
  if (p.amountMin !== undefined || p.amountMax !== undefined) {
    if (p.amountMin === undefined || p.amountMax === undefined) return err("amountMin and amountMax go together: give both (an exact amount is amountMin=amountMax)");
    if (unit === null) {
      // No token: dollars, on the verified-standard stablecoins only.
      chains = usdOn(chains, "dollar amounts are not searched on this chain; give token as an address and amounts in its smallest unit");
      if (!chains.length) return err(`amounts without a token are in dollars, matched on the verified-standard list only (${USD_SYMBOL} on chains ${USD_CHAINS.join(", ")}); give token as an address and amounts in its smallest unit`);
      unit = "usd";
      tokens = new Map(chains.map((c) => [c, usdTokensOn(c)]));
    }
    const read = unit === "usd" ? parseUsd : (s: string) => (/^\d{1,78}$/.test(s) ? BigInt(s) : null);
    const min = read(p.amountMin);
    const max = read(p.amountMax);
    const form = unit === "usd" ? "dollars, at most 6 decimals (for example 12 or 0.01)" : "an integer in the token's smallest unit";
    if (min === null) return err(`amountMin must be ${form}`);
    if (max === null) return err(`amountMax must be ${form}`);
    if (max < min) return err("amountMax is below amountMin");
    if (max * SEARCH_AMOUNT_RATIO.den > min * SEARCH_AMOUNT_RATIO.num) return err("the amount range is too wide: amountMax may be at most 1.25 times amountMin; narrow it or add a time window and search around one value");
    amount = { min, max };
    echo.amountMin = p.amountMin;
    echo.amountMax = p.amountMax;
  }

  // counterparty
  let counterparty: SearchQuery["counterparty"] = null;
  if (p.counterparty !== undefined) {
    if (!/^0x[0-9a-fA-F]*$/.test(p.counterparty) || p.counterparty.length - 2 > 64) return err("counterparty must be a hex prefix: 0x and at least 6 hex characters");
    if (p.counterparty.length - 2 < SEARCH_MIN_PREFIX) return err(`counterparty must have at least ${SEARCH_MIN_PREFIX} hex characters after 0x`);
    const prefix = p.counterparty.toLowerCase();
    counterparty = { prefix, ...prefixRange(prefix) };
    echo.counterparty = p.counterparty;
  }

  if (!window && !amount && !counterparty) return err("give at least one of: a time window (from and to), an amount (amountMin and amountMax), or a counterparty prefix");
  if (!window && (amount || counterparty)) return err(WINDOW_REQUIRED);
  if (chains.length === 0) return err(`token ${p.token} names no chain searched here`);
  return { chains, window, amount, unit, tokens, counterparty, skipped, echo };
}

// ── SQL ─────────────────────────────────────────────────────────────

const HEX_LIT = /^0x[0-9a-f]*$/;
const IDENT = /^[a-z_]+$/;
const hexLit = (s: string) => {
  if (!HEX_LIT.test(s)) throw new Error(`not a lowercase hex literal: ${s}`);
  return `'${s}'`;
};
const num = (n: bigint) => `${BigInt(n).toString()}::numeric(78)`;
const ident = (s: string) => {
  if (!IDENT.test(s)) throw new Error(`not an identifier: ${s}`);
  return s;
};

/** The columns each arm returns: enough to order and to fetch the row by id. */
export const HIT_COLUMNS = "id, chain_id, block_timestamp, block_number, log_index";

/**
 * One chain's statement: per searched table, and per party column when a prefix is given (one arm per index), the
 * newest SEARCH_LIMIT + 1 rows at or below `asOf`, all arms in one UNION ALL. Every value is validated before it is
 * written into the text (hex, integers); nothing of the request reaches it unchecked.
 */
export function searchSql(schema: string, chainId: number, asOf: bigint, q: SearchQuery, o: { recordLimit?: number } = {}): string {
  const recordLimit = o.recordLimit ?? SEARCH_LIMIT + 1;
  if (!Number.isSafeInteger(recordLimit) || recordLimit < SEARCH_LIMIT + 1) throw new Error(`not a row limit: ${recordLimit}`);
  if (!/^[A-Za-z0-9_-]+$/.test(schema)) throw new Error(`not a schema name: ${schema}`);
  if (!Number.isSafeInteger(chainId)) throw new Error("not a chain id");
  const arms: string[] = [];
  for (const table of SEARCH_TABLE_NAMES) {
    const t = SEARCH_TABLES[table];
    const tokens = q.tokens?.get(chainId);
    if ((q.amount || q.tokens) && (t.amount === null || t.token === null)) continue;
    if (q.tokens && !tokens?.length) continue;
    const where = [`chain_id = ${chainId}`, `block_number <= ${num(asOf)}`];
    if (q.window) where.push(`block_timestamp >= ${num(q.window.from)}`, `block_timestamp <= ${num(q.window.to)}`);
    if (tokens) where.push(`${ident(t.token!)} in (${tokens.map(hexLit).join(", ")})`);
    if (q.amount) where.push(`${ident(t.amount!)} >= ${num(q.amount.min)}`, `${ident(t.amount!)} <= ${num(q.amount.max)}`);
    const sides: (string | null)[] = q.counterparty ? [...t.sides] : [null];
    for (const side of sides) {
      const w = [...where];
      if (side !== null) {
        w.push(`${ident(side)} >= ${hexLit(q.counterparty!.lo)}`);
        if (q.counterparty!.hi !== null) w.push(`${ident(side)} < ${hexLit(q.counterparty!.hi)}`);
        // The range drives the index; it also admits a shorter value that is a prefix of prefix + 1 (a 20-byte address
        // under a prefix longer than 40 hex characters, where a column also holds 32-byte ids). This keeps exactly the
        // values that start with the prefix.
        w.push(`left(${ident(side)}, ${q.counterparty!.prefix.length}) = ${hexLit(q.counterparty!.prefix)}`);
      }
      arms.push(
        // `arm`: which arm found the row, so runSearch can tell an arm that returned its whole limit (S255 round 2).
        `(select '${table}' as t, '${table}:${side === null ? "" : ident(side)}' as arm, ${HIT_COLUMNS} from "${schema}".${table} where ${w.join(" and ")} order by block_timestamp desc, block_number desc, log_index desc limit ${table === "record_entries" ? recordLimit : SEARCH_LIMIT + 1})`,
      );
    }
  }
  return arms.join("\nunion all\n");
}

// ── Answer ──────────────────────────────────────────────────────────

export type SearchHit = { table: SearchTable; id: string; chainId: number; blockTimestamp: bigint; blockNumber: bigint; logIndex: number };

/** A database row of searchSql, as either driver returns it (numeric as string or bigint). */
export function hitOf(r: Record<string, unknown>): SearchHit {
  const table = String(r.t) as SearchTable;
  if (!(table in SEARCH_TABLES)) throw new Error(`not a searched table: ${table}`);
  return { table, id: String(r.id), chainId: Number(r.chain_id), blockTimestamp: BigInt(String(r.block_timestamp)), blockNumber: BigInt(String(r.block_number)), logIndex: Number(r.log_index) };
}

/** Newest first: (block time, chain, block, log index) descending, then the table's rank. */
export function compareHits(a: SearchHit, b: SearchHit): number {
  const k = (h: SearchHit) => [h.blockTimestamp, BigInt(h.chainId), h.blockNumber, BigInt(h.logIndex)];
  const [x, y] = [k(a), k(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]! ? -1 : 1;
  return SEARCH_TABLES[a.table].rank - SEARCH_TABLES[b.table].rank;
}

/** Every arm's hits, each row once (a row can match two party columns), newest first, cut at `limit`. */
export function mergeHits(hits: SearchHit[], limit = SEARCH_LIMIT): { hits: SearchHit[]; more: boolean } {
  const seen = new Map<string, SearchHit>();
  for (const h of hits) seen.set(`${h.table}\u0000${h.id}`, h);
  const all = [...seen.values()].sort(compareHits);
  return { hits: all.slice(0, limit), more: all.length > limit };
}

type Row = Record<string, any>;

/** The subject column of each kind: the column GET /read selects the row on (as src/api/tx.ts TX_SUBJECT_FIELD). */
export const SEARCH_SUBJECT_FIELD: Record<SearchTable, string> = {
  record_entries: "subject",
  vault_payments: "account",
  external_payments: "payer",
  rail_settlements: "authorizer",
  external_redemptions: "delegator",
};

/** What the fact builders need beside the rows, exactly what GET /read gives them for the same rows. */
export type SearchContext = {
  /** The NablaZ label at a row's own log, for an account's own record entries and its vault payments; null otherwise. */
  labels: Map<Row, NablaLabel | null>;
  /** R7 cite resolutions of record rows, by row id. */
  cites: Map<string, CiteResolution>;
  /** The permission rows of the payments, by external_permissions id. */
  paymentPermissions: Map<string, Row>;
  /** Rows of an indexed NablaZ account whose label was past SEARCH_PROVIDER_CALLS: served with no label (S255). */
  unlabelled?: Set<Row>;
  /** P4 (S257): each chain's GRANT_SET terms. GET /search gives none (its provider-call budget is for labels): absent, a
   *  grant's terms are "not read" with GRANT_NOT_IN_SEARCH. */
  terms?: Map<number, TermsContext>;
};

/**
 * The subject of a searched fact (S255): an account address (20 bytes), or a NablaRecordV3 key or set id (32 bytes),
 * kept with its form so it links to its own GET /read/:chainId/:subject page; otherwise none, with the reason.
 */
export type SearchSubject = { subject: Hex; subjectField: string; subjectForm: "address" | "key-or-set" } | { subject: null; subjectField: null; subjectReason: string };
export function searchSubjectOf(row: Row, field: string): SearchSubject {
  const ref = subjectRef(row[field]);
  return ref === null
    ? { subject: null, subjectField: null, subjectReason: `the cited row has no ${field} address` }
    : { subject: ref.subject, subjectField: field, subjectForm: ref.form };
}

/** A searched fact; past the label budget its label and shape are null and labelNote says why (S255). */
export type SearchFact = (Fact | (Omit<Fact, "label" | "shape"> & { label: null; shape: null; labelNote: string })) & SearchSubject;

/** The one fact GET /read builds for `row` of `table`, with its subject. */
export function factOf(table: SearchTable, row: Row, x: SearchContext): SearchFact {
  if (x.unlabelled?.has(row)) {
    // Built as for a subject that is no NablaZ account, then the label removed: none is given, none is guessed.
    const { label: _l, shape: _s, ...rest } = factOf(table, row, { ...x, labels: new Map(), unlabelled: undefined });
    return { ...rest, label: null, shape: null, labelNote: LABEL_NOT_LOOKED_UP };
  }
  const label = x.labels.get(row) ?? null;
  const fs =
    table === "record_entries"
      ? recordFacts([row], label, x.cites, x.terms?.get(Number(row.chainId)) ?? { ...emptyTermsContext(), grantReason: GRANT_NOT_IN_SEARCH })
      : table === "vault_payments"
        ? vaultPaymentFacts([row], label)
        : table === "external_payments"
          ? paymentFacts([row], x.paymentPermissions)
          : table === "rail_settlements"
            ? railFacts([row])
            : redemptionFacts([row]);
  if (fs.length !== 1) throw new Error(`a fact builder made ${fs.length} facts from one row`);
  return { ...fs[0]!, ...searchSubjectOf(row, SEARCH_SUBJECT_FIELD[table]) };
}

/** What runSearch selected (S255 round 2): the eligible rows served, in order; the withheld rows noted; `more`. */
export type SearchSelection = {
  /** At most SEARCH_LIMIT eligible rows, newest first. */
  served: { hit: SearchHit; row: Row }[];
  /** Withheld rows ranked before the first eligible row not served (all of them when none was cut), with why. */
  withheld: { hit: SearchHit; row: Row; why: string }[];
  /** More eligible facts match than were served (or may: scanStopped). */
  more: boolean;
  /** The record arms reached the last of SEARCH_SCAN_LIMITS still full: `more` is true because there may be more. */
  scanStopped: boolean;
};

/** The answer body: the facts of the served rows in order, the withheld rows' notes, `more` for eligible facts. */
export function searchBody(q: SearchQuery, asOf: Map<number, bigint>, sel: SearchSelection, x: SearchContext) {
  const facts = sel.served.map((s) => factOf(s.hit.table, s.row, x));
  const notes = [SEARCH_SCOPE_NOTE];
  if (q.unit === "usd") notes.push(usdNote(q.chains));
  if (q.unit === "token-units") notes.push(UNITS_NOTE);
  if (q.amount || q.tokens) notes.push(REDEMPTIONS_NOT_BY_AMOUNT);
  for (const s of q.skipped) notes.push(`chain ${s.chainId} not searched: ${s.reason}`);
  for (const w of sel.withheld)
    notes.push(`withheld: a fact about key or set subject ${w.hit.chainId}-${w.row.subject}: ${w.why}; GET /read refuses this subject (422), so search does not serve its facts`);
  if (sel.scanStopped) notes.push(SCAN_STOPPED);
  if (!facts.length && !sel.withheld.length) notes.push(NOTHING_FOUND);
  const unlabelled = facts.filter((f) => f.label === null).length;
  if (unlabelled) notes.push(`${unlabelled} fact${unlabelled === 1 ? "" : "s"} without a label: ${LABEL_NOT_LOOKED_UP}`);
  notes.push(...notDeterminableNotes(facts.filter((f): f is Fact & SearchSubject => f.label !== null)));
  return {
    query: q.echo,
    chains: q.chains,
    asOfBlock: Object.fromEntries(q.chains.map((c) => [String(c), asOf.get(c)!.toString()])),
    // NablaZ's own accounts (src/api/own-subject.ts): the label on a fact about one, or naming one as another party.
    facts: withUtc(withOwnParties((f) => f.cite.chainId, facts)),
    more: sel.more,
    notes,
  };
}

/** One read-only transaction's statements: the search statements and the rows they found, read by id. */
export type SearchTx = {
  /** Runs one statement (searchSql, or the SET LOCAL that bounds the next one). */
  query: (sql: string) => Promise<Record<string, unknown>[]>;
  /** The rows of `table` with these ids, read as GET /read reads that table. */
  rowsById: (table: SearchTable, ids: string[]) => Promise<Row[]>;
  /** The subject_signers rows of these key or set ids on the chain (S255 round 2: read here, so a withheld row is known before the cut). */
  signerRows: (chainId: number, subjects: Hex[]) => Promise<Row[]>;
};

/** What a search needs from the database: src/api/search-route.ts gives the served schema through Ponder; the tests give PGlite. */
export type SearchDeps = {
  schema: string;
  /** Each searched chain's indexed block: nothing above it is matched, and the answer names it. */
  asOf: Map<number, bigint>;
  /** Runs `fn` inside one transaction (BEGIN, then COMMIT, or ROLLBACK when it throws), every statement on one connection. */
  transaction: <T>(fn: (tx: SearchTx) => Promise<T>) => Promise<T>;
  /**
   * The labels, cite resolutions and payment permissions of the served rows, as GET /read builds them, in answer order
   * (newest first), the order the label lookups are spent in. After the transaction: no connection is held while the
   * chain is read. Every read stops by `deadline`.
   */
  context: (served: { table: SearchTable; row: Row }[], deadline: number) => Promise<SearchContext>;
};

/** The statement that bounds every later statement of the transaction (SET LOCAL ends with it). */
export const timeoutSql = (ms: number) => {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error(`not a timeout: ${ms}`);
  return `set local statement_timeout = ${ms}`;
};

/** A search past SEARCH_DEADLINE_MS, its statements and enrichment together. */
export class SearchDeadlineError extends Error {
  constructor() {
    super(SEARCH_DEADLINE_ERROR);
    this.name = "SearchDeadlineError";
  }
}
export function pastDeadline(deadline: number, now = Date.now()) {
  if (now > deadline) throw new SearchDeadlineError();
}

/**
 * S255 round 2: the limit of the next statement, ms: SEARCH_TIMEOUT_MS, never past the time the search has left; past
 * the deadline, SearchDeadlineError (no statement is started).
 */
export function statementMs(deadline: number, timeoutMs = SEARCH_TIMEOUT_MS, now = Date.now()): number {
  const left = Math.floor(deadline - now);
  if (left <= 0) throw new SearchDeadlineError();
  return Math.min(timeoutMs, left);
}

/** A search stopped by SEARCH_TIMEOUT_MS. */
export class SearchTimeoutError extends Error {
  constructor() {
    super(SEARCH_TIMEOUT_ERROR);
    this.name = "SearchTimeoutError";
  }
}

/** Postgres's query_canceled (57014), as either driver throws it, also when wrapped (drizzle sets `cause`). */
export function isStatementTimeout(e: unknown): boolean {
  for (let x = e as { code?: unknown; message?: unknown; cause?: unknown } | undefined, n = 0; x && n < 8; x = x.cause as typeof x, n++) {
    if (x.code === "57014") return true;
    if (typeof x.message === "string" && /canceling statement due to statement timeout/.test(x.message)) return true;
  }
  return false;
}

/** A statement cancelled this close to the deadline was cut by it (statementMs), not by SEARCH_TIMEOUT_MS. */
const STATEMENT_CLOCK_SLACK_MS = 50;

/**
 * S255 round 2: which refusal an error of a search is, or null (any other error: an internal one). A statement
 * stopped by its limit is the timeout, or the deadline when its limit was the time the search had left; an abort of
 * the checkpoint read at the deadline is the deadline.
 */
export function refusalOf(e: unknown, deadline: number, now = Date.now()): "timeout" | "deadline" | null {
  if (e instanceof SearchDeadlineError) return "deadline";
  if (e instanceof SearchTimeoutError) return "timeout";
  if (isStatementTimeout(e)) return now >= deadline - STATEMENT_CLOCK_SLACK_MS ? "deadline" : "timeout";
  const name = (e as { name?: unknown } | undefined)?.name;
  if (name === "AbortError" || name === "TimeoutError") return "deadline";
  return null;
}

const hitKey = (h: { table: SearchTable; id: string }) => `${h.table}|${h.id}`;

/**
 * One search: the statements and the reads of their rows in one transaction, each statement under its own limit
 * (statementMs); the eligible rows selected (selectRows); then the context of the served rows; the facts built as on
 * GET /read. Any statement stopped by its limit, here or in the context, is a refusal (refusalOf), never an answer.
 */
export async function runSearch(q: SearchQuery, d: SearchDeps, timeoutMs = SEARCH_TIMEOUT_MS, deadline = Date.now() + SEARCH_DEADLINE_MS) {
  try {
    const sel = await d.transaction((tx) => selectRows(q, d, tx, timeoutMs, deadline));
    pastDeadline(deadline);
    const x = await d.context(
      sel.served.map((s) => ({ table: s.hit.table, row: s.row })),
      deadline,
    );
    pastDeadline(deadline);
    return searchBody(q, d.asOf, sel, x);
  } catch (e) {
    const why = refusalOf(e, deadline);
    if (why === "deadline") throw e instanceof SearchDeadlineError ? e : new SearchDeadlineError();
    if (why === "timeout") throw e instanceof SearchTimeoutError ? e : new SearchTimeoutError();
    throw e;
  }
}

/**
 * S255 round 2: the rows a search serves. Every arm reads the newest SEARCH_LIMIT + 1 rows (record arms deeper each
 * round, SEARCH_SCAN_LIMITS); the rows are read by id and every key or set subject among them is checked as GET /read
 * checks it (signerRefusal), so a withheld row is known before the cut and never takes an eligible row's place. An arm
 * that returned its whole limit may have older rows not read: the order is known only down to the newest such arm's
 * last row, so only rows at or above it are counted. Done when more than SEARCH_LIMIT eligible rows are counted (more:
 * true), when no arm was full (more: whether more than SEARCH_LIMIT are eligible), or after the last round (more: true,
 * scanStopped).
 */
async function selectRows(q: SearchQuery, d: SearchDeps, tx: SearchTx, timeoutMs: number, deadline: number): Promise<SearchSelection> {
  const bound = () => tx.query(timeoutSql(statementMs(deadline, timeoutMs)));
  const hits = new Map<string, SearchHit>();
  const rows = new Map<SearchTable, Map<string, Row>>(SEARCH_TABLE_NAMES.map((t) => [t, new Map()]));
  const rowOf = (h: SearchHit) => rows.get(h.table)!.get(h.id);
  const refused = new Map<string, string | null>(); // chainId-subject -> why, or null: served
  const withheldWhy = (h: SearchHit) => {
    const r = rowOf(h);
    return h.table === "record_entries" && r && isKeyOrSet(r.subject) ? (refused.get(`${h.chainId}-${lower(r.subject)}`) ?? null) : null;
  };
  for (const [round, recordLimit] of SEARCH_SCAN_LIMITS.entries()) {
    const fullArms: SearchHit[] = [];
    for (const chainId of q.chains) {
      const text = searchSql(d.schema, chainId, d.asOf.get(chainId)!, q, { recordLimit });
      if (!text) continue;
      await bound();
      const byArm = new Map<string, SearchHit[]>();
      for (const r of await tx.query(text)) {
        const h = hitOf(r);
        hits.set(hitKey(h), h);
        byArm.set(String(r.arm), [...(byArm.get(String(r.arm)) ?? []), h]);
      }
      for (const [arm, hs] of byArm)
        if (hs.length >= (arm.startsWith("record_entries:") ? recordLimit : SEARCH_LIMIT + 1)) fullArms.push(hs.sort(compareHits)[hs.length - 1]!);
    }
    // The rows not yet read, by id.
    for (const t of SEARCH_TABLE_NAMES) {
      const ids = [...hits.values()].filter((h) => h.table === t && !rows.get(t)!.has(h.id)).map((h) => h.id);
      if (!ids.length) continue;
      await bound();
      for (const r of await tx.rowsById(t, ids)) rows.get(t)!.set(String(r.id), r);
    }
    // Key or set subjects not yet checked: one signer query per chain.
    for (const chainId of q.chains) {
      const ids = [
        ...new Set(
          [...hits.values()]
            .filter((h) => h.chainId === chainId && h.table === "record_entries")
            .map(rowOf)
            .filter((r): r is Row => !!r && isKeyOrSet(r.subject))
            .map((r) => lower(r.subject))
            .filter((x) => !refused.has(`${chainId}-${x}`)),
        ),
      ];
      if (!ids.length) continue;
      await bound();
      const signers = await tx.signerRows(chainId, ids);
      for (const id of ids) refused.set(`${chainId}-${id}`, signerRefusal(signers.filter((x) => lower(x.subject) === id)));
    }
    const sorted = [...hits.values()].sort(compareHits);
    for (const h of sorted) if (!rowOf(h)) throw new Error(`searched row not read back: ${h.table} ${h.id}`);
    const edge = fullArms.sort(compareHits)[0];
    const known = edge ? sorted.filter((h) => compareHits(h, edge) <= 0) : sorted;
    const eligible = known.filter((h) => withheldWhy(h) === null);
    const last = round === SEARCH_SCAN_LIMITS.length - 1;
    if (eligible.length > SEARCH_LIMIT || !edge || last) {
      const cut = eligible[SEARCH_LIMIT];
      return {
        served: eligible.slice(0, SEARCH_LIMIT).map((hit) => ({ hit, row: rowOf(hit)! })),
        withheld: known.filter((h) => withheldWhy(h) !== null && (!cut || compareHits(h, cut) < 0)).map((hit) => ({ hit, row: rowOf(hit)!, why: withheldWhy(hit)! })),
        more: eligible.length > SEARCH_LIMIT || !!edge,
        scanStopped: eligible.length <= SEARCH_LIMIT && !!edge,
      };
    }
  }
  throw new Error("unreachable: the last scan round always returns");
}

// ── Enrichment (S255: grouped, budgeted, every read under the deadline) ──

/**
 * What enrichment reads (src/api/search-route.ts; fakes in tests). Each database read is one query under a statement
 * limit no longer than the time left; each provider read stops waiting at `deadline`.
 */
export type EnrichPrims = {
  /** Chains whose NablaZ accounts carry a NablaZ label (hasNabla). */
  hasNabla: (chainId: number) => boolean;
  /** Which of `accounts` (lowercase) are indexed NablaZ accounts on the chain: one query. */
  nablaAccounts: (chainId: number, accounts: Hex[], deadline: number) => Promise<Set<string>>;
  /** These accounts' label histories from the index (src/api/label-history.ts accountHistory): two queries, no provider call. */
  histories: (chainId: number, accounts: Hex[], deadline: number) => Promise<Map<string, AccountHistory>>;
  /** The canonical mandates' code hashes at the read block: SEARCH_CANONICAL_CALLS provider calls. */
  canonical: (chainId: number, deadline: number) => Promise<Hex[]>;
  /** One account's code hash at one block: one provider call. */
  codeHash: (chainId: number, address: Address, block: bigint, deadline: number) => Promise<Hex | null>;
  /** R7 cite resolutions of these V3 rows on the chain: one query. */
  cites: (chainId: number, rows: Row[], deadline: number) => Promise<Map<string, CiteResolution>>;
  /** The external_permissions rows with these ids: one query. */
  permissions: (ids: string[], deadline: number) => Promise<Row[]>;
};

/**
 * Whether GET /read refuses a key or set subject (422): the same signersView check (src/api/read.ts, R5), refused only
 * when signer rows exist and are not displayable (no genesis is a 200 with a note there, so not withheld here).
 */
export function signerRefusal(signerRows: Row[]): string | null {
  if (signerRows.length === 0) return null;
  const v = signersView(signerRows, [], (member) => ({ member, form: "address" }));
  return v.displayable ? null : v.reason;
}

const isKeyOrSet = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const lower = (v: unknown) => String(v).toLowerCase() as Hex;

/**
 * A row that would carry its account's NablaZ label on GET /read: an account's own record entry (20-byte subject) that
 * is neither a NablaRecordV3 row nor an authority-ignored one (src/api/read.ts recordFacts gives those the
 * self-statement label with no lookup, so search does too, and never charges them to the budget), or a vault payment.
 */
export function labelAccountOf(table: SearchTable, row: Row): Hex | null {
  if (table === "vault_payments") return lower(row.account);
  if (table === "record_entries" && !isKeyOrSet(row.subject) && lower(row.writer) === lower(row.subject) && !isV3Row(row) && !row.authorityIgnored) return lower(row.subject);
  return null;
}

/**
 * The context of the served rows, read by group: per chain one NablaZ-account query and one history read (two
 * queries) for the accounts to label, one cite query; one permission query. Labels in answer order within `budget`
 * provider calls, each counted as made: a chain's canonical hashes (SEARCH_CANONICAL_CALLS) the first time a row of the
 * chain is labelled, then one call per (chain, mandate, block) not read yet, the mandate being the one in force at the
 * row (two rows of one block on either side of a DEPENDENCY_SET are two calls). A row whose calls would pass the
 * budget, or that the provider's own guard refuses (LabelBudgetError), is served without a label (`unlabelled`).
 */
export async function enrichSearch(served: { table: SearchTable; row: Row }[], p: EnrichPrims, deadline: number, budget = SEARCH_PROVIDER_CALLS): Promise<SearchContext> {
  const chains = [...new Set(served.map((o) => Number(o.row.chainId)))];
  const candidates = served.flatMap((o) => {
    const account = p.hasNabla(Number(o.row.chainId)) ? labelAccountOf(o.table, o.row) : null;
    return account ? [{ chainId: Number(o.row.chainId), account, row: o.row }] : [];
  });
  const histories = new Map<number, Map<string, AccountHistory>>();
  for (const c of chains) {
    const as = [...new Set(candidates.filter((n) => n.chainId === c).map((n) => n.account))];
    if (!as.length) continue;
    pastDeadline(deadline);
    const nabla = await p.nablaAccounts(c, as, deadline);
    const mine = as.filter((a) => nabla.has(a));
    if (!mine.length) continue;
    pastDeadline(deadline);
    histories.set(c, await p.histories(c, mine, deadline));
  }
  const labels = new Map<Row, NablaLabel | null>();
  const unlabelled = new Set<Row>();
  const canonical = new Map<number, Hex[]>();
  const hashes = new Map<number, Map<string, Hex | null>>();
  let spent = 0;
  for (const n of candidates) {
    const h = histories.get(n.chainId)?.get(n.account);
    if (!h) continue; // not an indexed NablaZ account: no label, as on GET /read
    const need = codeHashNeed(h, n.row);
    const read = hashes.get(n.chainId) ?? new Map<string, Hex | null>();
    hashes.set(n.chainId, read);
    const cost = (canonical.has(n.chainId) ? 0 : SEARCH_CANONICAL_CALLS) + (read.has(need.key) ? 0 : 1);
    if (spent + cost > budget) {
      unlabelled.add(n.row);
      continue;
    }
    spent += cost;
    try {
      if (!canonical.has(n.chainId)) {
        pastDeadline(deadline);
        canonical.set(n.chainId, await p.canonical(n.chainId, deadline));
      }
      if (!read.has(need.key)) {
        pastDeadline(deadline);
        read.set(need.key, await p.codeHash(n.chainId, need.mandate, need.block, deadline));
      }
    } catch (e) {
      if (!(e instanceof LabelBudgetError)) throw e;
      unlabelled.add(n.row);
      continue;
    }
    labels.set(n.row, labelsFrom(h, read, canonical.get(n.chainId)!)(n.row));
  }
  // Cites of V3 rows.
  const cites = new Map<string, CiteResolution>();
  for (const c of chains) {
    const citing = served.filter((o) => o.table === "record_entries" && Number(o.row.chainId) === c && o.row.citesRecord).map((o) => o.row);
    if (citing.length && p.hasNabla(c)) {
      pastDeadline(deadline);
      for (const [k, v] of await p.cites(c, citing, deadline)) cites.set(k, v);
    }
  }
  // Payments' permissions.
  const permIds = [...new Set(served.filter((o) => o.table === "external_payments").map((o) => permissionIdOfRow(o.row)).filter((x): x is string => !!x))];
  let perms: Row[] = [];
  if (permIds.length) {
    pastDeadline(deadline);
    perms = await p.permissions(permIds, deadline);
  }
  return { labels, unlabelled, cites, paymentPermissions: new Map(perms.map((x) => [String(x.id), x])) };
}

/** At most `max` at once: tryEnter gives a leave function, or null when full (the caller refuses, never queues). */
export function searchGate(max = SEARCH_MAX_CONCURRENT) {
  let running = 0;
  return {
    get running() {
      return running;
    },
    tryEnter(): (() => void) | null {
      if (running >= max) return null;
      running++;
      let left = false;
      return () => {
        if (!left) (left = true), running--;
      };
    },
  };
}

/** `work` raced against the deadline: past it, SearchDeadlineError (the work's own limits stop it by then). */
export function withDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SearchDeadlineError()), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
