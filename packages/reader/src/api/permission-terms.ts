// P4 (S257): a permission's real terms on every permission entry the reader serves: a NablaZ GRANT_SET, a Coinbase
// spend permission (and each approval or revocation of it), a MetaMask delegation. Five terms, each with where it came
// from: spendCap, perPayment, counterparty, expiry (raw, UTC, and whether the permission was in force at the read
// block, never against wall-clock time) and window. A term the reader cannot read is "not read" with the reason; a term
// the permission does not carry is "not stated" with the reason; neither is ever served as 0 or a guess.
//
// Sources:
// - GRANT_SET: the entry carries only the grant id (writerAuth) and policyHash; the terms are in the account's mandate.
//   Read at request time: dependencies() of the account and grantOf(account, grantId) on the mandate, both at the
//   entry's own block, on a canonical CAM (V4 or V5 by code hash) only, and served only when the grant read there has
//   the entry's policyHash. In force: the same reads at the read block.
// - Spend permission: the SpendPermission struct of its SpendPermissionApproved log (indexed: external_permissions.terms).
// - Delegation: its caveats, decoded by the enforcers' own layouts when it was redeemed (indexed: terms.enforcers). In
//   force: disabledDelegations(hash) on the DelegationManager at the read block, and its time and block bounds.
// Here, in src/api/: outside Ponder's build id (scripts/bid.mjs), so no index moves. Pure but for the injected reads.

import { getAddress, type Address, type Hex } from "viem";
import { decimalOf, tokenMeta } from "./read-page.ts";
import { utcOf } from "./utc.ts";
import { RPC_VAR } from "../oneliners.ts";

export const NOT_READ = "not read" as const;
export const NOT_STATED = "not stated" as const;

export type LogSource = { log: { chainId: number; block: string; tx: Hex; logIndex: number }; event: string; field: string };
export type ReadSource = { contract: Address; read: string; block: string; reproduce: string };
export type TermSource = LogSource | ReadSource;

export type NotRead = { status: typeof NOT_READ; reason: string };
export type NotStated = { status: typeof NOT_STATED; reason: string; from: TermSource };
export type ReadTerm = { status: "read"; values: Record<string, unknown>[]; from: TermSource };
export type Term = ReadTerm | NotStated | NotRead;

export type ReadBlock = { number: string; time: string | null; timeUtc: string | null };
/** Whether the permission was in force at the read block (never against wall-clock time); null with the reason when not read. */
export type InForce = { activeAtReadBlock: boolean | null; readBlock: ReadBlock | null; activeBasis: string; activeReason?: string };
export type ExpiryTerm = ({ status: "read"; value: string; utc: string | null; note?: string; from: TermSource } | NotStated | NotRead) & InForce;

export type PermissionTerms = { spendCap: Term; perPayment: Term; counterparty: Term; expiry: ExpiryTerm; window: Term };

/** The block a read is taken at: its number and, when known, its timestamp. */
export type ReadBlockIn = { number: bigint; time: bigint | null };

const lc = (a: string) => a.toLowerCase();
const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && lc(a) === lc(b);
const str = (v: unknown) => (typeof v === "bigint" ? v.toString() : String(v));
const isAddress = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

export const readBlockOut = (b: ReadBlockIn | null): ReadBlock | null =>
  b === null ? null : { number: b.number.toString(), time: b.time === null ? null : b.time.toString(), timeUtc: b.time === null ? null : utcOf(b.time) };

/** An amount in a token's smallest unit, with its decimal form when the token's decimals are known (the verified-standard list). */
export function amountOf(chainId: number, token: string | null, units: unknown): Record<string, unknown> {
  const u = str(units);
  if (token === null) return { token: null, asset: "native", units: u, amount: decimalOf(u, 18), decimals: 18, symbol: null };
  const meta = tokenMeta(chainId, token);
  return { token: getAddress(token), units: u, amount: meta.decimals === null ? null : decimalOf(u, meta.decimals), decimals: meta.decimals, symbol: meta.symbol };
}

