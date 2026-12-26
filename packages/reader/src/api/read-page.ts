// GET /read/:chainId/:address and GET /read/:chainId/tx/:txHash at any size (S256): `totals` on every answer, computed
// in SQL, and opt-in paging. src/api/index.ts runs the statements; this file holds the parameters, the cursor, the SQL
// text and the shaping of the answer. Here, beside src/api/read.ts: src/api/** is outside Ponder's build id
// (scripts/bid.mjs), so nothing here moves an index.
//
// One row per fact. Every fact a read serves comes from exactly one indexed row (src/api/read.ts: each builder maps one
// row to one fact; a permission approval or revocation that is the log its permission row cites is no fact of its own,
// and is left out here the same way). FACT_ARMS selects those rows, with the same conditions GET /read selects them
// on, and gives each the columns totals and paging need: its kind and source (the fact's own `source`), the permission
// it is under, its token and amount (payments only), the other party, its block, log and block time. So:
//
// - totals: one statement, GROUPING SETS over those rows. No fact is built for it and no row comes back to JS but the
//   groups. It stands on its own for a subject with no token and no amount (an off-chain writer's V3 statements):
//   counts by kind, source, permission and counterparty; token sums are one block among them, empty when there is none.
// - paging (?limit=1..READ_MAX_LIMIT, ?cursor=): one statement finds the page's rows in the read's own order
//   ((block, logIndex), then the table order the full list keeps for a tie, READ_RANK), keyset after the cursor; only
//   those rows are then read and built into facts, by the same builders as the full list. `next` is the cursor of the
//   page's last fact when there are more, else null.
// - ?group=permission walks permission by permission (each in (block, logIndex) order; facts under no permission
//   last); ?group=date walks in the read's own order (block order is time order on one chain) and names each UTC day.
//   Either way the page carries `groups`: each group on the page with its whole size (count, and token sums).
// - ?permission=<id> walks only the facts under that permission (a permission row, its approvals and revocations, its
//   payments and its redemptions; a vault payment's grant id; a record entry's policy hash).
//
// No limit: the answer is today's, unchanged, plus `totals` (last key) and each fact's `timestampUtc`
// (test/unit/read-page.test.ts holds it byte for byte).
//
// Time limits (as GET /search's, S255): every statement here runs in one transaction under SET LOCAL statement_timeout
// = READ_STATEMENT_TIMEOUT_MS. A page whose statement is stopped is a marked 503 (READ_TIMEOUT_HEADER), never a partial
// page. Totals stopped on a no-limit read leave the facts served as before, with `totals` null and READ_TOTALS_STOPPED in
// the notes: the facts themselves were never bounded and are not now.

//
// ?order=oldest|newest: oldest first when it is not given, as before it could be. Both are keyset walks, so a fact that
// arrives between two pages is neither repeated nor pushes another out: it is past the end of an oldest-first walk, and
// newer than page one of a newest-first one.
//
// A very large record (READ_FIRST_PAGE_ENV, off unless exactly "on"). A read asked for without `limit` whose record holds
// more than READ_WHOLE_MAX_FACTS facts, or can't be counted in time, is answered with its newest facts as page one. That answer, and
// every page while the switch is on, starts with partFields: whether it is a part, the total or that it was not
// computed (page one counts the record, a later page does not), and the address of the next page. A record of READ_WHOLE_MAX_FACTS or fewer is served whole, unchanged. A
// page of a large record reads its own rows only, and is served also when the totals were stopped.

import { getAddress, type Hex } from "viem";
import { STANDARD_TOKENS } from "../standard-tokens";
import { utcOf } from "./utc";

/** The most facts one page carries. */
export const READ_MAX_LIMIT = 200;
/** The parameters paging reads; any other query parameter is ignored, as /read always has. */
export const READ_PAGE_PARAMS = ["limit", "cursor", "group", "permission", "order"] as const;
/** By (block, log): oldest first unless asked, as paging always has; the first page a very large record is answered with is newest first. */
export const READ_ORDERS = ["oldest", "newest"] as const;
export type ReadOrder = (typeof READ_ORDERS)[number];
export const READ_GROUPS = ["permission", "date"] as const;
export type ReadGroup = (typeof READ_GROUPS)[number];

