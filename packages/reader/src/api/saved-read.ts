// S261: SAVED READ v0 (design v3.2 p.13, the "download contract"). A saved read freezes one read, so the PDF, the CSV and
// the JSON of a receipt or a statement all render from the same facts: a support agent's refunds for a month, a shopping
// agent's orders, a coding agent's merges, or a payment on a chain, each grouped by the permission it cites.
//
// It is built from the reader's own answers, never beside them: per network, the full GET /read/:chainId/:subject (no
// limit, so no cap: every fact the read serves, src/api/read-page.ts), taken dated (src/api/dated.ts) so its checkpoint
// block and that block's time come from one /status read. Nothing is rebuilt here: each action's fact is the fact GET
// /read served, byte for byte, and a NablaZ grant's exposure is the #82 block GET /read served (src/api/
// permission-exposure.ts), as it cited it.
//
// What is frozen: the subject, the UTC bounds (end exclusive), the read time, the checkpoint per network and per
// off-chain source (a writer whose entries reach the record through the door, nablaz.write/1: its last indexed entry),
// stable action ids, each action's source reference, the permission each action cites, the answer kind, and the
// exposure. The id is the SHA-256 of the frozen document's canonical bytes (RFC 8785, JCS): GET /saved-read/<id> serves
// those bytes, so anyone checks it with sha256sum. Immutable: a row is written once and never updated
// (packages/reader/migrations/s261-0001-saved-reads.sql).
//
// Grouping (p.13): each action under the permission it cites, by id, read off its own fact; a linked permission set
// before the period is kept with its group; an action citing none keeps its line and says "not determinable". A
// permission is never attached by time, amount or nearness. Beside what set a permission (setBy) stands what ended it, up
// to the checkpoint (endedBy): always a list. A copy made before that field was added has none, and stays as it is.
// Event time: the action's own time. A record entry's is the writer's stated time (V3 occurredAt) when it states one,
// else its recording time, labelled as the fallback it is; a log that is the action itself (a payment, a permission, a
// redemption) is its block's time. Ties: by stable source order (network, block, log, source).
// Completeness: a network whose checkpoint is before the period's end, or that could not be read, is named with its gap;
// a read with any such source never claims a complete period. An empty complete period holds zero actions.
//
// Limits (S261): POST is rate-limited per client IP, or per visitor of our own site (10 a minute, 100 a day; 429 with a
// plain line; the site as a whole has a ceiling, SAVED_READ_SITE_*), its body
// is at most SAVED_READ_MAX_BODY bytes (413), and a period is at most SAVED_READ_MAX_DAYS days (refused, never cut).
// Over all callers: SAVED_READ_AT_ONCE saves at once, SAVED_READ_MAX_FACTS facts in the record a save reads,
// SAVED_READ_MAX_BYTES in one document and SAVED_READ_DAY_BYTES of new documents a UTC day, of which one address may
// take SAVED_READ_CALLER_DAY_BYTES. Each is a refusal with a plain line; nothing is queued, and no document is ever cut to fit.
// Rows are kept for ever; their storage size is reported (savedReadStorage*, below) on /metrics/reader and to Sentry.
//
// An entry read reads one network, the entry's own (networksToRead); a statement reads every network of the subject.
//
// OFF unless SAVED_READ_ENV is exactly "on" (the NABLAZ_TX pattern): off, both routes answer 503 {"ready":false}. On a
// hosted machine, saving is on only in the app the setting names (SAVED_READ_APP_ENV). Saving has a write connection of
// its own (src/api/saved-read-store.ts); the reader's own pool stays read-only.
// Here in src/api/**: outside Ponder's build id (scripts/bid.mjs), so this moves no index.

import { createHash } from "node:crypto";
import { DEPENDENCY_FIELD_MANDATE } from "../derive";
import { NOT_DETERMINABLE, type Fact } from "./read";
import { utcOf } from "./utc";
import { sentryTarget } from "../r11-report";

export const SAVED_READ_ENV = "NABLAZ_SAVED_READ";
/** On a hosted machine, saving is on only in the app this setting names. FLY_APP_NAME is the app name the host gives the machine. */
export const SAVED_READ_APP_ENV = "NABLAZ_SAVED_READ_APP";
export const savedReadEnabled = (env: Record<string, string | undefined> = process.env) =>
  env[SAVED_READ_ENV] === "on" && (!env.FLY_APP_NAME || env[SAVED_READ_APP_ENV] === env.FLY_APP_NAME);

/** The networks a request reads: an entry's own only (its action id names it); for a statement, every one. */
export const networksToRead = <C extends { chainId: number }>(q: SavedReadRequest, chains: readonly C[]): C[] =>
  q.kind === "entry" ? chains.filter((c) => c.chainId === parseActionId(q.entry!)!.chainId) : [...chains];
export const NETWORK_NOT_READ = "this reader does not read the entry's network for this subject";

export const SAVED_READ_FORMAT = "nablaz.saved-read/0";
export const SAVED_READ_TABLE = "public.nablaz_saved_reads";
export const SAVED_READ_URL = "https://nablaz.io/r/";
export const SAVED_READ_KINDS = ["entry", "statement"] as const;
export type SavedReadKind = (typeof SAVED_READ_KINDS)[number];