const notRead = (reason: string): NotRead => ({ status: NOT_READ, reason });

/** Every term "not read" for one reason (the permission's terms are not readable at all). */
export function allNotRead(reason: string, readBlock: ReadBlockIn | null = null): PermissionTerms {
  return {
    spendCap: notRead(reason),
    perPayment: notRead(reason),
    counterparty: notRead(reason),
    expiry: { ...notRead(reason), activeAtReadBlock: null, readBlock: readBlockOut(readBlock), activeBasis: "not read", activeReason: reason },
    window: notRead(reason),
  };
}

/** The read-block line when the read block's time is not known. */
const NO_READ_TIME = "the read block's time is not known in this answer";

// ── NablaZ GRANT_SET ────────────────────────────────────────────────

export type GrantView = {
  expiry: bigint | number;
  revoked: boolean;
  killed: boolean;
  policyHash: Hex;
  allowances: readonly {
    allowance: {
      tokenAddress: Address;
      periodAmount: bigint;
      periodDuration: number | bigint;
      startTime: bigint | number;
      perTx: bigint;
      secondWindow: { periodAmount: bigint; periodDuration: number | bigint };
    };
  }[];
  counterparties: readonly Address[];
};

/** The chain reads a GRANT_SET's terms take, at a given block (src/api/index.ts gives the indexer's transport). */
export type GrantReads = {
  /** dependencies()[0] of the account: its mandate. */
  mandateOf: (account: Address, block: bigint) => Promise<Address | null>;
  codeHash: (address: Address, block: bigint) => Promise<Hex | null>;
  /** Code hashes of CAM V4 and V5 with code at the block. */
  canonicalMandateHashes: (block: bigint) => Promise<Hex[]>;
  grantOf: (mandate: Address, account: Address, grantId: Hex, block: bigint) => Promise<GrantView>;
};

export const GRANT_IN_FORCE_BASIS =
  "in force at the read block: the account's mandate is unchanged, grantOf there has the entry's policyHash, is neither revoked nor killed, and its expiry is after the read block's time";
export const GRANT_KEY_SUBJECT = "the subject is a key or set id; a grant's terms are read from an account's mandate only";
export const GRANT_OTHER_WRITER = "written by another writer than the account; a grant's terms are read only for the account's own GRANT_SET";
export const GRANT_AUTHORITY_IGNORED = "an authority entry after the account's hand-off to NablaRecordV3; its terms are not read as the account's";
export const GRANT_NO_NABLA = "this chain carries no NablaZ mandate to read";
export const GRANT_NOT_IN_ANSWER = "a grant's terms are not read in this answer";
/** GET /search makes at most SEARCH_PROVIDER_CALLS provider calls (S255), all for labels: none is spent on a grant's terms. */
export const GRANT_NOT_IN_SEARCH = "a search reads no grant terms (its provider calls are for labels only); GET /read/:chainId/:address or the tx door gives this grant's terms";