/** Each statement's limit, ms: GET /search's SEARCH_TIMEOUT_MS (S255). */
export const READ_STATEMENT_TIMEOUT_MS = 3_000;
/** Set on a page refused for time (503), so the front can say so in its own words. */
export const READ_TIMEOUT_HEADER = "x-nablaz-read";
export const READ_TIMEOUT_MARK = "timeout";
export const READ_TIMEOUT_ERROR = `this read took too long (more than ${READ_STATEMENT_TIMEOUT_MS / 1000} s) and was stopped before it finished, so no page is served: ask again, or a smaller limit`;
/** On a no-limit read whose totals statement was stopped: the facts are served, the totals are not. */
export const READ_TOTALS_STOPPED = `totals: not computed (the statement took more than ${READ_STATEMENT_TIMEOUT_MS / 1000} s and was stopped); the facts below are complete`;
export const READ_FIRST_PAGE_ENV = "NABLAZ_READ_FIRST_PAGE";
export const readFirstPageEnabled = (env: Record<string, string | undefined> = process.env) => env[READ_FIRST_PAGE_ENV] === "on";
/** The most facts a read without `limit` serves whole, with the switch on. */
export const READ_WHOLE_MAX_FACTS = 10_000;
const READ_TOTAL_NOT_COMPUTED = `not computed: counting took more than ${READ_STATEMENT_TIMEOUT_MS / 1000} s and was stopped`;
/** READ_TOTALS_STOPPED's words on a page: its facts are never said to be complete. */
export const READ_TOTALS_STOPPED_PAGE = `totals: ${READ_TOTAL_NOT_COMPUTED}`;
/** A later page, with the switch on: the record is counted for page one alone. */
export const READ_TOTAL_ON_PAGE_ONE = "given on page one (or said there not to be computed): this page does not count the record again";
export const READ_TOTALS_ON_PAGE_ONE = `totals: ${READ_TOTAL_ON_PAGE_ONE}`;
export const READ_C_SHARE_NOT_COMPUTED = "cShare: not computed on a page of a very large record";
export const READ_SOURCES_NOT_CHECKED = "which sources hold nothing about this address was not checked, since the totals were not computed";
/** totals.byPermission and totals.byToken list at most this many, largest first; the full number is beside them. */
export const TOTALS_MAX_LISTED = 50;

/** The tables a fact comes from, in the order the full list concatenates them (src/api/index.ts), which breaks a (block, logIndex) tie. */
export const READ_RANK = {
  record_entries: 0,
  vault_payments: 1,
  external_permissions: 2,
  external_permission_events: 3,
  external_payments: 4,
  external_redemptions: 5,
  credit_line_events: 6,
  rail_settlements: 7,
  feedbacks: 8,
} as const;
export type ReadTable = keyof typeof READ_RANK;
export const READ_TABLES = Object.keys(READ_RANK) as ReadTable[];

/** The fact kinds totals count by: what a fact is, whatever its source. */
export type ReadKind = "entry" | "payment" | "permission" | "permission_event" | "redemption" | "credit" | "feedback";

/**
 * What one read covers, as GET /read selects it:
 * - address: an address subject; `feedbackAgentIds` the agentIds whose feedback is grounded on the page (null: no
 *   grounding facts on this read, as when the chain has no registry);
 * - key: a 32-byte V3 key or set id (record entries only);
 * - tx: every fact a transaction anchors (the tables TX_SEARCHED, src/api/tx.ts).
 */
export type ReadScope =
  | { door: "address"; chainId: number; subject: string; feedbackAgentIds: readonly bigint[] | null }
  | { door: "key"; chainId: number; subject: string }
  | { door: "tx"; chainId: number; txHash: string };

export type ReadPaging = { limit: number; cursor: ReadCursor | null; group: ReadGroup | null; permission: string | null; order: ReadOrder };
/** mode: the walk the cursor is in. c: oldest first; p: permission by permission, oldest first in each; n and m: the same two, newest first. */
type ReadMode = "c" | "p" | "n" | "m";
export type ReadCursor = { mode: ReadMode; noPermission: 0 | 1; permission: string; block: bigint; logIndex: number; rank: number };

const HEX = /^0x[0-9a-f]*$/;
const lit = (s: string) => {
  // Every value written into the SQL is a lowercase hex string, a chain id or a decimal: checked, never escaped.
  if (!HEX.test(s)) throw new Error(`not a hex literal: ${s}`);
  return `'${s}'`;
};

