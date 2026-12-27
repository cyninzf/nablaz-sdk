// S261: a permission's exposure, after use and after its end. Three separate facts, each cited, never one figure:
//   used      — the sum of the uses citing the permission, inside a stated window, less what was given back under it;
//               no figure, with the reason, when what was given back can't be matched to it;
//   status    — active, expired at <UTC>, or revoked at <UTC> (or not started / not determinable, with the reason);
//   remaining — 0 once expired or revoked; for a one-time window, cap − used within that single window; for a periodic
//               window, cap − used in the CURRENT period. Always with its as-of block and time.
//
// Generic over permission kinds. Nothing here knows about money: a permission is a set of limits over one measure,
// and a use is a quantity at a time with a cite. A payment allowance is one case (measure "token": a token amount in
// its smallest unit). A non-payment permission plugs in by giving the same inputs: e.g. a coding agent allowed
// "5 merges per day" is { measure: { unit: "count", of: "merge" }, limits: [{ cap: 5n, periodSeconds: 86400n, ... }] },
// its uses the record entries that cite the permission (one per merge, quantity 1n), its status from its own end and
// revocation entries. Only an adapter like nablaGrantExposure below is per kind; permissionExposure is shared.
//
// The served-wrong case this fixes (S260, decoded from chain): a one-time grant (periodDuration 0) used once and then
// expired was served with the mandate's own "remaining" (cap − spent, 13.19), which the mandate does not reduce for
// expiry or revocation. Here, in src/api/: outside Ponder's build id (scripts/bid.mjs), so no index moves. Pure.

import { getAddress, type Address, type Hex } from "viem";
import { amountOf, type ReadSource } from "./permission-terms.ts";
import { utcOf } from "./utc.ts";

export type Cite = { chainId: number; block: string; tx: Hex; logIndex: number };
export type AsOfIn = { block: bigint; time: bigint };
export type AsOf = { block: string; time: string; timeUtc: string | null };

/** What a permission's limits count. "token": an amount in a token's smallest unit (null token: native). "count": a number of actions. */
export type Measure = { unit: "token"; chainId: number; token: Address | null } | { unit: "count"; of: string };

/**
 * One use of the permission: how much of the measure it took, when (chain time), and where it is on the record.
 * alsoRecordedAs: later entries that record this same use again; they add nothing to used.
 */
export type Use = { quantity: bigint; time: bigint; cite: Cite; source: string; alsoRecordedAs?: { source: string; cite: Cite }[] };

/**
 * Something given back under the permission. from: every use it can have come out of, counted here or not. named: whether
 * the entry that records it names this permission; one that does not is never counted as if it did.
 */
export type Return = { quantity: bigint; time: bigint; cite: Cite; source: string; from: Use[]; named: boolean };

/** One limit: a cap over a window. periodSeconds 0: one window, from start to the permission's end (one-time). */
/** reference: the issuer's own used-counter for this limit (e.g. the mandate's spent), served beside ours as a check. */
export type Limit = { field: string; cap: bigint; periodSeconds: bigint; start: bigint; reference?: { field: string; used: bigint; from: ReadSource } };

export type StatusIn =
  | { state: "active"; basis: string }
  | { state: "not started"; startsAt: bigint; basis: string }
  | { state: "expired"; at: bigint; from: ReadSource | Cite; basis: string }
  | { state: "revoked"; at: bigint | null; how: string; from: Cite | ReadSource | null; atReason?: string; basis: string }
  | { state: "not determinable"; reason: string };

export type PermissionIn = {
  /** Neutral: which kind of permission this is and its id there, with the cite of the entry that set it. */
  permission: { kind: string; id: string; setBy: Cite | null };
  measure: Measure;
  limits: Limit[];
  /** The permission's end as stated (null: none stated). */
  end: bigint | null;
  status: StatusIn;
  uses: Use[];
  returns?: Return[];
  asOf: AsOfIn;
};

const s = (x: bigint) => x.toString();
const asOfOut = (a: AsOfIn): AsOf => ({ block: s(a.block), time: s(a.time), timeUtc: utcOf(a.time) });
const valueOf = (m: Measure, q: bigint): Record<string, unknown> =>
  m.unit === "token" ? amountOf(m.chainId, m.token, q) : { count: s(q), of: m.unit === "count" ? m.of : null };
const timeOut = (t: bigint | null) => (t === null ? { time: null, utc: null } : { time: s(t), utc: utcOf(t) });