export const PERIOD_BASIS = "UTC; from inclusive, to exclusive; an action is in the period by its event time";
export const PERIOD_DEFAULT_BASIS = "no period given: the previous whole calendar month, UTC, before the read time";
export const NO_PERMISSION = `${NOT_DETERMINABLE}: the action cites no permission; none is attached by time, amount or nearness`;
export const EVENT_TIME_STATED = "occurredAt: the time of the action as its writer stated it (a writer's statement)";
export const EVENT_TIME_RECORDING = "recording time (fallback): the entry states no time of its own, so its block's time is used";
export const EVENT_TIME_LOG = "block time of the action's own log";
export const OFFCHAIN_COVERAGE_BASIS = "an off-chain writer's entries reach this reader only through the record on its network: its coverage is that network's checkpoint, by recording time";
/** S261: the reader never reads the door's queue. */
export const offChainUpTo = (last: { id: string; timeUtc: string | null } | null) =>
  last === null
    ? "Entries still waiting at the door are not included; this source has no recorded entry."
    : `Entries still waiting at the door are not included; this source is complete up to its last recorded entry ${last.id}, ${last.timeUtc}.`;
/** S261: no time-lock; the limit of event-time inclusion, stated. */
export const OFFCHAIN_LATER_ENTRY = "An entry recorded later about an event inside this period cannot be ruled out.";
/** S261. */
export const ENTRY_NO_PERIOD = "no period: an entry read";
export const ALSO_CITES_POLICY = "the entry's policy hash, carried beside the grant it cites; the grant is the permission this action is grouped under";

// ── Limits (S261) ─────────────────────────────────────────

export const SAVED_READ_MAX_DAYS = 366;
export const SAVED_READ_MAX_BODY = 4096;
export const SAVED_READ_BODY_TOO_LARGE = `the request body is larger than ${SAVED_READ_MAX_BODY} bytes`;
export const SAVED_READ_PERIOD_TOO_LONG = `a period is at most ${SAVED_READ_MAX_DAYS} days: ask for a shorter one (no action inside a period is ever cut)`;
export const SAVED_READ_PER_MINUTE = 10;
export const SAVED_READ_PER_DAY = 100;
export const SAVED_READ_RATE_LIMITED = `too many saved reads from this address: at most ${SAVED_READ_PER_MINUTE} a minute and ${SAVED_READ_PER_DAY} a day; try again later`;
/**
 * The client IP, as the front sets it on its loopback relay (the reader listens on loopback only; the front takes the
 * IP as it does for its own limit, MCP_CLIENT_IP_HEADER). A request without it shares one bucket, so an unrelayed
 * caller is limited as one client, never unlimited.
 */
export const CLIENT_IP_HEADER = "x-nablaz-client-ip";
export const NO_CLIENT_IP = "no-client-ip";
/**
 * A visitor of our own site: 64 hex characters, a keyed hash the site makes. The front sets this header, only after it has
 * checked the site's key (packages/mcp/src/site-key.ts), and drops a caller's own. The limits an address has then count
 * for the visitor, and SAVED_READ_SITE_* is the ceiling over all of the site's visitors.
 */
export const VISITOR_HEADER = "x-nablaz-visitor";
export const SAVED_READ_VISITOR_LIMITED = `too many saved reads by this visitor: at most ${SAVED_READ_PER_MINUTE} a minute and ${SAVED_READ_PER_DAY} a day; try again later`;
/** What our site may save in all: a payment's copy is about 15,000 bytes, so a full day of them is about 30 MB of the day's 200. */
export const SAVED_READ_SITE_PER_MINUTE = 60;
export const SAVED_READ_SITE_PER_DAY = 2_000;
export const SAVED_READ_SITE_FULL = `too many saved reads from the site: at most ${SAVED_READ_SITE_PER_MINUTE} a minute and ${SAVED_READ_SITE_PER_DAY} a day, all visitors together; nothing is saved; saved reads already made can still be read`;
/** Who a save counts for: the visitor the front names, else the address. */
export const savedReadCaller = (header: (name: string) => string | undefined): { key: string; visitor: boolean } => {
  const v = header(VISITOR_HEADER);
  return v !== undefined && SAVED_READ_ID.test(v) ? { key: `visitor-${v}`, visitor: true } : { key: header(CLIENT_IP_HEADER) || NO_CLIENT_IP, visitor: false };
};

/** In memory, per process: each key's POST times over the last day. A restart forgets them (one machine serves). */
export function savedReadLimiter(perMinute = SAVED_READ_PER_MINUTE, perDay = SAVED_READ_PER_DAY) {
  const seen = new Map<string, number[]>();
  return {
    /** Counts the request and answers null, or the seconds to wait (not counted). */
    take(key: string, nowMs: number): number | null {
      const day = (seen.get(key) ?? []).filter((t) => t > nowMs - 86_400_000);
      const minute = day.filter((t) => t > nowMs - 60_000);
      if (minute.length >= perMinute) return Math.ceil((minute[0]! + 60_000 - nowMs) / 1000);
      if (day.length >= perDay) return Math.ceil((day[0]! + 86_400_000 - nowMs) / 1000);
      day.push(nowMs);
      seen.set(key, day);
      if (seen.size > 100_000) for (const [k, v] of seen) if (!v.some((t) => t > nowMs - 86_400_000)) seen.delete(k);
      return null;
    },
  };
}

// ── Limits over all callers ────────────────────────────────────────