/**
 * ?limit, ?cursor, ?group, ?permission, ?order. null: no `limit` (the full list, today's answer; the others are then
 * refused, so a request never silently gets the full list it did not ask for). A cursor keeps its own order: `order` may
 * be left out beside one, and another order is refused.
 */
export function parseReadPaging(q: Record<string, string[] | undefined>): ReadPaging | null | { error: string } {
  const one = (k: string) => {
    const v = q[k];
    if (v === undefined) return undefined;
    return v.length === 1 ? v[0]! : null;
  };
  for (const k of READ_PAGE_PARAMS) if (one(k) === null) return { error: `${k} given more than once` };
  const limit = one("limit");
  const cursor = one("cursor");
  const group = one("group");
  const permission = one("permission");
  const order = one("order");
  if (limit === undefined) {
    if (cursor !== undefined || group !== undefined || permission !== undefined || order !== undefined) return { error: "cursor, group, permission and order page the read: give limit (1..200) with them" };
    return null;
  }
  if (!/^\d{1,3}$/.test(limit!) || Number(limit) < 1 || Number(limit) > READ_MAX_LIMIT) return { error: `limit must be an integer from 1 to ${READ_MAX_LIMIT}` };
  if (group !== undefined && !(READ_GROUPS as readonly string[]).includes(group!)) return { error: `group must be one of: ${READ_GROUPS.join(", ")}` };
  if (order !== undefined && !(READ_ORDERS as readonly string[]).includes(order!)) return { error: `order must be one of: ${READ_ORDERS.join(", ")}` };
  let perm: string | null = null;
  if (permission !== undefined) {
    if (!/^0x[0-9a-fA-F]{1,64}$/.test(permission!)) return { error: "permission must be a permission id, 0x and hex (as a fact's permissionId, grant id or policy hash)" };
    perm = permission!.toLowerCase();
  }
  const g = (group ?? null) as ReadGroup | null;
  let c: ReadCursor | null = null;
  if (cursor !== undefined) {
    c = decodeReadCursor(cursor!);
    if (!c) return { error: "cursor is not a cursor this read issued" };
    if (c.mode !== modeOf(g, orderOf(c.mode))) return { error: "cursor was issued for another group: ask again from the first page" };
    if (order !== undefined && order !== orderOf(c.mode)) return { error: "cursor was issued for another order: ask again from the first page" };
  }
  return { limit: Number(limit), cursor: c, group: g, permission: perm, order: c ? orderOf(c.mode) : ((order ?? "oldest") as ReadOrder) };
}

const modeOf = (g: ReadGroup | null, o: ReadOrder): ReadMode => (g === "permission" ? (o === "newest" ? "m" : "p") : o === "newest" ? "n" : "c");
const orderOf = (m: ReadMode): ReadOrder => (m === "n" || m === "m" ? "newest" : "oldest");

/** Opaque, as /feed's: base64url of the page's last fact's position. */
export function encodeReadCursor(c: ReadCursor): string {
  return Buffer.from(["r1", c.mode, c.noPermission, c.permission, c.block, c.logIndex, c.rank].map(String).join("."), "utf8").toString("base64url");
}

export function decodeReadCursor(s: string): ReadCursor | null {
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(s)) return null;
  const p = Buffer.from(s, "base64url").toString("utf8").split(".");
  if (p.length !== 7 || p[0] !== "r1") return null;
  const [, mode, np, perm, block, log, rank] = p as [string, string, string, string, string, string, string];
  if ((mode !== "c" && mode !== "p" && mode !== "n" && mode !== "m") || (np !== "0" && np !== "1") || !/^(0x[0-9a-f]{1,64})?$/.test(perm)) return null;
  if (!/^\d{1,78}$/.test(block) || !/^\d{1,9}$/.test(log) || !/^\d$/.test(rank) || Number(rank) > 8) return null;
  if ((mode === "c" || mode === "n") && (np !== "0" || perm !== "")) return null;
  return { mode, noPermission: Number(np) as 0 | 1, permission: perm, block: BigInt(block), logIndex: Number(log), rank: Number(rank) };
}

// ── The rows: one per fact ──────────────────────────────────────────