export const REMAINING_ENDED = "0: the permission has ended (expired or revoked); nothing more may be used under it";
export const REMAINING_ONE_TIME = "cap − used within the single window (periodDuration 0: one window from start to the end)";
export const REMAINING_PERIODIC = "cap − used in the current period (the period containing the as-of time)";
export const REMAINING_NOT_STARTED = "cap: the window has not started at the as-of time, so nothing has been used in it";
export const USED_BASIS = "the sum of the uses citing this permission whose chain time is inside the window, up to the as-of block";

export const USED_LESS_RETURNED_BASIS = `${USED_BASIS}; less what was given back of those uses`;
const NOT_DETERMINED = "not determinable";
export const RETURN_NOT_NAMED = "an entry that gives back what was set aside under this permission does not name this permission, so how much of it is this permission's is not known";
export const RETURN_OVER = "more was given back than the record shows set aside under this permission, so what was used of it is not known";
export const RETURN_MIXED = "what was given back can be of uses inside this window or outside it, and the entry does not say which";
export const RETURN_COUNT_DIFFERS = "something was given back under this permission, and our sum after it differs from the contract's own count (reference)";
export const REMAINING_USED_UNKNOWN = "what was used can't be determined, so what remains can't be either";

type Window = { kind: "one-time" | "periodic" | "whole life (ended)"; from: bigint; to: bigint | null; periodSeconds: bigint };

/** The window a limit counts uses in, at the as-of time; for an ended permission, its whole life [start, end). */
function windowOf(l: Limit, ended: bigint | null, asOf: bigint, end: bigint | null): Window {
  if (ended !== null) return { kind: "whole life (ended)", from: l.start, to: ended, periodSeconds: l.periodSeconds };
  if (l.periodSeconds === 0n || asOf < l.start) return { kind: l.periodSeconds === 0n ? "one-time" : "periodic", from: l.start, to: l.periodSeconds === 0n ? end : l.start + l.periodSeconds, periodSeconds: l.periodSeconds };
  const k = (asOf - l.start) / l.periodSeconds;
  const from = l.start + k * l.periodSeconds;
  const to = from + l.periodSeconds;
  return { kind: "periodic", from, to: end !== null && end < to ? end : to, periodSeconds: l.periodSeconds };
}

const inside = (w: Window, t: bigint, asOf: bigint) => t >= w.from && (w.to === null || t < w.to) && t <= asOf;

/** What was given back of the uses counted in one window, or why that can't be told. counted: whether a use is in the window's sum. */
function returnedIn(p: PermissionIn, l: Limit, w: Window, counted: (u: Use) => boolean): { quantity: bigint; from: Return[]; touched: boolean; unknown: string | null } {
  const sum = (us: Use[]) => us.reduce((a, u) => a + u.quantity, 0n);
  const out = { quantity: 0n, from: [] as Return[], touched: false, unknown: null as string | null };
  for (const r of p.returns ?? []) {
    if (r.quantity === 0n) continue;
    const here = r.from.filter(counted);
    // A periodic window is not touched by what was given back in another period, of another period's uses.
    if (here.length === 0 && w.kind === "periodic" && !inside(w, r.time, p.asOf.time)) continue;
    if (!r.named) {
      if (here.length) out.unknown ??= RETURN_NOT_NAMED;
      continue;
    }
    out.touched = true;
    const all = sum(r.from);
    if (r.quantity > all) out.unknown ??= RETURN_OVER;
    else if (here.length) {
      if (r.quantity !== all && here.length !== r.from.length) out.unknown ??= RETURN_MIXED;
      else out.quantity += r.quantity === all ? sum(here) : r.quantity;
      out.from.push(r);
    }
  }
  return out;
}

