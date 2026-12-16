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

import type { Hex } from "viem";
import { STANDARD_TOKENS } from "../standard-tokens";
import type { NablaLabel } from "./nabla-label";
import { notDeterminableNotes, paymentFacts, railFacts, recordFacts, redemptionFacts, vaultPaymentFacts, type CiteResolution, type Fact } from "./read";
import { subjectOf, type TxSubject } from "./tx";
import { withUtc } from "./utc";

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
 * The verified-standard stablecoins amounts in dollars are read against: src/standard-tokens.ts STANDARD_TOKENS, every
 * entry of which is Circle's native USDC (6 decimals; test/unit/search.test.ts fails if an entry is anything else).
 */
export const USD_SYMBOL = "USDC";
export const USD_DECIMALS = 6;
export const usdTokensOn = (chainId: number): Hex[] => STANDARD_TOKENS.filter((e) => e.chainId === chainId).map((e) => e.token.toLowerCase() as Hex);
const USD_CHAINS = [...new Set(STANDARD_TOKENS.map((e) => e.chainId))];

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
        return err(`token ${p.token} is not on the verified-standard list (${USD_SYMBOL} on chains ${USD_CHAINS.join(", ")}); give the token's address instead`);
      chains = usdOn(chains, `${USD_SYMBOL} is not on the verified-standard list on this chain`);
      if (!chains.length) return err(`${USD_SYMBOL} is on the verified-standard list only on chains ${USD_CHAINS.join(", ")}`);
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
      chains = usdOn(chains, "no verified-standard stablecoin on this chain, so no dollar amount is matched here; give token as an address and amounts in its smallest unit");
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
export function searchSql(schema: string, chainId: number, asOf: bigint, q: SearchQuery): string {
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
        `(select '${table}' as t, ${HIT_COLUMNS} from "${schema}".${table} where ${w.join(" and ")} order by block_timestamp desc, block_number desc, log_index desc limit ${SEARCH_LIMIT + 1})`,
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
};

export type SearchFact = Fact & TxSubject;

/** The one fact GET /read builds for `row` of `table`, with its subject. */
export function factOf(table: SearchTable, row: Row, x: SearchContext): SearchFact {
  const label = x.labels.get(row) ?? null;
  const fs =
    table === "record_entries"
      ? recordFacts([row], label, x.cites)
      : table === "vault_payments"
        ? vaultPaymentFacts([row], label)
        : table === "external_payments"
          ? paymentFacts([row], x.paymentPermissions)
          : table === "rail_settlements"
            ? railFacts([row])
            : redemptionFacts([row]);
  if (fs.length !== 1) throw new Error(`a fact builder made ${fs.length} facts from one row`);
  return { ...fs[0]!, ...subjectOf(row, SEARCH_SUBJECT_FIELD[table]) };
}

/** The answer body: the facts of `hits` in order (each row fetched by id: `rows` by table, then id). */
export function searchBody(
  q: SearchQuery,
  asOf: Map<number, bigint>,
  merged: { hits: SearchHit[]; more: boolean },
  rows: Map<SearchTable, Map<string, Row>>,
  x: SearchContext,
) {
  const facts = merged.hits.map((h) => {
    const row = rows.get(h.table)?.get(h.id);
    if (!row) throw new Error(`searched row not read back: ${h.table} ${h.id}`);
    return factOf(h.table, row, x);
  });
  const notes = [SEARCH_SCOPE_NOTE];
  if (q.unit === "usd") notes.push(usdNote(q.chains));
  if (q.unit === "token-units") notes.push(UNITS_NOTE);
  if (q.amount || q.tokens) notes.push(REDEMPTIONS_NOT_BY_AMOUNT);
  for (const s of q.skipped) notes.push(`chain ${s.chainId} not searched: ${s.reason}`);
  if (!facts.length) notes.push(NOTHING_FOUND);
  notes.push(...notDeterminableNotes(facts));
  return {
    query: q.echo,
    chains: q.chains,
    asOfBlock: Object.fromEntries(q.chains.map((c) => [String(c), asOf.get(c)!.toString()])),
    facts: withUtc(facts),
    more: merged.more,
    notes,
  };
}

/** What a search needs from the database: index.ts gives the served schema through Ponder; the tests give PGlite. */
export type SearchDeps = {
  schema: string;
  /** Each searched chain's indexed block: nothing above it is matched, and the answer names it. */
  asOf: Map<number, bigint>;
  /** Runs one searchSql statement. */
  query: (sql: string) => Promise<Record<string, unknown>[]>;
  /** The rows of `table` with these ids, read as GET /read reads that table. */
  rowsById: (table: SearchTable, ids: string[]) => Promise<Row[]>;
  /** The labels, cite resolutions and payment permissions of the rows, as GET /read builds them. */
  context: (rows: Map<SearchTable, Map<string, Row>>) => Promise<SearchContext>;
};

/** One search: one statement per chain, the hits merged and cut, the rows read by id, the facts built as on GET /read. */
export async function runSearch(q: SearchQuery, d: SearchDeps) {
  const hits: SearchHit[] = [];
  for (const chainId of q.chains) {
    const text = searchSql(d.schema, chainId, d.asOf.get(chainId)!, q);
    if (text) hits.push(...(await d.query(text)).map(hitOf));
  }
  const merged = mergeHits(hits);
  const rows = new Map<SearchTable, Map<string, Row>>();
  for (const t of SEARCH_TABLE_NAMES) {
    const ids = merged.hits.filter((h) => h.table === t).map((h) => h.id);
    rows.set(t, new Map((ids.length ? await d.rowsById(t, ids) : []).map((r) => [String(r.id), r])));
  }
  return searchBody(q, d.asOf, merged, rows, await d.context(rows));
}