/** A party column's value, null for none (zero, as an entry with no counterparty carries). */
const party = (col: string) => `(case when ${col} is null or ${col} ~ '^0x0*$' then null else lower(${col}) end)`;
/** The other party of a fact: the first of `cols` that is not `me` (a literal or a column), null when there is none. */
const other = (me: string, cols: string[]) => `(case ${cols.map((c) => `when ${party(c)} is not null and lower(${c}) <> ${me} then lower(${c})`).join(" ")} end)`;
const zeroToNull = (col: string) => `(case when ${col} is null or ${col} ~ '^0x0*$' then null else lower(${col}) end)`;

type Arm = { table: ReadTable; kind: ReadKind; source: string; permission: string; token: string; amount: string; counterparty: (me: string | null) => string; subjectCol: string; where: (s: ReadScope) => string | null };

const sourceOf = (spm: string, other_: string) => `(case when source = 'spm' then '${spm}' else '${other_}' end)`;

/**
 * Each table's facts. `where` is the condition GET /read (address, key) or the tx door (tx) selects the rows on, null
 * when the door never reads the table. `subjectCol`: on the tx door, a fact's other party is counted against its own
 * subject column (src/api/tx.ts TX_SUBJECT_FIELD), there being no read subject.
 */
const ARMS: Arm[] = [
  {
    table: "record_entries", kind: "entry", source: "'nablaz:record'", permission: zeroToNull("policy_hash"), token: "null", amount: "null",
    counterparty: (me) => (me === null ? other("lower(subject)", ["counterparty", "writer"]) : other(me, ["counterparty", "writer"])), subjectCol: "subject",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : `subject = ${lit(s.subject)}`),
  },
  {
    table: "vault_payments", kind: "payment", source: "'nablaz:vault_payment'", permission: zeroToNull("grant_id_from_logs"), token: "lower(token)", amount: "value",
    counterparty: () => party("payee"), subjectCol: "account",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `account = ${lit(s.subject)}` : null),
  },
  {
    table: "external_permissions", kind: "permission", source: sourceOf("coinbase:spend_permission", "metamask:delegation"), permission: "lower(permission_id)", token: "null", amount: "null",
    counterparty: (me) => other(me ?? "lower(subject)", ["subject", "grantee"]), subjectCol: "subject",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `(subject = ${lit(s.subject)} or grantee = ${lit(s.subject)})` : null),
  },
  {
    table: "external_permission_events", kind: "permission_event",
    source: "(case when event = 'revoked' then 'coinbase:spend_permission_revocation' else 'coinbase:spend_permission_approval' end)", permission: "lower(permission_id)", token: "null", amount: "null",
    counterparty: (me) => other(me ?? "lower(subject)", ["subject", "grantee"]), subjectCol: "subject",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `(subject = ${lit(s.subject)} or grantee = ${lit(s.subject)})` : null),
  },
  {
    table: "external_payments", kind: "payment", source: sourceOf("coinbase:spend_permission_payment", "metamask:delegation_payment"), permission: zeroToNull("permission_id"), token: "lower(token)", amount: "amount",
    counterparty: (me) => other(me ?? "lower(payer)", ["payer", "payee"]), subjectCol: "payer",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `(payer = ${lit(s.subject)} or payee = ${lit(s.subject)})` : null),
  },
  {
    table: "external_redemptions", kind: "redemption", source: "'metamask:redemption'", permission: "lower(delegation_hash)", token: "null", amount: "null",
    counterparty: (me) => other(me ?? "lower(delegator)", ["delegator", "delegate"]), subjectCol: "delegator",
    where: (s) =>
      s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `(root_delegator = ${lit(s.subject)} or delegator = ${lit(s.subject)} or delegate = ${lit(s.subject)})` : null,
  },
  {
    table: "credit_line_events", kind: "credit", source: "'agent_credit_lines'", permission: "null", token: "null", amount: "null",
    counterparty: () => party("lender"), subjectCol: "party",
    where: (s) => (s.door === "tx" ? `tx_hash = ${lit(s.txHash)}` : s.door === "address" ? `party = ${lit(s.subject)}` : null),
  },
  {
    // The tx door does not read the rail (src/api/tx.ts TX_SEARCHED).
    table: "rail_settlements", kind: "payment", source: "'eip3009:authorized_transfer'", permission: "null", token: "lower(token)", amount: "amount",
    counterparty: () => `coalesce(${party("final_receiver")}, ${party("intake")})`, subjectCol: "authorizer",
    where: (s) => (s.door === "address" ? `authorizer = ${lit(s.subject)}` : null),
  },
  {
    // Grounding facts: one per feedback about an agentId the subject has been the agentWallet or owner of, on the subject's own page.
    table: "feedbacks", kind: "feedback", source: "'erc8004:feedback_grounding'", permission: "null", token: "null", amount: "null",
    counterparty: (me) => (me === null ? party("client") : other(me, ["client"])), subjectCol: "client",
    where: (s) => (s.door === "address" && s.feedbackAgentIds && s.feedbackAgentIds.length ? `agent_id in (${s.feedbackAgentIds.map((x) => BigInt(x).toString()).join(", ")})` : null),
  },
];