/** A save reads every network of its subject; two at once is what the reader's own answers can spare. */
export const SAVED_READ_AT_ONCE = 2;
export const SAVED_READ_BUSY_RETRY_SECONDS = 10;
export const SAVED_READ_BUSY = `${SAVED_READ_AT_ONCE} saved reads are being made now, the most at one time: nothing is saved; try again in a few seconds`;
/** One document's canonical bytes (UTF-8). Room for about 3,000 actions, such as a month of a business's closed tickets. */
export const SAVED_READ_MAX_BYTES = 10_000_000;
export const SAVED_READ_TOO_LARGE = `this saved read would be larger than ${SAVED_READ_MAX_BYTES} bytes: nothing is saved, and nothing is ever cut to fit; ask for a shorter period`;
/** The facts a save reads before it keeps the period's own: the whole record of its subject, on the networks it reads. */
export const SAVED_READ_MAX_FACTS = 10_000;
export const SAVED_READ_RECORD_TOO_LARGE = `this record is too large to save from: more than ${SAVED_READ_MAX_FACTS} facts, or too many to count in time; nothing is saved, and it can still be read page by page`;
/** New documents' bytes a UTC day, counted in the database (src/api/saved-read-store.ts). */
export const SAVED_READ_DAY_BYTES = 200_000_000;
export const SAVED_READ_DAY_FULL = "today's room for new saved reads, shared by every caller, is used up: nothing is saved; saved reads already made can still be read, and there is new room at 00:00 UTC";
/** One address's share of it, so that no single caller can use up the day for everyone. */
export const SAVED_READ_CALLER_DAY_BYTES = 20_000_000;
export const SAVED_READ_SHARE_FULL = `this address has used its room for new saved reads today (${SAVED_READ_CALLER_DAY_BYTES} bytes): nothing is saved; saved reads already made can still be read, and there is new room at 00:00 UTC`;
export const SAVED_READ_VISITOR_SHARE_FULL = `this visitor has used the room for new saved reads one visitor has a day (${SAVED_READ_CALLER_DAY_BYTES} bytes): nothing is saved; saved reads already made can still be read, and there is new room at 00:00 UTC`;
export const secondsToNextUtcDay = (nowMs: number) => Math.ceil((86_400_000 - (nowMs % 86_400_000)) / 1000);

/** Places for `max` saves at once. take(): the function that gives the place back, or null when every place is taken. */
export function savedReadPlaces(max = SAVED_READ_AT_ONCE) {
  let taken = 0;
  return {
    take(): (() => void) | null {
      if (taken >= max) return null;
      taken++;
      let given = false;
      return () => {
        if (!given) taken--;
        given = true;
      };
    },
  };
}
export const SET_BEFORE_PERIOD = "set before the period; kept because an action in the period cites it";

// ── Canonical bytes and the id ─────────────────────────────────────

/** RFC 8785 (JCS) for JSON values: members sorted by UTF-16 code units, numbers as ECMAScript writes them. */
export function jcs(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("JCS: not a finite number");
    return JSON.stringify(v);
  }
  if (typeof v === "bigint") throw new Error("JCS: a bigint must be a string before it is frozen");
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : jcs(x))).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(o[k])}`).join(",")}}`;
  }
  throw new Error(`JCS: ${typeof v} is not JSON`);
}

/** The id: lowercase hex SHA-256 of the canonical bytes (UTF-8). */
export const savedReadId = (canonical: string) => createHash("sha256").update(canonical, "utf8").digest("hex");
export const SAVED_READ_ID = /^[0-9a-f]{64}$/;

// ── The request ────────────────────────────────────────────────────

export type SavedReadRequest = { subject: string; kind: SavedReadKind; entry: string | null; from: string | null; to: string | null };
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Epoch seconds of an ISO UTC instant (whole seconds, Z), or null. */
export function epochOfUtc(s: string): bigint | null {
  if (!ISO_UTC.test(s)) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms) || utcOf(BigInt(ms / 1000)) !== s) return null;
  return BigInt(ms / 1000);
}