/** A permission's exposure: used, status and remaining, each with its basis and cite; one entry per limit beside them. */
export function permissionExposure(p: PermissionIn) {
  const asOf = asOfOut(p.asOf);
  const st = p.status;
  const status: Record<string, unknown> =
    st.state === "active"
      ? { state: "active", asOf, basis: st.basis }
      : st.state === "not started"
        ? { state: "not started", startsAt: timeOut(st.startsAt), asOf, basis: st.basis }
        : st.state === "expired"
          ? { state: "expired", at: timeOut(st.at), from: st.from, basis: st.basis }
          : st.state === "revoked"
            ? { state: "revoked", at: timeOut(st.at), how: st.how, from: st.from, ...(st.atReason ? { atReason: st.atReason } : {}), basis: st.basis }
            : { state: "not determinable", reason: st.reason, asOf };
  const ended = st.state === "expired" ? st.at : st.state === "revoked" ? (st.at ?? p.asOf.time) : null;

  const limits = p.limits.map((l) => {
    const w = windowOf(l, ended, p.asOf.time, p.end);
    const uses = p.uses.filter((u) => inside(w, u.time, p.asOf.time) && BigInt(u.cite.block) <= p.asOf.block);
    const back = returnedIn(p, l, w, (u) => uses.includes(u));
    const used = uses.reduce((a, u) => a + u.quantity, 0n) - back.quantity;
    // The issuer's counter is of one window: an ended periodic permission's whole life is not that window.
    const comparable = l.reference !== undefined && (ended === null || l.periodSeconds === 0n);
    const unknown = back.unknown ?? (back.touched && comparable && l.reference!.used !== used ? RETURN_COUNT_DIFFERS : null);
    const left = l.cap > used ? l.cap - used : 0n;
    const remaining: bigint | null =
      st.state === "not determinable" ? null : ended !== null ? 0n : st.state === "not started" ? l.cap : unknown !== null ? null : left;
    const basis =
      st.state === "not determinable" ? st.reason : ended !== null ? REMAINING_ENDED : st.state === "not started" ? REMAINING_NOT_STARTED : unknown !== null ? REMAINING_USED_UNKNOWN : l.periodSeconds === 0n ? REMAINING_ONE_TIME : REMAINING_PERIODIC;
    return {
      field: l.field,
      cap: valueOf(p.measure, l.cap),
      window: { kind: w.kind, periodSeconds: s(w.periodSeconds), from: timeOut(w.from), to: timeOut(w.to) },
      used: {
        ...(unknown === null ? valueOf(p.measure, used) : { status: NOT_DETERMINED, reason: unknown }),
        uses: uses.map((u) => ({ ...valueOf(p.measure, u.quantity), source: u.source, cite: u.cite, ...(u.alsoRecordedAs ? { alsoRecordedAs: u.alsoRecordedAs } : {}) })),
        ...(back.from.length ? { returned: back.from.map((r) => ({ ...valueOf(p.measure, r.quantity), source: r.source, cite: r.cite })) } : {}),
        basis: back.from.length ? USED_LESS_RETURNED_BASIS : USED_BASIS,
      },
      remaining: { ...(remaining !== null ? valueOf(p.measure, remaining) : st.state === "not determinable" ? { status: "not read" } : { status: NOT_DETERMINED, reason: basis }), asOf, basis },
      // The issuer's own counter at the as-of block, beside ours, never instead of it.
      ...(l.reference
        ? {
            reference: {
              field: l.reference.field,
              used: valueOf(p.measure, l.reference.used),
              agreesWithUsed: back.unknown !== null ? null : l.reference.used === used,
              from: l.reference.from,
              note: "the issuer's own used-counter at the as-of block, served as a check on used; its remaining is not served, since the issuer does not reduce it for the permission's end or revocation",
            },
          }
        : {}),
      _remaining: remaining,
    };
  });
  // The binding limit: the least remaining (the first on a tie). Its used and remaining are the permission's. A limit
  // whose remaining can't be determined may be the least, so it is the one given.
  const bind = limits.find((l) => (l.remaining as { status?: string }).status === NOT_DETERMINED) ?? limits.reduce<(typeof limits)[number] | null>((m, x) => (m === null || (x._remaining !== null && (m._remaining === null || x._remaining < m._remaining)) ? x : m), null);
  return {
    permission: p.permission,
    measure: p.measure.unit === "token" ? { unit: "token", token: p.measure.token === null ? null : getAddress(p.measure.token) } : p.measure,
    status,
    used: bind ? { ...bind.used, window: bind.window, limit: bind.field } : null,
    remaining: bind ? { ...bind.remaining, limit: bind.field } : { status: "not stated", reason: "the permission states no limit", asOf },
    limits: limits.map(({ _remaining, ...l }) => l),
  };
}

export type PermissionExposure = ReturnType<typeof permissionExposure>;

// ── NablaZ grant (a GRANT_SET on a CAM V4/V5 mandate) ───────────────

export type GrantAllowanceView = {
  allowance: { tokenAddress: Address; periodAmount: bigint; periodDuration: number | bigint; startTime: bigint | number; perTx: bigint; secondWindow: { periodAmount: bigint; periodDuration: number | bigint } };
  spent: bigint;
  secondSpent: bigint;
  remaining: bigint;
};
export type GrantAtAsOf = { expiry: bigint | number; revoked: boolean; killed: boolean; policyHash: Hex; allowances: readonly GrantAllowanceView[] };
type RecordRow = Record<string, any>;