/** The kind of every fact from a table, by its rank. */
export const KIND_OF_TABLE: Record<ReadTable, ReadKind> = Object.fromEntries(ARMS.map((a) => [a.table, a.kind])) as Record<ReadTable, ReadKind>;

/** The rows of every fact the read covers, one per fact, with the columns totals and paging use. */
export function factRowsSql(schema: string, s: ReadScope, wrap: (arm: string, rank: number) => string = (arm) => arm): string {
  if (!/^[A-Za-z0-9_-]+$/.test(schema)) throw new Error(`not a schema name: ${schema}`);
  if (!Number.isSafeInteger(s.chainId)) throw new Error("not a chain id");
  const me = s.door === "tx" ? null : lit(s.subject);
  const arms = ARMS.flatMap((a) => {
    const w = a.where(s);
    if (w === null) return [];
    // S251: an approval or revocation that is the log its permission row cites is that permission's fact, not its own.
    const own =
      a.table === "external_permission_events"
        ? ` and not exists (select 1 from "${schema}".external_permissions p where p.id = e.permission_row_id and lower(p.tx_hash) = lower(e.tx_hash) and p.log_index = e.log_index)`
        : "";
    return [
      wrap(`select '${a.table}'::text as t, ${READ_RANK[a.table]} as rank, e.id, e.block_number, e.log_index, e.block_timestamp, '${a.kind}'::text as kind, ${a.source}::text as source, ${a.permission}::text as permission, ${a.token}::text as token, ${a.amount}::numeric as amount, ${a.counterparty(me)}::text as counterparty from "${schema}".${a.table} e where e.chain_id = ${s.chainId} and ${w}${own}`, READ_RANK[a.table]),
    ];
  });
  // Column names in the arms are unqualified; inside each arm they resolve to the arm's own table (alias e).
  return arms.join("\nunion all\n");
}

/** How many facts the read holds, counted no further than one over `max`. */
export const countUpToSql = (schema: string, s: ReadScope, max: number) => `select count(*)::int as n from (select 1 from (${factRowsSql(schema, s)}) f limit ${max + 1}) g`;

/** totals: one statement, every group at once. */
export function totalsSql(schema: string, s: ReadScope): string {
  return `with f as (${factRowsSql(schema, s)})
select grouping(kind) as gk, grouping(source) as gs, grouping(permission) as gp, grouping(token) as gt,
  kind, source, permission, token, count(*)::text as n, sum(amount)::text as total, count(distinct counterparty)::text as parties,
  min(block_number)::text as first_block, max(block_number)::text as last_block, min(block_timestamp)::text as first_ts, max(block_timestamp)::text as last_ts
from f
group by grouping sets ((), (kind), (source), (permission), (permission, token), (token))`;
}

export type TokenSum = { token: Hex; decimals: number | null; symbol: string | null; count: number; sum: string; amount: string | null };
export type Totals = {
  facts: number;
  byKind: Record<string, number>;
  bySource: Record<string, number>;
  /** Facts under a permission: a permission and its approvals, revocations, payments and redemptions; a grant; a policy. */
  permissions: number;
  byPermission: { permissionId: string; count: number; byToken: TokenSum[] }[];
  /** Payments only (vault, spend-permission, delegation and EIP-3009 transfers), never summed across tokens. */
  tokens: number;
  byToken: TokenSum[];
  /** Distinct addresses on the other side of the facts. */
  counterparties: number;
  first: { block: string; timestamp: string; timestampUtc: string | null } | null;
  last: { block: string; timestamp: string; timestampUtc: string | null } | null;
};