export function parseSavedReadRequest(body: unknown): SavedReadRequest | { error: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { error: "the body must be a JSON object" };
  const b = body as Record<string, unknown>;
  const allowed = new Set(["subject", "kind", "entry", "from", "to"]);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length) return { error: `unknown field: ${extra.join(", ")}` };
  if (typeof b.subject !== "string" || !/^0x([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(b.subject)) return { error: "subject must be an address or a 32-byte subject id" };
  if (b.kind !== "entry" && b.kind !== "statement") return { error: "kind must be entry or statement" };
  const opt = (k: string) => (b[k] === undefined || b[k] === null ? null : b[k]);
  const from = opt("from");
  const to = opt("to");
  for (const [k, v] of [["from", from], ["to", to]] as const) if (v !== null && (typeof v !== "string" || epochOfUtc(v) === null)) return { error: `${k} must be a UTC instant, YYYY-MM-DDTHH:MM:SSZ` };
  if ((from === null) !== (to === null)) return { error: "give both from and to, or neither (the previous whole calendar month, UTC)" };
  if (from !== null && epochOfUtc(from as string)! >= epochOfUtc(to as string)!) return { error: "from must be before to (to is exclusive)" };
  if (from !== null && epochOfUtc(to as string)! - epochOfUtc(from as string)! > BigInt(SAVED_READ_MAX_DAYS * 86_400)) return { error: SAVED_READ_PERIOD_TOO_LONG };
  const entry = opt("entry");
  if (b.kind === "entry") {
    if (typeof entry !== "string" || parseActionId(entry) === null) return { error: "an entry read needs entry: an action id (a:<chainId>:<tx>:<logIndex>:<source>), as a statement lists it" };
    if (from !== null) return { error: "an entry read takes no from or to: it freezes the one action" };
  } else if (entry !== null) return { error: "entry is for kind entry only" };
  return { subject: b.subject.toLowerCase(), kind: b.kind, entry: (entry as string | null) ?? null, from: from as string | null, to: to as string | null };
}

/** The previous whole calendar month, UTC, before `now` (epoch seconds). */
export function previousMonth(now: bigint): { from: string; to: string } {
  const d = new Date(Number(now) * 1000);
  const to = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
  return { from: utcOf(BigInt(from / 1000))!, to: utcOf(BigInt(to / 1000))! };
}

// ── Actions ────────────────────────────────────────────────────────

/** A stable action id: the network, the transaction, the log and the fact's source. A log can carry two facts of different sources. */
export const actionIdOf = (f: Fact) => `a:${f.cite.chainId}:${f.cite.tx.toLowerCase()}:${f.cite.logIndex}:${f.source}`;
export function parseActionId(s: string): { chainId: number; tx: string; logIndex: number; source: string } | null {
  const m = /^a:(\d{1,10}):(0x[0-9a-f]{64}):(\d{1,9}):([a-z0-9_]+:[a-z0-9_]+)$/.exec(s);
  return m ? { chainId: Number(m[1]), tx: m[2]!, logIndex: Number(m[3]), source: m[4]! } : null;
}

export type CitedPermission =
  | { status: "cited"; kind: string; id: string; field: string; chainId: number; policyVersion?: string; alsoCites?: { kind: "policy"; id: string; field: string; policyVersion: string; label: string } }
  | { status: typeof NOT_DETERMINABLE; reason: string };

const ZERO = /^0x0*$/;
const nz = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) && !ZERO.test(v);
/** The kinds of a NablaZ account's record entry that cite a grant by its id in writerAuth (src/api/permission-exposure.ts: USE_KINDS and VAULT_SWEPT, what went back, plus the grant's own). */
export const GRANT_CITING_KINDS = ["GRANT_SET", "GRANT_REVOKED", "PAY", "PAY_AUTHORIZED", "VAULT_SWEPT"] as const;
const isV3Fact = (f: Fact) => f.source === "nablaz:record" && "occurredAt" in f.terms;

/**
 * The permission an action cites, read off its own fact, by id only:
 * - a NablaZ account's GRANT_SET, GRANT_REVOKED, PAY, PAY_AUTHORIZED or VAULT_SWEPT entry (v1/V2): the grant id in writerAuth (#82's rule);
 * - any other record entry, an off-chain writer's V3 entry included: its policyHash (and policyVersion), when not zero;
 * - a vault payment: its grant id from logs; a spend permission or delegation, its events and payments: permissionId,
 *   unless the payment's own permission field says the link is not proven; a redemption: its delegationHash;
 * - anything else (a credit line, a rail transfer, a feedback): none.
 */