const lc = (a: unknown) => String(a).toLowerCase();
const citeOf = (r: RecordRow): Cite => ({ chainId: Number(r.chainId), block: String(r.blockNumber), tx: r.txHash as Hex, logIndex: Number(r.logIndex) });

const byLog = (p: RecordRow, q: RecordRow) => (BigInt(p.blockNumber) === BigInt(q.blockNumber) ? Number(p.logIndex) - Number(q.logIndex) : BigInt(p.blockNumber) < BigInt(q.blockNumber) ? -1 : 1);

export const USE_KINDS = ["PAY", "PAY_AUTHORIZED"] as const;

/**
 * The uses in a grant's PAY and PAY_AUTHORIZED entries, each payment once. A PAY that cites a PAY_AUTHORIZED before it
 * (by record, subject and seq) is paid out of the amount that entry set aside, which is already counted: it is named
 * on that use and adds nothing, while what cites the entry fits in its amount. One that does not fit counts in full.
 * Only the citation joins two entries, never a like amount, time or party: without one both count, so used can be too
 * high and never too low, and the issuer's own counter (reference.agreesWithUsed) shows the difference.
 */
function usesOf(rows: RecordRow[]): Use[] {
  const setAside = new Map<string, { use: Use; left: bigint }>();
  const same = new Set<RecordRow>();
  const uses = new Map(rows.map((r): [RecordRow, Use] => [r, { quantity: BigInt(r.amount), time: BigInt(r.blockTimestamp), cite: citeOf(r), source: `record entry ${r.kindName}` }]));
  for (const r of [...rows].sort(byLog)) {
    const use = uses.get(r)!;
    if (r.kindName === "PAY_AUTHORIZED") setAside.set(`${lc(r.emitter)}:${lc(r.subject)}:${r.seq}`, { use, left: use.quantity });
    else if (r.citesRecord) {
      const from = setAside.get(`${lc(r.citesRecord)}:${lc(r.citesSubject)}:${r.citesSeq}`);
      if (!from || use.quantity > from.left) continue;
      from.left -= use.quantity;
      (from.use.alsoRecordedAs ??= []).push({ source: use.source, cite: use.cite });
      same.add(r);
    }
  }
  return rows.filter((r) => !same.has(r)).map((r) => uses.get(r)!);
}

const ZERO_WORD = `0x${"0".repeat(64)}`;

/**
 * What went back to the account from the vaults a grant set money aside in: its VAULT_SWEPT entries. The entry names the
 * grant in writerAuth, as a PAY does, and carries no policyHash. A sweep empties the vault, so it can only hold what was
 * set aside there since the sweep before it. `rows`: the account's own entries in this token; `uses`: those counted.
 */
function returnsOf(rows: RecordRow[], grantId: Hex, uses: Use[]): Return[] {
  const at = (c: Cite) => `${c.block}:${c.logIndex}`;
  const counted = new Map(uses.map((u) => [at(u.cite), u]));
  const since = new Map<string, Use[]>();
  const out: Return[] = [];
  const inOrder = rows.filter((r) => r.kindName === "VAULT_SWEPT" || (r.kindName === "PAY_AUTHORIZED" && lc(r.writerAuth) === lc(grantId))).sort(byLog);
  for (const r of inOrder) {
    const cite = citeOf(r);
    const entry = { quantity: BigInt(r.amount), time: BigInt(r.blockTimestamp), cite, source: `record entry ${r.kindName}` };
    if (r.kindName === "PAY_AUTHORIZED") {
      // The vault's address, in the low 20 bytes of counterpartyAuth.
      const vault = `0x${lc(r.counterpartyAuth ?? ZERO_WORD).slice(-40)}`;
      since.set(vault, [...(since.get(vault) ?? []), counted.get(at(cite)) ?? entry]);
      continue;
    }
    const vault = lc(r.counterparty);
    const named = lc(r.writerAuth) === lc(grantId);
    const from = since.get(vault) ?? [];
    since.delete(vault);
    if (named || from.length) out.push({ ...entry, from, named });
  }
  return out;
}

export const GRANT_ACTIVE_BASIS = "grantOf at the as-of block: neither revoked nor killed, started, and its expiry is after the as-of time";

/**
 * A NablaZ grant's exposure for one token. `grant`: grantOf(account, grantId) at the as-of block (`from`). `records`:
 * the account's record entries (uses: its own PAY and PAY_AUTHORIZED entries citing the grant id with the grant's
 * policyHash, in this token, each payment once (usesOf); what went back: its VAULT_SWEPT
 * entries (returnsOf); the revocation: its GRANT_REVOKED citing the grant id, or a KILL_SWITCH).
 */