/** Decimals of a token: only the verified-standard list's (src/standard-tokens.ts); any other token's are not indexed. */
export function tokenMeta(chainId: number, token: string): { decimals: number | null; symbol: string | null } {
  const e = STANDARD_TOKENS.find((x) => x.chainId === chainId && x.token.toLowerCase() === token.toLowerCase());
  return e ? { decimals: 6, symbol: "USDC" } : { decimals: null, symbol: null };
}

/** An integer amount in the token's smallest unit, as a decimal string with `decimals` places (trailing zeros kept to two). */
export function decimalOf(units: string, decimals: number): string {
  const neg = units.startsWith("-");
  const u = (neg ? units.slice(1) : units).padStart(decimals + 1, "0");
  const whole = u.slice(0, u.length - decimals);
  let frac = u.slice(u.length - decimals).replace(/0+$/, "");
  if (frac.length < 2 && decimals >= 2) frac = frac.padEnd(2, "0");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

const tokenSum = (chainId: number, r: Record<string, unknown>): TokenSum => {
  const meta = tokenMeta(chainId, String(r.token));
  const sum = r.total === null || r.total === undefined ? "0" : String(r.total);
  return { token: getAddress(String(r.token)), ...meta, count: Number(r.n), sum, amount: meta.decimals === null ? null : decimalOf(sum, meta.decimals) };
};
const byCountThenKey = <T extends { count: number }>(key: (x: T) => string) => (a: T, b: T) => b.count - a.count || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
const edge = (block: unknown, ts: unknown) => (block === null || block === undefined ? null : { block: String(block), timestamp: String(ts), timestampUtc: utcOf(String(ts)) });

/** The totals answer from totalsSql's rows. */
export function totalsOf(chainId: number, rows: Record<string, unknown>[]): Totals {
  const g = (r: Record<string, unknown>) => `${Number(r.gk)}${Number(r.gs)}${Number(r.gp)}${Number(r.gt)}`;
  const all = rows.find((r) => g(r) === "1111");
  const byKind: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  const perms = new Map<string, { permissionId: string; count: number; byToken: TokenSum[] }>();
  const tokens: TokenSum[] = [];
  for (const r of rows) {
    const k = g(r);
    if (k === "0111") byKind[String(r.kind)] = Number(r.n);
    else if (k === "1011") bySource[String(r.source)] = Number(r.n);
    else if (k === "1101" && r.permission !== null) perms.set(String(r.permission), { permissionId: String(r.permission), count: Number(r.n), byToken: [] });
    else if (k === "1110" && r.token !== null) tokens.push(tokenSum(chainId, r));
  }
  for (const r of rows) if (g(r) === "1100" && r.permission !== null && r.token !== null) perms.get(String(r.permission))?.byToken.push(tokenSum(chainId, r));
  const sortedPerms = [...perms.values()].sort(byCountThenKey((x) => x.permissionId));
  for (const p of sortedPerms) p.byToken.sort(byCountThenKey((x) => x.token));
  tokens.sort(byCountThenKey((x) => x.token));
  const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    facts: all ? Number(all.n) : 0,
    byKind: sortKeys(byKind),
    bySource: sortKeys(bySource),
    permissions: sortedPerms.length,
    byPermission: sortedPerms.slice(0, TOTALS_MAX_LISTED),
    tokens: tokens.length,
    byToken: tokens.slice(0, TOTALS_MAX_LISTED),
    counterparties: all ? Number(all.parties) : 0,
    first: all ? edge(all.first_block, all.first_ts) : null,
    last: all ? edge(all.last_block, all.last_ts) : null,
  };
}

// ── Pages ───────────────────────────────────────────────────────────

/** The UTC day of a block time, in SQL. */
const DAY = `to_char(to_timestamp(block_timestamp::double precision) at time zone 'UTC', 'YYYY-MM-DD')`;