export function citedPermission(f: Fact): CitedPermission {
  const t = f.terms as Record<string, any>;
  const cite = (kind: string, id: string, field: string, extra: Record<string, string> = {}): CitedPermission => ({ status: "cited", kind, id: id.toLowerCase(), field, chainId: f.cite.chainId, ...extra });
  switch (f.source) {
    case "nablaz:record": {
      // S261: the record's word is the grant the action cites; a policy hash on the same entry is carried beside it, labelled.
      if (!isV3Fact(f) && (GRANT_CITING_KINDS as readonly string[]).includes(t.kindName) && nz(t.writerAuth)) {
        const g = cite("nablaz-grant", t.writerAuth, "terms.writerAuth") as Extract<CitedPermission, { status: "cited" }>;
        return nz(t.policyHash) ? { ...g, alsoCites: { kind: "policy", id: t.policyHash.toLowerCase(), field: "terms.policyHash", policyVersion: String(t.policyVersion), label: ALSO_CITES_POLICY } } : g;
      }
      if (nz(t.policyHash)) return cite("policy", t.policyHash, "terms.policyHash", { policyVersion: String(t.policyVersion) });
      return { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    }
    case "nablaz:vault_payment":
      return nz(t.authorization?.grantIdFromLogs) ? cite("nablaz-grant", t.authorization.grantIdFromLogs, "terms.authorization.grantIdFromLogs") : { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    case "coinbase:spend_permission":
    case "coinbase:spend_permission_approval":
    case "coinbase:spend_permission_revocation":
      return nz(t.permissionId) ? cite("coinbase-spend-permission", t.permissionId, "terms.permissionId") : { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    case "metamask:delegation":
      return nz(t.permissionId) ? cite("metamask-delegation", t.permissionId, "terms.permissionId") : { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    case "coinbase:spend_permission_payment":
    case "metamask:delegation_payment":
      // A payment whose fact says its permission is not proven (ambiguous, possible, unverified root, not indexed) cites none.
      if (typeof t.permission === "string") return { status: NOT_DETERMINABLE, reason: `${NOT_DETERMINABLE}: ${t.permission}` };
      return nz(t.permissionId)
        ? cite(f.source === "coinbase:spend_permission_payment" ? "coinbase-spend-permission" : "metamask-delegation", t.permissionId, "terms.permissionId")
        : { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    case "metamask:redemption":
      return nz(t.delegationHash) ? cite("metamask-delegation", t.delegationHash, "terms.delegationHash") : { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
    default:
      return { status: NOT_DETERMINABLE, reason: NO_PERMISSION };
  }
}

/** Whether a fact sets the permission it cites (its grant, its permission row). */
const setsPermission = (f: Fact) =>
  (f.source === "nablaz:record" && (f.terms as any).kindName === "GRANT_SET" && !isV3Fact(f)) || f.source === "coinbase:spend_permission" || f.source === "metamask:delegation";

/** An account's own entry about its own authority on v1/V2. One written after the account handed that authority to NablaRecordV3 is not. */
const accountsOwn = (f: Fact, account: string, kindName: string) => {
  const t = f.terms as Record<string, any>;
  return f.source === "nablaz:record" && t.kindName === kindName && !isV3Fact(f) && t.authority === undefined && String(t.writer).toLowerCase() === account;
};
/** Whether a fact withdraws the permission it cites: the account's GRANT_REVOKED, or a spend permission's revocation (its own fact, or the first log that named the permission). */
const withdrawsPermission = (f: Fact, account: string) =>
  accountsOwn(f, account, "GRANT_REVOKED") || f.source === "coinbase:spend_permission_revocation" || (f.source === "coinbase:spend_permission" && (f.terms as any).status === "revoked");
/**
 * The stop of the whole account that a grant is under at the checkpoint, or null. A stop names no grant and blocks each of
 * them, whenever set. The same kind, KILL_SWITCH, is written when it is lifted: counterpartyAuth is 1 for a stop, 0 for a
 * lift, and a stop that was lifted ended nothing. It is kept by the account's mandate, where the grants are: a change of
 * mandate before the grant was set (`since`) leaves the stop behind, one after it leaves the grant behind, stopped or not.
 */
function stopOver<A extends { f: Fact }>(facts: A[], account: string, since: { f: Fact }): A | null {
  let stop: A | null = null;
  for (const a of [...facts].sort(byLog)) {
    const t = a.f.terms as Record<string, any>;
    if (accountsOwn(a.f, account, "KILL_SWITCH")) stop = ZERO.test(String(t.counterpartyAuth)) ? null : (stop ?? a);
    else if (accountsOwn(a.f, account, "DEPENDENCY_SET") && t.writerAuth === DEPENDENCY_FIELD_MANDATE) {
      if (byLog(a, since) > 0) break;
      stop = null;
    }
  }
  return stop;
}
/** The permissions whose end this reader reads as a fact. The record keeps the withdrawal kinds for accounts, so an off-chain writer's policy has none; a delegation's disabling is chain state, in its permissionTerms, and no fact of its own. */
const END_HELD = new Set(["nablaz-grant", "coinbase-spend-permission"]);
export const ENDED_BEFORE_PERIOD = "ended before the period; kept because an action in the period cites it";
export const ENDED_AFTER_PERIOD = "ended after the period; kept because an action in the period cites it";
export const ENDED_NONE = "no end of this permission is in the read, up to its checkpoint; one recorded later is not in this copy";
export const ENDED_NOT_HELD = "this reader holds no fact that ends a permission of this kind: the empty list does not say that it is still in force";
export const ENDED_SETTING_NOT_HELD = "the fact that set this permission is not in this subject's read, and one that ended it may be missing too: the empty list does not say that it is still in force";

export type EventTime = { time: string; utc: string | null; basis: string; fallback: boolean };
export function eventTimeOf(f: Fact): EventTime {
  const block = f.cite.time ?? null;
  if (f.source === "nablaz:record") {
    const occ = (f.terms as any).occurredAt as { claimed?: string } | null | undefined;
    if (occ && typeof occ.claimed === "string") return { time: occ.claimed, utc: utcOf(occ.claimed), basis: EVENT_TIME_STATED, fallback: false };
    if (block === null) throw new Error(`no time on ${actionIdOf(f)}`);
    return { time: block, utc: utcOf(block), basis: EVENT_TIME_RECORDING, fallback: true };
  }
  if (block === null) throw new Error(`no time on ${actionIdOf(f)}`);
  return { time: block, utc: utcOf(block), basis: EVENT_TIME_LOG, fallback: false };
}

/** Where the action is on its source: the log, and for a record entry its identity on the record (emitter, subject, seq). */
export function sourceRefOf(f: Fact, subject: string) {
  const t = f.terms as Record<string, any>;
  return {
    source: f.source,
    cite: f.cite,
    ...(f.source === "nablaz:record" ? { entry: { record: String(t.emitter).toLowerCase(), subject: String((f as any).subject ?? subject).toLowerCase(), seq: String(t.seq) } } : {}),
    reproduce: f.reproduce,
  };
}

// ── The per-network reads ──────────────────────────────────────────

/** One network's GET /read answer as the saved read takes it, or why it could not. */
export type NetworkRead =
  | { chainId: number; name: string; ok: true; checkpoint: { block: string; time: string }; body: { facts: Fact[]; exposure?: any; notes?: string[]; signers?: unknown; authorityEpoch?: unknown; ownSubject?: unknown } }
  | { chainId: number; name: string; ok: false; reason: string };

export type WriterLast = { chainId: number; record: string; writer: string; entry: { cite: Fact["cite"]; seq: string; subject: string } | null };

export type BuildInput = {
  request: SavedReadRequest;
  /** Wall-clock read time, epoch seconds. */
  now: bigint;
  networks: NetworkRead[];
  /** Each off-chain writer's last indexed entry (any subject), per network record. */
  writerLast: (chainId: number, record: string, writer: string) => Promise<WriterLast["entry"]>;
};

const byStableOrder = (a: { f: Fact; et: EventTime }, b: { f: Fact; et: EventTime }) => {
  const d = BigInt(a.et.time) - BigInt(b.et.time);
  if (d !== 0n) return d < 0n ? -1 : 1;
  if (a.f.cite.chainId !== b.f.cite.chainId) return a.f.cite.chainId - b.f.cite.chainId;
  const bd = BigInt(a.f.cite.block) - BigInt(b.f.cite.block);
  if (bd !== 0n) return bd < 0n ? -1 : 1;
  if (a.f.cite.logIndex !== b.f.cite.logIndex) return a.f.cite.logIndex - b.f.cite.logIndex;
  return a.f.source < b.f.source ? -1 : a.f.source > b.f.source ? 1 : 0;
};

/** The order of two logs of one network. */
const byLog = (a: { f: Fact }, b: { f: Fact }) => {
  const d = BigInt(a.f.cite.block) - BigInt(b.f.cite.block);
  return d < 0n ? -1 : d > 0n ? 1 : a.f.cite.logIndex - b.f.cite.logIndex;
};

/** The frozen document (JSON values only), or an error to answer with. */
export async function buildSavedRead(x: BuildInput): Promise<{ doc: Record<string, unknown> } | { status: 404 | 503; error: string }> {
  const { request: q } = x;
  const readAt = utcOf(x.now)!;
  const defaulted = q.kind === "statement" && q.from === null;
  const period = q.kind === "statement" ? (q.from !== null ? { from: q.from, to: q.to! } : previousMonth(x.now)) : null;
  const fromS = period ? epochOfUtc(period.from)! : null;
  const toS = period ? epochOfUtc(period.to)! : null;
  if (!x.networks.some((n) => n.ok)) return { status: 503, error: "no network could be read: nothing is frozen" };

  // Every fact of every network, once, by its stable id. A repeated id is refused, never dropped.
  const all = new Map<string, { f: Fact; et: EventTime; n: NetworkRead & { ok: true } }>();
  for (const n of x.networks) {
    if (!n.ok) continue;
    for (const f of n.body.facts) {
      const id = actionIdOf(f);
      if (all.has(id)) throw new Error(`two facts share the action id ${id}`);
      all.set(id, { f, et: eventTimeOf(f), n });
    }
  }

  // The actions: every fact in the period (a statement), or the one asked for (an entry).
  let chosen: string[];
  if (q.kind === "entry") {
    if (!all.has(q.entry!)) {
      const p = parseActionId(q.entry!)!;
      const net = x.networks.find((n) => n.chainId === p.chainId);
      if (net && !net.ok) return { status: 503, error: `network ${p.chainId} could not be read (${net.reason}): the entry is not frozen` };
      return { status: 404, error: "no such action in this subject's read" };
    }
    chosen = [q.entry!];
  } else {
    chosen = [...all.entries()].filter(([, a]) => BigInt(a.et.time) >= fromS! && BigInt(a.et.time) < toS!).map(([id]) => id);
  }
  const ordered = chosen.map((id) => ({ id, ...all.get(id)! })).sort(byStableOrder);

  // Sources: one per network; one per off-chain writer whose entries are among the actions (or who is the subject).
  const sourcesNet = x.networks.map((n) => {
    if (!n.ok) return { kind: "network", chainId: n.chainId, name: n.name, checkpoint: null, coverage: { complete: false, gap: period ?? null, reason: n.reason } };
    const cpTime = BigInt(n.checkpoint.time);
    const complete = toS === null ? true : cpTime >= toS;
    return {
      kind: "network",
      chainId: n.chainId,
      name: n.name,
      checkpoint: { block: n.checkpoint.block, time: n.checkpoint.time, timeUtc: utcOf(n.checkpoint.time) },
      coverage: complete
        ? { complete: true }
        : { complete: false, gap: { from: utcOf(cpTime > fromS! ? cpTime : fromS!), to: period!.to }, reason: "the network's checkpoint is before the end of the period" },
      // S261: who could act, under what authority, at the read's checkpoint, as GET /read served it.
      ...(n.body.signers !== undefined ? { signers: n.body.signers } : {}),
      ...(n.body.authorityEpoch !== undefined ? { authorityEpoch: n.body.authorityEpoch } : {}),
      // The label NablaZ states about an account of its own, as served: a rendering must be able to show it.
      ...(n.body.ownSubject !== undefined ? { ownSubject: n.body.ownSubject } : {}),
      notes: n.body.notes ?? [],
    };
  });
  const writers = new Map<string, { chainId: number; record: string; writer: string }>();
  for (const a of ordered) {
    if (!isV3Fact(a.f)) continue;
    const t = a.f.terms as Record<string, any>;
    const w = { chainId: a.f.cite.chainId, record: String(t.emitter).toLowerCase(), writer: String(t.writer).toLowerCase() };
    writers.set(`${w.chainId}:${w.record}:${w.writer}`, w);
  }
  const sourcesOff = [];
  for (const w of [...writers.values()].sort((a, b) => a.chainId - b.chainId || (a.writer < b.writer ? -1 : 1))) {
    const net = sourcesNet.find((s) => s.chainId === w.chainId)!;
    const last = await x.writerLast(w.chainId, w.record, w.writer);
    sourcesOff.push({
      kind: "off-chain-writer",
      writer: w.writer,
      chainId: w.chainId,
      record: w.record,
      lastIndexedEntry: last,
      coverage: net.coverage,
      basis: [
        offChainUpTo(last ? { id: `a:${last.cite.chainId}:${String(last.cite.tx).toLowerCase()}:${last.cite.logIndex}:nablaz:record`, timeUtc: utcOf(last.cite.time) } : null),
        ...(q.kind === "statement" ? [OFFCHAIN_LATER_ENTRY] : []),
        OFFCHAIN_COVERAGE_BASIS,
      ],
    });
  }
  const incomplete = q.kind === "entry" ? [] : sourcesNet.filter((s) => !s.coverage.complete).map((s) => ({ source: `network ${s.chainId} (${s.name})`, ...s.coverage }));

  // Groups: by the permission each action cites; the linked permission's own setting facts, whenever they are.
  const actions = ordered.map((a) => ({
    id: a.id,
    eventTime: a.et,
    permission: citedPermission(a.f),
    sourceRef: sourceRefOf(a.f, q.subject),
    fact: a.f,
  }));
  const groups = new Map<string, { permission: CitedPermission; setBy: unknown[]; endedBy: unknown[]; exposure: unknown[]; actions: string[] }>();
  const undetermined: string[] = [];
  for (const a of actions) {
    if (a.permission.status !== "cited") {
      undetermined.push(a.id);
      continue;
    }
    const key = `${a.permission.chainId}:${a.permission.kind}:${a.permission.id}`;
    // The group names the permission; a policy hash an action also carries stays on that action's own line.
    const { alsoCites: _also, ...permission } = a.permission;
    if (!groups.has(key)) groups.set(key, { permission, setBy: [], endedBy: [], exposure: [], actions: [] });
    groups.get(key)!.actions.push(a.id);
  }
  type Held = { f: Fact; et: EventTime };
  /** One fact beside the actions: what set a permission, or what ended it. */
  const beside = (id: string, a: Held, ended = false) => {
    const before = fromS !== null && BigInt(a.et.time) < fromS;
    const after = toS !== null && BigInt(a.et.time) >= toS;
    return { actionId: id, inActions: chosen.includes(id), ...(before ? { beforePeriod: true, note: ended ? ENDED_BEFORE_PERIOD : SET_BEFORE_PERIOD } : after && ended ? { afterPeriod: true, note: ENDED_AFTER_PERIOD } : {}), eventTime: a.et, fact: a.f };
  };
  for (const g of groups.values()) {
    const p = g.permission as Extract<CitedPermission, { status: "cited" }>;
    // The permission's own setting facts and its end, from the whole read: kept even when they are outside the period.
    const citing: Held[] = [];
    const ends: [string, Held][] = [];
    for (const [id, a] of all) {
      if (a.f.cite.chainId !== p.chainId) continue;
      const c = citedPermission(a.f);
      if (c.status !== "cited" || c.kind !== p.kind || c.id !== p.id) continue;
      if (withdrawsPermission(a.f, q.subject)) ends.push([id, a]);
      citing.push(a);
      if (setsPermission(a.f)) g.setBy.push(beside(id, a));
    }
    if (p.kind === "nablaz-grant") {
      const since = [...citing].sort(byLog)[0]!; // its setting, or its first use where the setting is not in the read
      const stop = stopOver([...all.values()].filter((a) => a.f.cite.chainId === p.chainId), q.subject, since);
      if (stop) ends.push([actionIdOf(stop.f), stop]);
    }
    g.endedBy = ends.sort(([, a], [, b]) => byStableOrder(a, b)).map(([id, a]) => beside(id, a, true));
    if (g.setBy.length === 0) (g as any).setByNote = "the fact that set this permission is not in this subject's read";
    if (g.endedBy.length === 0) (g as any).endedByNote = !END_HELD.has(p.kind) ? ENDED_NOT_HELD : g.setBy.length === 0 ? ENDED_SETTING_NOT_HELD : ENDED_NONE;
    // A NablaZ grant's exposure: GET /read's exposure block for this grant, per token, exactly as served and cited.
    if (p.kind === "nablaz-grant") {
      const net = x.networks.find((n) => n.chainId === p.chainId);
      const grants = net && net.ok ? ((net.body.exposure?.grants ?? []) as any[]) : [];
      g.exposure = grants.filter((e) => String(e.grantId).toLowerCase() === p.id);
      if (g.exposure.length === 0) (g as any).exposureNote = "no exposure for this grant in the read (GET /read's exposure block names none)";
    }
  }

  const doc = {
    format: SAVED_READ_FORMAT,
    kind: q.kind,
    subject: q.subject,
    ...(q.kind === "entry" ? { entry: q.entry } : {}),
    period: period ? { from: period.from, to: period.to, basis: PERIOD_BASIS, ...(defaulted ? { defaulted: PERIOD_DEFAULT_BASIS } : {}) } : null,
    readAt,
    sources: { networks: sourcesNet, offChain: sourcesOff },
    complete: q.kind === "entry" ? null : incomplete.length === 0,
    ...(q.kind === "entry" ? { completeNote: ENTRY_NO_PERIOD } : {}),
    ...(q.kind === "entry" ? {} : { incomplete }),
    counts: { actions: actions.length, ids: new Set(actions.map((a) => a.id)).size, groups: groups.size, notDeterminable: undetermined.length },
    groups: [
      ...[...groups.values()].map((g) => ({ ...g, count: g.actions.length })),
      ...(undetermined.length ? [{ permission: { status: NOT_DETERMINABLE, reason: NO_PERMISSION }, actions: undetermined, count: undetermined.length }] : []),
    ],
    actions,
  };
  // JSON values only: a round trip drops nothing the canonical bytes would not hold.
  return { doc: JSON.parse(JSON.stringify(doc)) };
}

// ── Storage (public.nablaz_saved_reads: outside Ponder's schema, so a reindex never drops it) ──

export const STORAGE_MISSING = "saved reads: storage is not set up here (migrations/s261-0001-saved-reads.sql not run)";
export const SAVE_FAILED = "saved reads: the write failed, nothing is known to be saved; try again later";
export const OPEN_FAILED = "saved reads: the storage did not answer, so whether this one exists is not known; try again later";
export const WRITE_NOT_SET_UP = "saved reads: this reader has no write connection it may save with";
export const isMissingRelation = (e: unknown) => (e as { code?: string } | null)?.code === "42P01" || /relation .* does not exist/.test(String((e as Error)?.message ?? e));

// ── Storage size (S261): rows are kept for ever, so their size is watched ──
// Read hourly on the hosted reader (Postgres only); served on /metrics/reader, and sent to Sentry once per UTC day on
// the reader's existing envelope path (src/r11-report.ts sentryTarget, SENTRY_DSN; no new secret). The event names
// counts and bytes only: never a subject, an id or a body.

export const STORAGE_SQL = `select count(*)::text as rows, pg_total_relation_size('${SAVED_READ_TABLE}')::text as bytes from ${SAVED_READ_TABLE}`;
export type SavedReadStorage = { rows: string; bytes: string; at: string } | { missing: true; at: string };

export function savedReadStorageMetrics(x: SavedReadStorage | null): string {
  if (x === null) return "";
  if ("missing" in x) return "# saved reads: storage not set up\nnablaz_saved_reads_storage_present 0\n";
  return [
    "# HELP nablaz_saved_reads_rows Saved reads stored (public.nablaz_saved_reads; never deleted).",
    "# TYPE nablaz_saved_reads_rows gauge",
    `nablaz_saved_reads_rows ${x.rows}`,
    "# HELP nablaz_saved_reads_bytes pg_total_relation_size of public.nablaz_saved_reads.",
    "# TYPE nablaz_saved_reads_bytes gauge",
    `nablaz_saved_reads_bytes ${x.bytes}`,
    "nablaz_saved_reads_storage_present 1",
    "",
  ].join("\n");
}

/** The daily Sentry event: info, grouped under one fingerprint, the size in tags and extra (alert rules can read either). */
export function savedReadStorageEvent(x: { rows: string; bytes: string; at: string }, eventId: string) {
  return {
    event_id: eventId,
    level: "info",
    platform: "node",
    logger: "saved-read",
    message: { formatted: `saved reads storage: ${x.rows} rows, ${x.bytes} bytes` },
    fingerprint: ["saved-reads-storage"],
    tags: { metric: "saved_reads_storage" },
    extra: { rows: x.rows, bytes: x.bytes, at: x.at },
  };
}

/** Sends the storage event when SENTRY_DSN is set. */
export const reportSavedReadStorage = (x: { rows: string; bytes: string; at: string }, env: Record<string, string | undefined> = process.env, post: typeof fetch = fetch): Promise<boolean> =>
  sendEvent(savedReadStorageEvent(x, crypto.randomUUID().replace(/-/g, "")), env, post);

/** The alert that a UTC day (YYYY-MM-DD) has no room left. Its id is the day's, so sent again after a restart it is the same event. */
export function savedReadDayFullEvent(day: string) {
  return {
    event_id: createHash("sha256").update(`saved-reads-day-full:${day}`).digest("hex").slice(0, 32),
    level: "warning",
    platform: "node",
    logger: "saved-read",
    message: { formatted: `saved reads: the day's total of new bytes is reached (${day}, ${SAVED_READ_DAY_BYTES} bytes); new ones are refused until 00:00 UTC` },
    fingerprint: ["saved-reads-day-full"],
    tags: { metric: "saved_reads_day_full" },
    extra: { day, limitBytes: SAVED_READ_DAY_BYTES },
  };
}
export const reportSavedReadDayFull = (day: string, env: Record<string, string | undefined> = process.env, post: typeof fetch = fetch): Promise<boolean> => sendEvent(savedReadDayFullEvent(day), env, post);

/** One event to Sentry. Never throws; nothing about the DSN or the endpoint is logged. */
async function sendEvent(event: { event_id: string }, env: Record<string, string | undefined>, post: typeof fetch): Promise<boolean> {
  const target = sentryTarget(env.SENTRY_DSN);
  if (!target) return false;
  const body = [JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
  try {
    const r = await post(target.url, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_client=nablaz-reader/1, sentry_key=${target.key}` },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** Reads the size: the row, or `missing` when the table is not there (migration not run). */
export async function readSavedReadStorage(rowsOf: (sql: string) => Promise<Record<string, unknown>[]>, now = new Date()): Promise<SavedReadStorage> {
  const at = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  try {
    const [r] = await rowsOf(STORAGE_SQL);
    return { rows: String(r?.rows ?? "0"), bytes: String(r?.bytes ?? "0"), at };
  } catch (e) {
    if (isMissingRelation(e)) return { missing: true, at };
    throw e;
  }
}