export function nablaGrantExposure(x: {
  chainId: number;
  account: Address;
  grantId: Hex;
  setBy: Cite | null;
  token: Address;
  grant: GrantAtAsOf;
  from: ReadSource;
  records: RecordRow[];
  asOf: AsOfIn;
}) {
  const g = x.grant;
  const mine = (r: RecordRow) => lc(r.writer) === lc(x.account) && lc(r.subject) === lc(x.account) && !r.authorityIgnored && BigInt(r.blockNumber) <= x.asOf.block;
  const uses = usesOf(x.records.filter((r) => mine(r) && (USE_KINDS as readonly string[]).includes(r.kindName) && lc(r.writerAuth) === lc(x.grantId) && lc(r.policyHash) === lc(g.policyHash) && lc(r.asset) === lc(x.token)));

  const al = g.allowances.map((a, i) => ({ a, i })).filter(({ a }) => lc(a.allowance.tokenAddress) === lc(x.token));
  const limits: Limit[] = al.flatMap(({ a, i }) => [
    ...(BigInt(a.allowance.periodAmount) > 0n
      ? [{ field: `allowances[${i}]`, cap: BigInt(a.allowance.periodAmount), periodSeconds: BigInt(a.allowance.periodDuration), start: BigInt(a.allowance.startTime), reference: { field: `allowances[${i}].spent`, used: BigInt(a.spent), from: x.from } }]
      : []),
    ...(BigInt(a.allowance.secondWindow.periodAmount) > 0n
      ? [{ field: `allowances[${i}].secondWindow`, cap: BigInt(a.allowance.secondWindow.periodAmount), periodSeconds: BigInt(a.allowance.secondWindow.periodDuration), start: BigInt(a.allowance.startTime), reference: { field: `allowances[${i}].secondSpent`, used: BigInt(a.secondSpent), from: x.from } }]
      : []),
  ]);

  const expiry = BigInt(g.expiry);
  const end = expiry === 0n ? null : expiry;
  const latest = (kind: string, match: (r: RecordRow) => boolean) =>
    x.records.filter((r) => mine(r) && r.kindName === kind && match(r)).sort((p, q) => (BigInt(q.blockNumber) === BigInt(p.blockNumber) ? q.logIndex - p.logIndex : BigInt(q.blockNumber) > BigInt(p.blockNumber) ? 1 : -1))[0];
  const start = limits.length ? limits.reduce((m, l) => (l.start < m ? l.start : m), limits[0]!.start) : null;

  let status: StatusIn;
  if (g.revoked || g.killed) {
    const how = g.revoked ? "revoked (GRANT_REVOKED)" : "killed (KILL_SWITCH)";
    const e = g.revoked ? latest("GRANT_REVOKED", (r) => lc(r.writerAuth) === lc(x.grantId)) : latest("KILL_SWITCH", () => true);
    const at = e ? BigInt(e.blockTimestamp) : null;
    // Expired before it was revoked: the first end is the one that ended it.
    if (end !== null && (at === null ? end <= x.asOf.time : end <= at)) status = { state: "expired", at: end, from: x.from, basis: `grantOf.expiry; ${how} later` };
    else
      status = {
        state: "revoked",
        at,
        how,
        from: e ? citeOf(e) : x.from,
        ...(e ? {} : { atReason: `grantOf at the as-of block is ${g.revoked ? "revoked" : "killed"}; no ${g.revoked ? "GRANT_REVOKED citing this grant" : "KILL_SWITCH"} entry of the account is indexed, so its time is not read` }),
        basis: `grantOf at the as-of block: ${g.revoked ? "revoked" : "killed"}`,
      };
  } else if (end !== null && end <= x.asOf.time) status = { state: "expired", at: end, from: x.from, basis: "grantOf.expiry is at or before the as-of time" };
  else if (end === null) status = { state: "not determinable", reason: "expiry is 0 in the grant; what 0 means to the mandate is not read here" };
  else if (start !== null && x.asOf.time < start) status = { state: "not started", startsAt: start, basis: "allowance startTime is after the as-of time" };
  else status = { state: "active", basis: GRANT_ACTIVE_BASIS };

  return permissionExposure({
    permission: { kind: "nablaz-grant", id: x.grantId, setBy: x.setBy },
    measure: { unit: "token", chainId: x.chainId, token: x.token },
    limits,
    end,
    status,
    uses,
    returns: returnsOf(x.records.filter((r) => mine(r) && lc(r.asset) === lc(x.token)), x.grantId, uses),
    asOf: x.asOf,
  });
}