/** The page: at most limit + 1 rows (the extra one only says there is more), in the walk's order, after the cursor. */
export function pageSql(schema: string, s: ReadScope, p: ReadPaging, large = false): string {
  const byPermission = p.group === "permission";
  const newest = p.order === "newest";
  const at = newest ? "block_number desc, log_index desc, rank desc" : "block_number, log_index, rank";
  const past = newest ? "<" : ">";
  const order = byPermission ? `(permission is null)::int, coalesce(permission, ''), ${at}` : at;
  const where: string[] = [];
  if (p.permission !== null) where.push(`permission = ${lit(p.permission)}`);
  if (p.cursor) {
    const c = p.cursor;
    where.push(
      byPermission && newest
        ? `(((permission is null)::int, coalesce(permission, '')) > (${c.noPermission}, '${c.permission}') or ((permission is null)::int, coalesce(permission, '')) = (${c.noPermission}, '${c.permission}') and (block_number, log_index, rank) < (${c.block}, ${c.logIndex}, ${c.rank}))`
        : byPermission
        ? `((permission is null)::int, coalesce(permission, ''), block_number, log_index, rank) > (${c.noPermission}, '${c.permission}', ${c.block}, ${c.logIndex}, ${c.rank})`
        : `(block_number, log_index, rank) ${past} (${c.block}, ${c.logIndex}, ${c.rank})`,
    );
  }
  // A large record: each table gives its own first rows, so no more than a page of each is sorted together.
  const first = (arm: string, rank: number) =>
    `(select * from (${arm}) a${p.cursor ? ` where (block_number, log_index, ${rank}) ${past} (${p.cursor.block}, ${p.cursor.logIndex}, ${p.cursor.rank})` : ""} order by ${newest ? "block_number desc, log_index desc" : "block_number, log_index"} limit ${p.limit + 1})`;
  return `with f as (${factRowsSql(schema, s, large && !byPermission && p.permission === null ? first : undefined)})
select t, id, rank, block_number::text as block, log_index, permission, ${DAY} as day from f${where.length ? ` where ${where.join(" and ")}` : ""}
order by ${order}
limit ${p.limit + 1}`;
}

export type PageRow = { t: ReadTable; id: string; rank: number; block: string; logIndex: number; permission: string | null; day: string };

export function pageRowsOf(rows: Record<string, unknown>[]): PageRow[] {
  return rows.map((r) => ({ t: String(r.t) as ReadTable, id: String(r.id), rank: Number(r.rank), block: String(r.block), logIndex: Number(r.log_index), permission: r.permission === null || r.permission === undefined ? null : String(r.permission), day: String(r.day) }));
}

/** The page's rows (at most limit) and the cursor after them; null when the page reaches the end. */
export function cut(rows: PageRow[], p: ReadPaging): { rows: PageRow[]; next: string | null } {
  const out = rows.slice(0, p.limit);
  if (rows.length <= p.limit) return { rows: out, next: null };
  const last = out.at(-1)!;
  const mode = modeOf(p.group, p.order);
  const byPermission = p.group === "permission";
  return {
    rows: out,
    next: encodeReadCursor({ mode, noPermission: byPermission && last.permission === null ? 1 : 0, permission: byPermission ? (last.permission ?? "") : "", block: BigInt(last.block), logIndex: last.logIndex, rank: last.rank }),
  };
}

/** The page a very large record is answered with when no `limit` was given: its newest facts. */
export const READ_FIRST_PAGE: ReadPaging = { limit: READ_MAX_LIMIT, cursor: null, group: null, permission: null, order: "newest" };

export type PartFields = { partial: boolean; partialNote: string; total: number | null; totalNote?: string; shown: number; order: ReadOrder; nextPage: string | null };

/**
 * What a page says before anything else: whether it is only a part of the record (every page is, the last one too, but a
 * first page that holds everything), how many facts there are in all (page one only: a later page does not count them),
 * which come first, and where the next page is: a path on the host that answered, with the limit, order, group and
 * permission of this one.
 */