const why = (e: unknown) => String((e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message ?? e).split("\n")[0];

function castGrantOf(chainId: number, block: bigint, mandate: Address, account: Address, grantId: Hex) {
  return `cast call --rpc-url ${RPC_VAR[chainId] ?? '"$RPC_URL"'} --block ${block} ${mandate} "grantOf(address,bytes32)" ${account} ${grantId}`;
}

/** A GRANT_SET's terms (record_entries row): grantOf at the entry's block, in force by the same reads at the read block. */
export async function grantTerms(row: Record<string, any>, reads: GrantReads, readBlock: ReadBlockIn): Promise<PermissionTerms> {
  const nr = (reason: string) => allNotRead(reason, readBlock);
  if (row.authorityIgnored) return nr(GRANT_AUTHORITY_IGNORED);
  if (!isAddress(row.subject)) return nr(GRANT_KEY_SUBJECT);
  if (!same(row.writer, row.subject)) return nr(GRANT_OTHER_WRITER);
  const chainId = Number(row.chainId);
  const account = getAddress(row.subject);
  const grantId = row.writerAuth as Hex;
  const block = BigInt(row.blockNumber);

  let mandate: Address | null;
  try {
    mandate = await reads.mandateOf(account, block);
  } catch (e) {
    return nr(`dependencies() of ${account} at block ${block} could not be read (${why(e)})`);
  }
  if (mandate === null) return nr(`${account} has no mandate in dependencies() at block ${block}`);
  try {
    const [h, canonical] = await Promise.all([reads.codeHash(mandate, block), reads.canonicalMandateHashes(block)]);
    if (h === null || !canonical.some((c) => same(c, h))) return nr(`the mandate ${getAddress(mandate)} at block ${block} is neither CAM V4 nor CAM V5 by code hash, so its grantOf is not read`);
  } catch (e) {
    return nr(`the mandate's code at block ${block} could not be read (${why(e)})`);
  }
  let g: GrantView;
  try {
    g = await reads.grantOf(mandate, account, grantId, block);
  } catch (e) {
    return nr(`grantOf(${account}, ${grantId}) at block ${block} could not be read (${why(e)})`);
  }
  if (!same(g.policyHash, row.policyHash))
    return nr(`grantOf at block ${block} has policyHash ${g.policyHash}, not the entry's ${row.policyHash}: the grant read there is not the one this entry set`);

  const from: ReadSource = {
    contract: getAddress(mandate),
    read: `grantOf(${account}, ${grantId})`,
    block: block.toString(),
    reproduce: castGrantOf(chainId, block, getAddress(mandate), account, grantId),
  };
  const zero = (field: string) => `${field} is 0 in the grant; what 0 means to the mandate is not read here`;
  const al = g.allowances.map((a, i) => ({ a: a.allowance, i }));
  const noAllowance: NotStated = { status: NOT_STATED, reason: "the grant has no allowance", from };

  const caps = al.flatMap(({ a, i }) => [
    ...(BigInt(a.periodAmount) > 0n ? [{ ...amountOf(chainId, a.tokenAddress, a.periodAmount), field: `allowances[${i}].periodAmount` }] : []),
    ...(BigInt(a.secondWindow.periodAmount) > 0n ? [{ ...amountOf(chainId, a.tokenAddress, a.secondWindow.periodAmount), field: `allowances[${i}].secondWindow.periodAmount` }] : []),
  ]);
  const perTx = al.filter(({ a }) => BigInt(a.perTx) > 0n).map(({ a, i }) => ({ ...amountOf(chainId, a.tokenAddress, a.perTx), field: `allowances[${i}].perTx` }));
  const spendCap: Term = al.length === 0 ? noAllowance : caps.length ? { status: "read", values: caps, from } : notRead(zero("periodAmount"));
  const perPayment: Term = al.length === 0 ? noAllowance : perTx.length === al.length ? { status: "read", values: perTx, from } : notRead(zero("perTx"));
  const counterparty: Term = g.counterparties.length
    ? { status: "read", values: g.counterparties.map((c) => ({ address: getAddress(c), field: "counterparties" })), from }
    : { status: NOT_STATED, reason: "the grant's counterparties list is empty", from };
  const window: Term =
    al.length === 0
      ? noAllowance
      : {
          status: "read",
          values: al.map(({ a, i }) => ({
            token: getAddress(a.tokenAddress),
            field: `allowances[${i}]`,
            periodDuration: str(a.periodDuration),
            startTime: str(a.startTime),
            secondWindow: { periodAmount: str(a.secondWindow.periodAmount), periodDuration: str(a.secondWindow.periodDuration) },
            ...(BigInt(a.periodDuration) === 0n ? { note: "periodDuration 0: no period length is set for this allowance" } : {}),
          })),
          from,
        };

  const expiry = BigInt(g.expiry);
  const inForce = await grantInForce(reads, account, grantId, mandate, row.policyHash as Hex, readBlock);
  const exp: ExpiryTerm =
    expiry === 0n
      ? { status: NOT_STATED, reason: "expiry is 0 in the grant", from, ...inForce }
      : { status: "read", value: expiry.toString(), utc: utcOf(expiry), from, ...inForce };
  return { spendCap, perPayment, counterparty, expiry: exp, window };
}

async function grantInForce(reads: GrantReads, account: Address, grantId: Hex, mandate: Address, policyHash: Hex, rb: ReadBlockIn): Promise<InForce> {
  const base = { readBlock: readBlockOut(rb), activeBasis: GRANT_IN_FORCE_BASIS };
  const no = (activeReason: string): InForce => ({ activeAtReadBlock: false, ...base, activeReason });
  const unknown = (activeReason: string): InForce => ({ activeAtReadBlock: null, ...base, activeReason });
  if (rb.time === null) return unknown(NO_READ_TIME);
  try {
    const now = await reads.mandateOf(account, rb.number);
    if (now === null || !same(now, mandate)) return no(`the account's mandate at the read block is ${now === null ? "none" : getAddress(now)}, not ${getAddress(mandate)}`);
    const g = await reads.grantOf(mandate, account, grantId, rb.number);
    if (!same(g.policyHash, policyHash)) return no(`grantOf at the read block has policyHash ${g.policyHash}: the grant was changed after this entry`);
    if (g.revoked) return no("grantOf at the read block: revoked");
    if (g.killed) return no("grantOf at the read block: killed");
    const exp = BigInt(g.expiry);
    if (exp !== 0n && exp <= rb.time) return no(`expiry ${exp} (${utcOf(exp)}) is not after the read block's time ${rb.time} (${utcOf(rb.time)})`);
    if (exp === 0n) return unknown("expiry is 0 in the grant; what 0 means to the mandate is not read here");
    return { activeAtReadBlock: true, ...base };
  } catch (e) {
    return unknown(`the reads at block ${rb.number} could not be made (${why(e)})`);
  }
}

// ── Coinbase spend permission ───────────────────────────────────────

/** SpendPermission's end when none is set: type(uint48).max. */
const SPM_NO_END = 2n ** 48n - 1n;
export const SPM_IN_FORCE_BASIS =
  "SpendPermissionManager: in force from start to before end, unless revoked (the latest approval or revocation indexed up to the read block)";
export const SPM_NO_PER_PAYMENT = "a SpendPermission has no per-payment limit: one spend may use the whole allowance of its period";
export const SPM_COUNTERPARTY_NOTE = "the spender is the one address that may spend under the permission; where it sends the tokens is not a term of the permission";

/**
 * A spend permission's terms from its SpendPermission struct (an approval's or revocation's logged terms). `status`:
 * the permission's latest status up to the read block.
 */
export function spmTerms(chainId: number, t: Record<string, any> | null, source: LogSource, grantee: string, status: string, readBlock: ReadBlockIn | null): PermissionTerms {
  if (!t || t.allowance === null || t.allowance === undefined)
    return allNotRead(`${t?.note ?? "the SpendPermission struct is not indexed"}; a spend permission's terms are logged only in its approval`, readBlock);
  const token = isAddress(t.token) ? t.token : null;
  const start = BigInt(t.start);
  const end = BigInt(t.end);
  const base = { readBlock: readBlockOut(readBlock), activeBasis: SPM_IN_FORCE_BASIS };
  const inForce: InForce =
    readBlock === null || readBlock.time === null
      ? { activeAtReadBlock: null, ...base, activeReason: NO_READ_TIME }
      : status === "revoked"
        ? { activeAtReadBlock: false, ...base, activeReason: "revoked by the read block" }
        : readBlock.time < start
          ? { activeAtReadBlock: false, ...base, activeReason: `starts at ${start} (${utcOf(start)}), after the read block's time` }
          : readBlock.time >= end
            ? { activeAtReadBlock: false, ...base, activeReason: `ended at ${end} (${utcOf(end)}), at or before the read block's time` }
            : { activeAtReadBlock: true, ...base };
  return {
    spendCap: { status: "read", values: [{ ...amountOf(chainId, token, t.allowance), field: "allowance", per: "period" }], from: source },
    perPayment: { status: NOT_STATED, reason: SPM_NO_PER_PAYMENT, from: source },
    counterparty: { status: "read", values: [{ address: getAddress(grantee), role: "spender", field: "spender", note: SPM_COUNTERPARTY_NOTE }], from: source },
    expiry: { status: "read", value: end.toString(), utc: utcOf(end), ...(end === SPM_NO_END ? { note: "no end set (type(uint48).max)" } : {}), from: source, ...inForce },
    window: { status: "read", values: [{ periodSeconds: String(t.period), startTime: start.toString(), field: "period, start" }], from: source },
  };
}

// ── MetaMask delegation ─────────────────────────────────────────────

export const DM_IN_FORCE_BASIS =
  "DelegationManager: not disabled (disabledDelegations at the read block) and inside every TimestampEnforcer and BlockNumberEnforcer bound; calls and amounts already used are not counted";

type Caveat = { enforcer?: string; name: string | null; terms: Record<string, any> | null; termsError?: string; groups?: unknown };

/**
 * A delegation's terms from its decoded caveats. `disabled`: disabledDelegations(hash) at the read block, or an Error
 * when that read failed; undefined when it was not made. `unreadReason`: set when the delegation's terms are not read
 * at all (R11).
 */
export function delegationTerms(
  chainId: number,
  t: Record<string, any> | null,
  source: LogSource,
  disabled: boolean | Error | undefined,
  readBlock: ReadBlockIn | null,
  unreadReason?: string,
): PermissionTerms {
  if (unreadReason) return allNotRead(unreadReason, readBlock);
  const enforcers = (Array.isArray(t?.enforcers) ? t!.enforcers : []) as Caveat[];
  const caps: Record<string, unknown>[] = [];
  const pays: Record<string, unknown>[] = [];
  const parties: Record<string, unknown>[] = [];
  const windows: Record<string, unknown>[] = [];
  const unread: string[] = [];
  const pinned: string[] = [];
  let before: bigint | null = null;
  let after = 0n;
  let beforeBlock: bigint | null = null;
  let afterBlock = 0n;
  enforcers.forEach((c, i) => {
    const f = `enforcers[${i}]`;
    const x = c.terms;
    if (c.name === null) return unread.push(`${f} (${c.enforcer}) is not in the enforcer table`);
    if (c.groups !== undefined || c.name === "LogicalOrWrapperEnforcer") return unread.push(`${f} holds caveat groups (LogicalOrWrapperEnforcer); which group applies is chosen per redemption`);
    if (!x) return unread.push(`${f} (${c.name}) did not decode${c.termsError ? `: ${c.termsError}` : ""}`);
    switch (c.name) {
      case "ERC20TransferAmountEnforcer":
        caps.push({ ...amountOf(chainId, x.token, x.maxTokens), field: `${f}.maxTokens`, per: "delegation" });
        break;
      case "ERC20PeriodTransferEnforcer":
        caps.push({ ...amountOf(chainId, x.token, x.periodAmount), field: `${f}.periodAmount`, per: "period" });
        windows.push({ token: getAddress(x.token), field: f, periodDuration: x.periodDuration, startDate: x.startDate });
        break;
      case "MultiTokenPeriodEnforcer":
        (x.periods as any[]).forEach((p, j) => {
          caps.push({ ...amountOf(chainId, p.token, p.periodAmount), field: `${f}.periods[${j}].periodAmount`, per: "period" });
          windows.push({ token: getAddress(p.token), field: `${f}.periods[${j}]`, periodDuration: p.periodDuration, startDate: p.startDate });
        });
        break;
      case "NativeTokenTransferAmountEnforcer":
        caps.push({ ...amountOf(chainId, null, x.allowance), field: `${f}.allowance`, per: "delegation" });
        break;
      case "NativeTokenPeriodTransferEnforcer":
        caps.push({ ...amountOf(chainId, null, x.periodAmount), field: `${f}.periodAmount`, per: "period" });
        windows.push({ token: null, asset: "native", field: f, periodDuration: x.periodDuration, startDate: x.startDate });
        break;
      case "ERC20StreamingEnforcer":
      case "NativeTokenStreamingEnforcer": {
        const token = c.name === "ERC20StreamingEnforcer" ? x.token : null;
        caps.push({ ...amountOf(chainId, token, x.maxAmount), field: `${f}.maxAmount`, per: "delegation" });
        windows.push({ token: token ? getAddress(token) : null, field: f, streaming: { initialAmount: x.initialAmount, amountPerSecond: x.amountPerSecond }, startTime: x.startTime });
        break;
      }
      case "ExactExecutionEnforcer":
      case "ExactCalldataEnforcer":
      case "ExactExecutionBatchEnforcer":
      case "ExactCalldataBatchEnforcer": {
        const xs = (Array.isArray(x.executions) ? x.executions : [x]) as any[];
        xs.forEach((e, j) => {
          const tr = e.erc20Transfer;
          const at = Array.isArray(x.executions) ? `${f}.executions[${j}]` : f;
          if (!tr) return;
          const token = tr.token ?? null;
          pays.push(token ? { ...amountOf(chainId, token, tr.amount), field: `${at}.erc20Transfer.amount`, exact: true } : { token: null, units: String(tr.amount), amount: null, decimals: null, symbol: null, field: `${at}.erc20Transfer.amount`, exact: true, note: "the token is the call's target, which this caveat does not fix" });
          parties.push({ address: getAddress(tr.to), field: `${at}.erc20Transfer.to` });
        });
        break;
      }
      case "SpecificActionERC20TransferBatchEnforcer":
        pays.push({ ...amountOf(chainId, x.token, x.amount), field: `${f}.amount`, exact: true });
        parties.push({ address: getAddress(x.recipient), field: `${f}.recipient` });
        break;
      case "ValueLteEnforcer":
        pays.push({ ...amountOf(chainId, null, x.maxValue), field: `${f}.maxValue`, per: "call" });
        break;
      case "TimestampEnforcer": {
        const b = BigInt(x.beforeTimestamp);
        if (b !== 0n && (before === null || b < before)) before = b;
        const a = BigInt(x.afterTimestamp);
        if (a > after) after = a;
        break;
      }
      case "BlockNumberEnforcer": {
        const b = BigInt(x.beforeBlock);
        if (b !== 0n && (beforeBlock === null || b < beforeBlock)) beforeBlock = b;
        const a = BigInt(x.afterBlock);
        if (a > afterBlock) afterBlock = a;
        break;
      }
      case "AllowedCalldataEnforcer":
        pinned.push(`${f} (AllowedCalldataEnforcer, dataStart ${x.dataStart})`);
        break;
      case "ArgsEqualityCheckEnforcer":
        pinned.push(`${f} (ArgsEqualityCheckEnforcer)`);
        break;
    }
  });

  // A term no caveat states: "not read" when a caveat the reader does not read as terms could carry it, else "not stated".
  const pinnedLine = pinned.length ? `a caveat pins call bytes (${pinned.join("; ")}); the reader does not read pinned bytes as an amount or a payee` : null;
  const unreadLine = unread.length ? unread.join("; ") : null;
  const missing = (what: string, extra?: string): Term =>
    pinnedLine || unreadLine
      ? notRead([pinnedLine, unreadLine].filter(Boolean).join("; "))
      : { status: NOT_STATED, reason: `no caveat of this delegation states ${what}${extra ? `; ${extra}` : ""}`, from: source };

  const exactNote = pays.some((p) => p.exact) ? "an exact-execution caveat fixes each payment (see perPayment)" : undefined;
  const spendCap: Term = caps.length ? { status: "read", values: caps, from: source } : missing("a spend cap", exactNote);
  const perPayment: Term = pays.length ? { status: "read", values: pays, from: source } : missing("a per-payment amount");
  const counterparty: Term = parties.length ? { status: "read", values: parties, from: source } : missing("a payee");
  const window: Term = windows.length ? { status: "read", values: windows, from: source } : unreadLine ? notRead(unreadLine) : { status: NOT_STATED, reason: "no caveat of this delegation states a period", from: source };

  const base = { readBlock: readBlockOut(readBlock), activeBasis: DM_IN_FORCE_BASIS };
  const inForce: InForce = (() => {
    if (readBlock === null || readBlock.time === null) return { activeAtReadBlock: null, ...base, activeReason: NO_READ_TIME };
    if (before !== null && readBlock.time >= before) return { activeAtReadBlock: false, ...base, activeReason: `beforeTimestamp ${before} (${utcOf(before)}) is not after the read block's time` };
    if (after !== 0n && readBlock.time <= after) return { activeAtReadBlock: false, ...base, activeReason: `afterTimestamp ${after} (${utcOf(after)}) is not before the read block's time` };
    if (beforeBlock !== null && readBlock.number >= beforeBlock) return { activeAtReadBlock: false, ...base, activeReason: `beforeBlock ${beforeBlock} is not after the read block` };
    if (afterBlock !== 0n && readBlock.number <= afterBlock) return { activeAtReadBlock: false, ...base, activeReason: `afterBlock ${afterBlock} is not before the read block` };
    if (disabled === true) return { activeAtReadBlock: false, ...base, activeReason: "disabled (disabledDelegations is true at the read block)" };
    if (disabled === undefined) return { activeAtReadBlock: null, ...base, activeReason: "disabledDelegations was not read in this answer" };
    if (disabled instanceof Error) return { activeAtReadBlock: null, ...base, activeReason: `disabledDelegations at block ${readBlock.number} could not be read (${why(disabled)})` };
    if (unread.length) return { activeAtReadBlock: null, ...base, activeReason: unread.join("; ") };
    return { activeAtReadBlock: true, ...base };
  })();
  const expiry: ExpiryTerm =
    before !== null
      ? { status: "read", value: (before as bigint).toString(), utc: utcOf(before), from: source, ...inForce }
      : beforeBlock !== null
        ? { ...notRead(`the delegation ends at block ${beforeBlock} (BlockNumberEnforcer), not at a time`), ...inForce }
        : unreadLine
          ? { ...notRead(unreadLine), ...inForce }
          : { status: NOT_STATED, reason: "no caveat of this delegation states an end time", from: source, ...inForce };
  return { spendCap, perPayment, counterparty, expiry, window };
}

// ── Per-answer context ──────────────────────────────────────────────

/** What the fact builders need beside the rows to serve terms: the read block, GRANT_SET terms by row id, disabledDelegations by permission row id. */
export type TermsContext = {
  readBlock: ReadBlockIn | null;
  grantTerms: Map<string, PermissionTerms>;
  disabled: Map<string, boolean | Error>;
  /** Why a GRANT_SET without an entry in grantTerms is not read (default GRANT_NOT_IN_ANSWER). */
  grantReason?: string;
};

export const emptyTermsContext = (): TermsContext => ({ readBlock: null, grantTerms: new Map(), disabled: new Map() });