export function partFields(x: { path: string; paging: ReadPaging; shown: number; total: number | null; next: string | null }): PartFields {
  const { limit, cursor, group, permission, order } = x.paging;
  const { shown, next } = x;
  if (cursor === null && permission === null && next === null) return { partial: false, partialNote: "This is the whole record.", total: shown, shown, order, nextPage: null };
  const nextPage = next === null ? null : `${x.path}?limit=${limit}${order === "newest" ? "&order=newest" : ""}${group ? `&group=${group}` : ""}${permission ? `&permission=${permission}` : ""}&cursor=${next}`;
  const note = [
    `This is not the whole record: it holds ${shown} ${cursor !== null ? "facts" : x.total === null ? "facts, and how many there are in all was not computed" : `of ${x.total} facts`}${group === "permission" ? `, permission by permission, ${order} first in each` : `, ${order} first`}${permission ? `, only facts under permission ${permission}` : ""}.`,
    ...(cursor !== null ? ["Page one says how many facts there are in all."] : []),
    nextPage === null ? "There is no next page." : `Read on at nextPage${order === "newest" && group !== "permission" ? ", which goes back in time" : ""}, until it is null.`,
  ].join(" ");
  return { partial: true, partialNote: note, total: x.total, ...(x.total === null ? { totalNote: cursor !== null ? READ_TOTAL_ON_PAGE_ONE : READ_TOTAL_NOT_COMPUTED } : {}), shown, order, nextPage };
}

/** The whole size of each group on the page (?group, or ?permission alone): count and token sums, in one statement. */
export function groupsSql(schema: string, s: ReadScope, p: ReadPaging, page: PageRow[]): string | null {
  const by = p.group ?? (p.permission !== null ? "permission" : null);
  if (by === null || page.length === 0) return null;
  const key = by === "permission" ? "permission" : DAY;
  const keys = [...new Set(page.map((r) => (by === "permission" ? r.permission : r.day)))];
  const named = keys.filter((k): k is string => k !== null);
  const conds = [
    ...(named.length ? [`${key} in (${named.map((k) => (by === "date" ? `'${/^\d{4}-\d{2}-\d{2}$/.test(k) ? k : "x"}'` : lit(k))).join(", ")})`] : []),
    ...(keys.includes(null) ? ["permission is null"] : []),
  ];
  return `with f as (${factRowsSql(schema, s)})
select grouping(token) as gt, ${key} as key, token, count(*)::text as n, sum(amount)::text as total
from f where ${conds.join(" or ")}
group by grouping sets ((${key}), (${key}, token))`;
}

export type PageGroup = { by: "permission" | "date"; key: string | null; onPage: number; count: number; byToken: TokenSum[] };

/** Each group on the page, in page order: how many of the page's facts it holds, and its whole count and token sums. */
export function groupsOf(chainId: number, p: ReadPaging, page: PageRow[], rows: Record<string, unknown>[]): PageGroup[] {
  const by = p.group ?? "permission";
  const keyOf = (r: PageRow) => (by === "permission" ? r.permission : r.day);
  const out: PageGroup[] = [];
  for (const r of page) {
    const k = keyOf(r);
    const last = out.at(-1);
    if (last && last.key === k) last.onPage++;
    else out.push({ by, key: k, onPage: 1, count: 0, byToken: [] });
  }
  for (const g of out) {
    const k = (x: unknown) => (x === null || x === undefined ? null : String(x));
    const whole = rows.find((r) => Number(r.gt) === 1 && k(r.key) === g.key);
    g.count = whole ? Number(whole.n) : 0;
    g.byToken = rows
      .filter((r) => Number(r.gt) === 0 && k(r.key) === g.key && r.token !== null)
      .map((r) => tokenSum(chainId, r))
      .sort(byCountThenKey((x) => x.token));
  }
  return out;
}

/** The page's facts in the walk's order: each built fact keyed by its row (table, id). */
export function inPageOrder<F>(page: PageRow[], built: Map<string, F>): F[] {
  return page.map((r) => {
    const f = built.get(`${r.t}:${r.id}`);
    if (f === undefined) throw new Error(`page row with no fact: ${r.t} ${r.id}`);
    return f;
  });
}

/** The page's row ids, by table. */
export function idsByTable(page: PageRow[]): Map<ReadTable, string[]> {
  const out = new Map<ReadTable, string[]>();
  for (const r of page) out.set(r.t, [...(out.get(r.t) ?? []), r.id]);
  return out;
}

/** A statement stopped by statement_timeout (Postgres 57014). */
export function isStatementTimeout(e: unknown): boolean {
  for (let x: any = e, i = 0; x && i < 5; x = x.cause, i++) {
    if (x.code === "57014") return true;
    if (typeof x.message === "string" && /canceling statement due to statement timeout/.test(x.message)) return true;
  }
  return false;
}

export const timeoutSql = (ms: number) => {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error(`not a timeout: ${ms}`);
  return `set local statement_timeout = ${ms}`;
};
