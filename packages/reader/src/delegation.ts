// MetaMask DelegationManager v1.3.0: event decoding, delegation hash, caveat terms. Pure; no I/O.
// Layouts are read from the vendor's source at bfbdf9795a976833ed2fa000baf42fbb83958b03 (v1.3.0):
// src/interfaces/IDelegationManager.sol:14 (event), src/utils/Types.sol:24-42 (structs),
// src/libraries/EncoderLib.sol (hash), src/enforcers/<Name>.sol getTermsInfo (terms). Enforcers added or
// changed at b4b8c41fc912455a1af2300bfcd1276676b92a2e (R-S189-7) are read at that commit.

import {
  decodeAbiParameters,
  decodeEventLog,
  getAbiItem,
  toEventSelector,
  encodeAbiParameters,
  getAddress,
  hexToBigInt,
  keccak256,
  parseAbi,
  parseAbiParameters,
  size,
  slice,
  stringToHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import tableJson from "./generated/enforcers.json" with { type: "json" };
import { AUTHORIZATION_USED_TOPIC, pairTransfer } from "./derive.ts";
import type { EnforcerClass, EnforcerMode, EnforcerRow, EnforcerTable, TermsLayout } from "./enforcer-table.ts";
import type { R11Reason, R11Verdict } from "./verified-root.ts";

export const ENFORCER_TABLE = tableJson as EnforcerTable;

export const DelegationManagerAbi = parseAbi([
  "struct Caveat { address enforcer; bytes terms; bytes args; }",
  "struct Delegation { address delegate; address delegator; bytes32 authority; Caveat[] caveats; uint256 salt; bytes signature; }",
  "event RedeemedDelegation(address indexed rootDelegator, address indexed redeemer, Delegation delegation)",
]);

export const ROOT_AUTHORITY: Hex = "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
/** DelegationManager.ANY_DELEGATE (src/DelegationManager.sol:41). */
export const ANY_DELEGATE: Address = "0x0000000000000000000000000000000000000a11";

export type Caveat = { enforcer: Address; terms: Hex; args: Hex };
export type Delegation = {
  delegate: Address;
  delegator: Address;
  authority: Hex;
  caveats: readonly Caveat[];
  salt: bigint;
  signature: Hex;
};
export type Redemption = { rootDelegator: Address; redeemer: Address; delegation: Delegation };

export function decodeRedeemedDelegation(log: { topics: readonly Hex[]; data: Hex }): Redemption {
  const { args } = decodeEventLog({
    abi: DelegationManagerAbi,
    eventName: "RedeemedDelegation",
    topics: log.topics as [Hex, ...Hex[]],
    data: log.data,
  });
  return args as Redemption;
}

const DELEGATION_TYPEHASH = keccak256(
  stringToHex(
    "Delegation(address delegate,address delegator,bytes32 authority,Caveat[] caveats,uint256 salt)Caveat(address enforcer,bytes terms)",
  ),
);
const CAVEAT_TYPEHASH = keccak256(stringToHex("Caveat(address enforcer,bytes terms)"));

/** EncoderLib._getDelegationHash: signature and caveat args are not hashed. */
export function delegationHash(d: Delegation): Hex {
  const caveatHashes = d.caveats.map((c) =>
    keccak256(encodeAbiParameters(parseAbiParameters("bytes32, address, bytes32"), [CAVEAT_TYPEHASH, c.enforcer, keccak256(c.terms)])),
  );
  const caveatsHash = keccak256(caveatHashes.length === 0 ? "0x" : (`0x${caveatHashes.map((h) => h.slice(2)).join("")}` as Hex));
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, address, address, bytes32, bytes32, uint256"), [
      DELEGATION_TYPEHASH,
      d.delegate,
      d.delegator,
      d.authority,
      caveatsHash,
      d.salt,
    ]),
  );
}

/**
 * Which delegation of a chain this event carries. DelegationManager emits one RedeemedDelegation per
 * delegation in the chain, leaf first, each with the root's delegator as topic1 (src/DelegationManager.sol:298-304).
 * Root: authority = ROOT_AUTHORITY. Otherwise the authority is the hash of its parent in the chain.
 */
export function hopOf(d: Delegation): "root" | "child" {
  return d.authority.toLowerCase() === ROOT_AUTHORITY ? "root" : "child";
}

// ── Caveat terms ────────────────────────────────────────────────────

const ERC20_TRANSFER_SELECTOR = "0xa9059cbb";

const addr = (h: Hex, from: number, to: number) => getAddress(slice(h, from, to));
const uint = (h: Hex, from: number, to?: number) => hexToBigInt(slice(h, from, to));

/** An ERC-20 transfer(address,uint256) inside a call, if the calldata is one. */
function erc20TransferIn(callData: Hex): { to: Address; amount: string } | undefined {
  if (size(callData) !== 68 || slice(callData, 0, 4).toLowerCase() !== ERC20_TRANSFER_SELECTOR) return undefined;
  const [to, amount] = decodeAbiParameters(parseAbiParameters("address, uint256"), slice(callData, 4));
  return { to, amount: amount.toString() };
}

function execution(target: Address, value: bigint, callData: Hex) {
  const transfer = erc20TransferIn(callData);
  return { target, value: value.toString(), callData, ...(transfer ? { erc20Transfer: { token: target, ...transfer } } : {}) };
}

const singleExecution = (t: Hex) => execution(addr(t, 0, 20), uint(t, 20, 52), size(t) > 52 ? slice(t, 52) : "0x");
const batchExecutions = (t: Hex) =>
  decodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), t)[0].map((e) =>
    execution(e.target, e.value, e.callData),
  );

const addressList = (t: Hex) => {
  const out: Address[] = [];
  for (let i = 0; i < size(t); i += 20) out.push(addr(t, i, i + 20));
  return out;
};

/** getTermsInfo of each enforcer, by name. Amounts are decimal strings so the result is JSON. */
const TERMS: Record<string, (t: Hex) => Record<string, unknown>> = {
  AllowedCalldataEnforcer: (t) => ({ dataStart: uint(t, 0, 32).toString(), value: slice(t, 32) }),
  AllowedMethodsEnforcer: (t) => {
    const out: Hex[] = [];
    for (let i = 0; i < size(t); i += 4) out.push(slice(t, i, i + 4));
    return { methods: out };
  },
  AllowedTargetsEnforcer: (t) => ({ targets: addressList(t) }),
  ArgsEqualityCheckEnforcer: (t) => ({ expectedArgs: t }),
  BlockNumberEnforcer: (t) => ({ afterBlock: uint(t, 0, 16).toString(), beforeBlock: uint(t, 16, 32).toString() }),
  DeployedEnforcer: (t) => ({ expectedAddress: addr(t, 0, 20), salt: slice(t, 20, 52) }),
  ERC20BalanceChangeEnforcer: (t) => ({
    enforceDecrease: uint(t, 0, 1) !== 0n,
    token: addr(t, 1, 21),
    recipient: addr(t, 21, 41),
    amount: uint(t, 41, 73).toString(),
  }),
  ERC20TransferAmountEnforcer: (t) => ({ token: addr(t, 0, 20), maxTokens: uint(t, 20, 52).toString() }),
  ERC20PeriodTransferEnforcer: (t) => ({
    token: addr(t, 0, 20),
    periodAmount: uint(t, 20, 52).toString(),
    periodDuration: uint(t, 52, 84).toString(),
    startDate: uint(t, 84, 116).toString(),
  }),
  ERC20StreamingEnforcer: (t) => ({
    token: addr(t, 0, 20),
    initialAmount: uint(t, 20, 52).toString(),
    maxAmount: uint(t, 52, 84).toString(),
    amountPerSecond: uint(t, 84, 116).toString(),
    startTime: uint(t, 116, 148).toString(),
  }),
  ERC721BalanceChangeEnforcer: (t) => ({
    enforceDecrease: uint(t, 0, 1) !== 0n,
    token: addr(t, 1, 21),
    recipient: addr(t, 21, 41),
    amount: uint(t, 41, 73).toString(),
  }),
  ERC721TransferEnforcer: (t) => ({ token: addr(t, 0, 20), tokenId: uint(t, 20, 52).toString() }),
  ERC1155BalanceChangeEnforcer: (t) => ({
    enforceDecrease: uint(t, 0, 1) !== 0n,
    token: addr(t, 1, 21),
    recipient: addr(t, 21, 41),
    tokenId: uint(t, 41, 73).toString(),
    amount: uint(t, 73, 105).toString(),
  }),
  ExactCalldataBatchEnforcer: (t) => ({ executions: batchExecutions(t) }),
  ExactCalldataEnforcer: (t) => ({ callData: t, ...(erc20TransferIn(t) ? { erc20Transfer: erc20TransferIn(t) } : {}) }),
  ExactExecutionBatchEnforcer: (t) => ({ executions: batchExecutions(t) }),
  ExactExecutionEnforcer: (t) => singleExecution(t),
  IdEnforcer: (t) => ({ id: uint(t, 0, 32).toString() }),
  LimitedCallsEnforcer: (t) => ({ limit: uint(t, 0, 32).toString() }),
  MultiTokenPeriodEnforcer: (t) => {
    const periods = [];
    for (let o = 0; o < size(t); o += 116) {
      periods.push({
        token: addr(t, o, o + 20),
        periodAmount: uint(t, o + 20, o + 52).toString(),
        periodDuration: uint(t, o + 52, o + 84).toString(),
        startDate: uint(t, o + 84, o + 116).toString(),
      });
    }
    return { periods };
  },
  NativeBalanceChangeEnforcer: (t) => ({
    enforceDecrease: uint(t, 0, 1) !== 0n,
    recipient: addr(t, 1, 21),
    amount: uint(t, 21, 53).toString(),
  }),
  NativeTokenPaymentEnforcer: (t) => ({ recipient: addr(t, 0, 20), amount: uint(t, 20, 52).toString() }),
  NativeTokenPeriodTransferEnforcer: (t) => ({
    periodAmount: uint(t, 0, 32).toString(),
    periodDuration: uint(t, 32, 64).toString(),
    startDate: uint(t, 64, 96).toString(),
  }),
  NativeTokenStreamingEnforcer: (t) => ({
    initialAmount: uint(t, 0, 32).toString(),
    maxAmount: uint(t, 32, 64).toString(),
    amountPerSecond: uint(t, 64, 96).toString(),
    startTime: uint(t, 96, 128).toString(),
  }),
  NativeTokenTransferAmountEnforcer: (t) => ({ allowance: uint(t, 0, 32).toString() }),
  NonceEnforcer: (t) => ({ nonce: uint(t, 0, 32).toString() }),
  OwnershipTransferEnforcer: (t) => ({ target: addr(t, 0, 20) }),
  RedeemerEnforcer: (t) => ({ redeemers: addressList(t) }),
  // v1.3.0 layout (the superseded address); the b4b8c41f layout is in TERMS_B4B8 below.
  SpecificActionERC20TransferBatchEnforcer: (t) => {
    if (size(t) < 92) throw new Error("terms shorter than 92 bytes");
    return {
      token: addr(t, 0, 20),
      recipient: addr(t, 20, 40),
      amount: uint(t, 40, 72).toString(),
      firstTarget: addr(t, 72, 92),
      firstCalldata: size(t) > 92 ? slice(t, 92) : "0x",
    };
  },
  TimestampEnforcer: (t) => ({ afterTimestamp: uint(t, 0, 16).toString(), beforeTimestamp: uint(t, 16, 32).toString() }),
  ValueLteEnforcer: (t) => ({ maxValue: uint(t, 0, 32).toString() }),
  ERC20MultiOperationIncreaseBalanceEnforcer: (t) => ({
    token: addr(t, 0, 20),
    recipient: addr(t, 20, 40),
    minIncrease: uint(t, 40, 72).toString(),
  }),
  ERC721MultiOperationIncreaseBalanceEnforcer: (t) => ({
    token: addr(t, 0, 20),
    recipient: addr(t, 20, 40),
    minIncrease: uint(t, 40, 72).toString(),
  }),
  ERC1155MultiOperationIncreaseBalanceEnforcer: (t) => ({
    token: addr(t, 0, 20),
    recipient: addr(t, 20, 40),
    tokenId: uint(t, 40, 72).toString(),
    minIncrease: uint(t, 72, 104).toString(),
  }),
  NativeTokenMultiOperationIncreaseBalanceEnforcer: (t) => ({ recipient: addr(t, 0, 20), minIncrease: uint(t, 20, 52).toString() }),
  // A 1-byte bitmask of the revocation primitives allowed (src/enforcers/ApprovalRevocationEnforcer.sol:14-24, :318-322).
  ApprovalRevocationEnforcer: (t) => {
    if (size(t) !== 1) throw new Error("terms are not 1 byte");
    const flags = Number(uint(t, 0, 1));
    const names = ["erc20Approve0", "erc721ApproveZero", "setApprovalForAllFalse", "permit2Approve0", "permit2Lockdown", "permit2InvalidateNonces"];
    return { flags, allowed: names.filter((_, i) => (flags >> i) & 1) };
  },
};

/** Layout overrides at b4b8c41f, by name. */
const TERMS_B4B8: Record<string, (t: Hex) => Record<string, unknown>> = {
  // src/enforcers/SpecificActionERC20TransferBatchEnforcer.sol getTermsInfo at b4b8c41f: firstValue added.
  SpecificActionERC20TransferBatchEnforcer: (t) => {
    if (size(t) < 124) throw new Error("terms shorter than 124 bytes");
    return {
      token: addr(t, 0, 20),
      recipient: addr(t, 20, 40),
      amount: uint(t, 40, 72).toString(),
      firstTarget: addr(t, 72, 92),
      firstValue: uint(t, 92, 124).toString(),
      firstCalldata: size(t) > 124 ? slice(t, 124) : "0x",
    };
  },
};

const termsDecoder = (name: string, layout: TermsLayout) => (layout === "b4b8c41f" && TERMS_B4B8[name]) || TERMS[name]!;

/** LogicalOrWrapperEnforcer terms: CaveatGroup[] (src/enforcers/LogicalOrWrapperEnforcer.sol:61, decode :251). */
export function decodeCaveatGroups(terms: Hex): Caveat[][] {
  const [groups] = decodeAbiParameters(
    parseAbiParameters("((address enforcer, bytes terms, bytes args)[] caveats)[]"),
    terms,
  );
  return groups.map((g) => g.caveats.map((c) => ({ enforcer: c.enforcer, terms: c.terms, args: c.args })));
}

export type DecodedCaveat = {
  enforcer: Address;
  /** Null: the address is not in the pinned table. */
  name: string | null;
  /** Set on the superseded row (R-S189-7). */
  superseded?: string;
  class: EnforcerClass | null;
  mode: EnforcerMode;
  terms: Record<string, unknown> | null;
  /** Set when the terms do not decode by the enforcer's own layout. */
  termsError?: string;
  /** LogicalOrWrapper only. */
  groups?: DecodedCaveat[][];
};

/** The table rows for an address (one, or two for a balance-change enforcer). */
export function rowsFor(enforcer: Address, table: EnforcerTable = ENFORCER_TABLE): EnforcerRow[] {
  const a = enforcer.toLowerCase();
  return table.rows.filter((r) => r.address.toLowerCase() === a);
}

/** Name, class (by mode where the class depends on it) and decoded terms of one caveat. */
export function decodeCaveat(c: Caveat, table: EnforcerTable = ENFORCER_TABLE): DecodedCaveat {
  const rows = rowsFor(c.enforcer, table);
  const base = { enforcer: getAddress(c.enforcer) };
  if (rows.length === 0) return { ...base, name: null, class: null, mode: null, terms: null };
  const name = rows[0]!.name;
  const tag = rows[0]!.superseded ? { superseded: rows[0]!.superseded } : {};
  if (name === "LogicalOrWrapperEnforcer") {
    try {
      const groups = decodeCaveatGroups(c.terms).map((g) => g.map((x) => decodeCaveat(x, table)));
      return { ...base, name, class: "wrapper", mode: null, terms: { groups: groups.length }, groups };
    } catch (e) {
      return { ...base, name, class: "wrapper", mode: null, terms: null, termsError: (e as Error).message };
    }
  }
  let terms: Record<string, unknown>;
  try {
    terms = termsDecoder(name, rows[0]!.layout)(c.terms);
  } catch (e) {
    // A class decided by mode cannot be decided without the terms.
    const fixed = rows.length === 1 ? rows[0]! : null;
    return { ...base, name, ...tag, class: fixed?.class ?? null, mode: null, terms: null, termsError: (e as Error).message };
  }
  if (rows.length === 1) return { ...base, name, ...tag, class: rows[0]!.class, mode: null, terms };
  const mode: EnforcerMode = terms.enforceDecrease ? "decrease" : "increase";
  const row = rows.find((r) => r.mode === mode)!;
  return { ...base, name, ...tag, class: row.class, mode, terms };
}

export function amountBasisOf(name: string, mode: EnforcerMode, table: EnforcerTable = ENFORCER_TABLE) {
  return table.rows.find((r) => r.name === name && r.mode === mode)?.amountBasis;
}

export function isSingleUse(name: string, table: EnforcerTable = ENFORCER_TABLE): boolean {
  return table.rows.some((r) => r.name === name && r.singleUse === true);
}

// ── Payments in the same transaction (R-S189-5) ─────────────────────

export const TRANSFER_TOPIC: Hex = keccak256(stringToHex("Transfer(address,address,uint256)"));

export type ReceiptLogLike = { address: Address; topics: readonly Hex[]; data: Hex; logIndex: number };

/**
 * ERC-20 Transfer logs in a receipt whose `from` is one of `froms`. ERC-721 Transfer shares topic0 but
 * indexes the token id as a fourth topic, so only three-topic logs count.
 */
export function erc20TransfersFrom(logs: readonly ReceiptLogLike[], froms: readonly Address[]) {
  const set = new Set(froms.map((f) => f.toLowerCase()));
  return logs
    // S252 R9: an ERC-20 Transfer log carries its amount as one 32-byte word; any other data is not a payment fact.
    .filter((l) => l.topics.length === 3 && l.topics[0] === TRANSFER_TOPIC && l.data.length === 66)
    .map((l) => ({
      token: getAddress(l.address),
      from: getAddress(slice(l.topics[1]!, 12)),
      to: getAddress(slice(l.topics[2]!, 12)),
      amount: hexToBigInt(l.data),
      logIndex: l.logIndex,
    }))
    .filter((t) => set.has(t.from.toLowerCase()));
}

/** RedeemedDelegation's topic0. */
export const REDEEMED_DELEGATION_TOPIC: Hex = toEventSelector(getAbiItem({ abi: DelegationManagerAbi, name: "RedeemedDelegation" }));

/**
 * S251: the log-index window of one run of RedeemedDelegation events. S252 (nablaz-protocol #393 §1.4 B; vendor
 * v1.3.0 DelegationManager.sol:229-308): one redeemDelegations call runs every batch's execution and then emits every
 * batch's RedeemedDelegation events, one per hop, back to back; nothing in the logs marks where a batch ends. So a run
 * of events is one call (or a nested call whose events sit next to its caller's), and its executions lie after the
 * previous run's last event (from the same manager) and before its first. Two runs in one tx can be two calls or a
 * nested one (tx 0x0101a20d… logs Transfer@6, RedeemedDelegation@8, Transfer@9, RedeemedDelegation@10); the logs do
 * not say which, so assignBatchTransfers credits nothing there. Returns [after, before): after < logIndex < before.
 */
export function redemptionWindow(logs: readonly ReceiptLogLike[], manager: Address, logIndex: number): { after: number; before: number } {
  const isRd = (l: ReceiptLogLike) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && l.address.toLowerCase() === manager.toLowerCase();
  const sorted = [...logs].sort((a, b) => a.logIndex - b.logIndex);
  let i = sorted.findIndex((l) => l.logIndex === logIndex);
  if (i < 0) throw new Error(`log ${logIndex} is not in the receipt`);
  while (i > 0 && isRd(sorted[i - 1]!)) i--; // the first RedeemedDelegation of this batch
  const before = sorted[i]!.logIndex;
  let after = -1;
  for (let j = i - 1; j >= 0; j--) if (isRd(sorted[j]!)) { after = sorted[j]!.logIndex; break; }
  return { after, before };
}

/** The ERC-20 Transfers from `froms` inside one redemption's window (redemptionWindow). */
export function redemptionTransfersFrom(logs: readonly ReceiptLogLike[], manager: Address, logIndex: number, froms: readonly Address[]) {
  const w = redemptionWindow(logs, manager, logIndex);
  return erc20TransfersFrom(logs, froms).filter((t) => t.logIndex > w.after && t.logIndex < w.before);
}

// ── Which redemption made a Transfer (S251 A1) ──────────────────────

export type BatchTransfer = ReturnType<typeof erc20TransfersFrom>[number];

export type MatchEvidence = {
  /** S252 R6: whether a token is on the verified-standard list at the Transfer's block (src/standard-tokens.ts). None
   *  given: no token is, so nothing is excluded or named. */
  standard?: (token: Address) => boolean;
  /** S252 R8: the caveats link by link (the same caveats as the flat list); none given: one link. */
  links?: readonly (readonly Caveat[])[];
};

/** S252 R8: the stateful enforcers whose state one link's repeated caveats share: their amount caps prove nothing there. */
function repeatedState(link: readonly Caveat[], table: EnforcerTable, token: Address): Set<string> {
  const out = new Set<string>();
  const decoded = link.map((c) => decodeCaveat(c, table));
  for (const name of ["ERC20PeriodTransferEnforcer", "ERC20StreamingEnforcer"])
    if (decoded.filter((d) => d.name === name).length > 1) out.add(name); // state keyed by delegation hash alone
  // MultiTokenPeriod keys its state by (manager, token, delegation hash, index): two caveats with this token at one index.
  const seen = new Set<number>();
  for (const d of decoded.filter((x) => x.name === "MultiTokenPeriodEnforcer" && x.terms)) {
    const periods = d.terms!.periods as { token: string }[];
    for (let i = 0; i < periods.length; i++) {
      if (periods[i]!.token.toLowerCase() !== token.toLowerCase()) continue;
      if (seen.has(i)) out.add("MultiTokenPeriodEnforcer");
      seen.add(i);
    }
  }
  return out;
}

/**
 * What a delegation chain's caveats (every link's, each hooking the one execution) say about one ERC-20 Transfer from
 * its root delegator: S251 A1 exclusion rules R1-R3, R2 checked against the protocol-side table (S252), and the S252
 * re-check rules R6 and R8. A Transfer can be caused by a call that is not an ERC-20 transfer on its token (a router
 * pulling it with transferFrom), so only a term that makes the chain's one call an ERC-20 transfer can rule a Transfer
 * out.
 * R6: everything here rests on the token's Transfer log being exact, so a Transfer of a token not on the
 * verified-standard list (`evidence.standard`) is "possible": never excluded, never named. And an exclusion that rests
 * on a call to another contract (a cap on another token, a pinned transfer on another token) needs that contract on
 * the list too: a lookalike's `transfer` can move the root's tokens by its side effects.
 * - "excluded" (the caveats provably prevent it):
 *   - ExactExecution whose call is an ERC-20 transfer not naming (token, to, amount); ExactExecutionBatch whose every
 *     listed call is an ERC-20 transfer and none names it;
 *   - ExactCalldata whose calldata is an ERC-20 transfer not naming (to, amount), only where an AllowedTargets of
 *     exactly one address fixes its target to the Transfer's token itself (S252, CTO). On its own ExactCalldata drops
 *     the target (protocol-side table row 15; fork: transfer(payee, 1.00) bytes sent to a lookalike moved 5.00), and
 *     ExactCalldataBatch never compares targets (row 14): neither rules anything out;
 *   - ERC20TransferAmount, ERC20PeriodTransfer, ERC20Streaming (each: single call, target == its token, the transfer
 *     selector, amount at most its cap): another token, or an amount above maxTokens, periodAmount or maxAmount. R8:
 *     with a PeriodTransfer or Streaming caveat twice on one link, that link's cap of that enforcer proves nothing;
 *   - MultiTokenPeriod with no native entry (single call, an ERC-20 transfer on a listed token): a token it does not
 *     list, or an amount above the sum of the periodAmounts listed for it (protocol-side table row 21). A native
 *     entry lets the call be a value send to any address, which proves nothing. R8: two of its caveats on one link
 *     with this token at one index share one budget, so the amount proves nothing there.
 *   AllowedTargets alone, and an exact-call term whose call is not an ERC-20 transfer, rule nothing out (R1).
 * - "identified" (a positive fit): an exact-call term names this transfer: token, recipient and amount. ExactExecution
 *   and ExactExecutionBatch enforce the target, so their listed token is the token; ExactCalldata names it only when
 *   an AllowedTargets of exactly that one token fixes the target; ExactCalldataBatch never (S251 A1 case 2).
 * - "possible": neither.
 * Caveats inside a LogicalOrWrapper are not read here: the redeemer picks the group, so they prove nothing.
 */
export function transferMatch(
  caveats: readonly Caveat[],
  t: { token: Address; to: Address; amount: bigint },
  table: EnforcerTable = ENFORCER_TABLE,
  evidence: MatchEvidence = {},
): "identified" | "excluded" | "possible" {
  const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
  const standard = evidence.standard ?? (() => false);
  // R6: the Transfer's own token first; a call to another token proves something only if that token is listed too.
  if (!standard(t.token)) return "possible";
  const otherStandard = (token: unknown) => typeof token === "string" && (same(token, t.token) || standard(token as Address));
  const fitsCall = (x: { to: string; amount: string }) => same(x.to, t.to) && BigInt(x.amount) === t.amount;
  const fits = (x: { token?: string; to: string; amount: string }) => same(x.token, t.token) && fitsCall(x);
  const above = (cap: unknown) => t.amount > BigInt(String(cap));
  const links = evidence.links ?? [caveats];
  // The single call's target, where an AllowedTargets of exactly one address fixes it (any link: all hook one call).
  const pinned = caveats.map((c) => decodeCaveat(c, table)).find((d) => d.name === "AllowedTargetsEnforcer" && (d.terms?.targets as string[] | undefined)?.length === 1)?.terms!
    .targets as string[] | undefined;
  type Listed = { erc20Transfer?: { token?: string; to: string; amount: string } };
  let identified = false;
  for (const link of links) {
    const repeated = repeatedState(link, table, t.token);
    for (const d of link.map((c) => decodeCaveat(c, table))) {
      const terms = d.terms as Record<string, any> | null;
      if (!terms || !d.name) continue;
      switch (d.name) {
        case "ExactExecutionEnforcer": {
          const x = terms.erc20Transfer as { token: string; to: string; amount: string } | undefined;
          if (!x) break; // R1: a call that is not an ERC-20 transfer can still move the token
          if (fits(x)) identified = true;
          else if (otherStandard(x.token)) return "excluded";
          break;
        }
        case "ExactCalldataEnforcer": {
          // S252: only an AllowedTargets of exactly the Transfer's token fixes the target; otherwise the bytes can go
          // to any contract (a lookalike can move the token), so they prove nothing.
          const x = terms.erc20Transfer as { to: string; amount: string } | undefined;
          if (!x || !pinned || !same(pinned[0], t.token)) break;
          if (!fitsCall(x)) return "excluded";
          identified = true;
          break;
        }
        case "ExactExecutionBatchEnforcer": {
          const xs = terms.executions as Listed[];
          if (xs.some((e) => e.erc20Transfer && fits(e.erc20Transfer))) identified = true;
          else if (xs.every((e) => e.erc20Transfer && otherStandard(e.erc20Transfer.token))) return "excluded";
          break;
        }
        case "ERC20TransferAmountEnforcer":
          if (!same(terms.token, t.token) ? otherStandard(terms.token) : above(terms.maxTokens)) return "excluded";
          break;
        case "ERC20PeriodTransferEnforcer":
          if (!same(terms.token, t.token) ? otherStandard(terms.token) : !repeated.has(d.name) && above(terms.periodAmount)) return "excluded";
          break;
        case "ERC20StreamingEnforcer":
          if (!same(terms.token, t.token) ? otherStandard(terms.token) : !repeated.has(d.name) && above(terms.maxAmount)) return "excluded";
          break;
        case "MultiTokenPeriodEnforcer": {
          const periods = terms.periods as { token: string; periodAmount: string }[];
          if (periods.some((p) => BigInt(p.token) === 0n)) break; // a native entry: the call may be a value send to anything
          if (!periods.every((p) => otherStandard(p.token))) break; // the redeemer picks the entry: a lookalike may be one
          const mine = periods.filter((p) => same(p.token, t.token));
          if (mine.length === 0) return "excluded";
          if (!repeated.has(d.name) && above(mine.reduce((sum, p) => sum + BigInt(p.periodAmount), 0n))) return "excluded";
          break;
        }
      }
    }
  }
  return identified ? "identified" : "possible";
}

export type TransferAssignment = {
  transfer: BatchTransfer;
  /** The RedeemedDelegation log the Transfer is stored against; null when ambiguous. */
  redemptionLogIndex: number | null;
  /** S251 A1 exclusion rules (R3): "terms": the one chain its terms do not rule out, and its terms name it;
   *  "possible": the one chain left, whose terms do not name it (stored against it, with no permission);
   *  "ambiguous": two or more chains left, or none;
   *  "unverified-root" (R11, S253): a redemption of the batch by its sender failed the verified-account rule, so
   *  nothing of that sender is paired with any redemption. */
  assignment: "terms" | "possible" | "ambiguous" | "unverified-root";
  /** The RedeemedDelegation logs that could have made it (the sender's redemptions in the batch, minus excluded). */
  candidates: number[];
  /** R15 (#65 second re-check): on a "possible" assignment whose one chain's terms name the Transfer exactly (token,
   *  recipient, amount; for a token off the list, as if it were on it), why that is not "terms": attribution is
   *  unproven, not unnamed. Null otherwise. */
  unprovenBasis: UnprovenBasis | null;
  /** R11 (S253): on an "unverified-root" assignment, why the sender's redemption failed the rule. Null otherwise. */
  rootCheck: R11Reason | null;
  /** S254 relay 4, item 6: the Transfer is paired with an EIP-3009 AuthorizationUsed (R12) or is a self-transfer
   *  (R14). Such a Transfer never sets hadTransfer or possiblyMoved, whatever its assignment. */
  noMovementFlag: boolean;
};

/** R15: why an exact match is not "terms": the token is off the verified-standard list at the block (R6), the amount is
 *  zero (R9), an AuthorizationUsed is paired with the Transfer (R12), or it is a self-transfer (R14). */
export type UnprovenBasis = "unverified-token" | "zero-amount" | "eip3009" | "self-transfer";

/**
 * A redemption's flags from the assignments stored against it (src/external.ts). S251 A1 R5: hadTransfer only from a
 * "terms" assignment. R15: possiblyMoved from a "possible" one of a non-zero amount; a zero amount never sets it.
 * S254 relay 4, item 6: a Transfer paired with an AuthorizationUsed (R12) or a self-transfer (R14) sets neither.
 */
export function redemptionFlags(mine: readonly Pick<TransferAssignment, "assignment" | "transfer" | "noMovementFlag">[]) {
  const moving = mine.filter((a) => !a.noMovementFlag);
  return {
    hadTransfer: moving.some((a) => a.assignment === "terms"),
    possiblyMoved: moving.some((a) => a.assignment === "possible" && a.transfer.amount > 0n),
  };
}

/**
 * S251 A1: every ERC-20 Transfer from a root delegator inside one batch's window (redemptionWindow), each assigned to
 * one redemption of that batch, or marked ambiguous. A batch is the run of RedeemedDelegation events that share a
 * window; a redemption is one delegation chain of it (redemptionChains, case 3), named by its root link's log.
 * A Transfer's candidates are the batch's chains whose root delegator sent it, less those whose terms (every link's
 * caveats) exclude it.
 * S251 A1 exclusion rules (R3): exactly one chain left whose terms name it: that one, "terms". Exactly one left whose
 * terms do not name it: that one, "possible" (no permission). Two or more left, or every one ruled out: "ambiguous",
 * no redemption, and so no permission, is guessed. Last (case 1), a chain credited with more Transfers than its
 * exact-call terms list has each of them made ambiguous (withinExactCalls), save one the counted match keeps (R16).
 * S252 fallbacks, where the logs cannot place a Transfer in one call (nablaz-protocol #393 §1.4, facts 2-3 and B):
 * - the tx holds more than one run of RedeemedDelegation from this manager: two calls, or a nested one whose
 *   executions straddle the inner events. The batch is then every run of the tx, its window everything before the
 *   last event, and every Transfer is ambiguous with its sender's chains in the tx;
 * - a run's redeemer is a Transfer's sender: a self-authorized batch (empty context) in the same call runs on it with
 *   no hooks (DelegationManager.sol:230-232), so its Transfers are ambiguous.
 * In both, nothing is "terms" or "possible".
 * R18: a Transfer to the zero address is tokens destroyed (WETH withdrawn, a bridged token sent back), not a payment: it
 * is in no assignment. It still counts in every check before that, so leaving it out only lowers. One from the zero
 * address (a deposit) is no root's, so it was never read.
 */
export type AssignEvidence = {
  /** S252 R6: see MatchEvidence.standard. None given: no token is on the list. */
  standard?: (token: Address) => boolean;
  /** S252 R7: the transaction's sender (tx.from). */
  txFrom?: Address | null;
  /** R11 (S253): the verified-account verdict for a root delegator (src/verified-root.ts verifyRoots). The indexer
   *  always gives it; none given, roots are not judged here (the pure A1 tests). */
  rootCheck?: (root: Address) => R11Verdict;
  /** S254 relay 4, item 6: the list as R6 alone gives it, before R13 takes off a token whose proxy emitted Upgraded in
   *  the block (src/standard-tokens.ts). Given, a Transfer's assignment is never above the one this list gives: a
   *  token R13 takes off can only lower a row (a chain it excluded stays excluded, or the row becomes ambiguous). */
  standardBeforeR13?: (token: Address) => boolean;
  /** R16, R17: the call list each redemption ran and whether the receipt's logs are all there, for the whole
   *  transaction (src/counted-match.ts wholeTxEvidence). None given: the capacity check alone. */
  whole?: { callLists: () => readonly BoundRedemption[] | null; logsWhole: () => boolean | null };
};

/** One redemption of a transaction and the calls it ran, bound to the receipt by its root link's log. */
export type BoundRedemption = { logIndex: number; root: Address; calls: { target: Address; value: bigint; callData: Hex }[] };

/** ERC-4337 UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, ...). */
export const USER_OPERATION_EVENT_TOPIC: Hex = keccak256(stringToHex("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)"));

export function assignBatchTransfers(
  logs: readonly ReceiptLogLike[],
  manager: Address,
  logIndex: number,
  decode: (l: ReceiptLogLike) => Redemption = decodeRedeemedDelegation,
  table: EnforcerTable = ENFORCER_TABLE,
  evidence: AssignEvidence = {},
) {
  const events = logs
    .filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && l.address.toLowerCase() === manager.toLowerCase())
    .sort((a, b) => a.logIndex - b.logIndex);
  const runs = new Set(events.map((l) => redemptionWindow(logs, manager, l.logIndex).before));
  const multiRun = runs.size > 1;
  const own = redemptionWindow(logs, manager, logIndex);
  const window = multiRun ? { after: -1, before: events[events.length - 1]!.logIndex } : own;
  const batch = events
    .filter((l) => {
      if (multiRun) return true;
      const w = redemptionWindow(logs, manager, l.logIndex);
      return w.after === own.after && w.before === own.before;
    })
    .map((l) => ({ logIndex: l.logIndex, redemption: decode(l) }));
  const chains = redemptionChains(batch);
  const redeemers = new Set(batch.map((b) => b.redemption.redeemer.toLowerCase()));
  // S252 R7: a call the root makes itself through the manager with an empty context runs unhooked and emits no
  // RedeemedDelegation. The logs show when the root sent the tx, or a UserOperation of it ran in it (any emitter).
  const selfCallers = new Set<string>(
    [evidence.txFrom ?? "", ...logs.filter((l) => l.topics[0] === USER_OPERATION_EVENT_TOPIC && l.topics.length >= 3).map((l) => slice(l.topics[2]!, 12))]
      .filter(Boolean)
      .map((a) => a.toLowerCase()),
  );
  // R12 (EIP-3009): the Transfers derive.ts pairTransfer pairs with an AuthorizationUsed in this receipt. The root's
  // signed authorization moved those, whoever submitted it, so a redemption's exact call never names one ("terms").
  const eip3009 = new Set<number>();
  for (const l of logs)
    if (l.topics[0] === AUTHORIZATION_USED_TOPIC && l.topics.length >= 2) {
      const p = pairTransfer(logs, l.address, getAddress(slice(l.topics[1]!, 12)), l.logIndex);
      if (p) eip3009.add(p.logIndex);
    }
  const senders = [...new Set(chains.map((c) => c.rootDelegator))];
  const transfers = erc20TransfersFrom(logs, senders).filter((t) => t.logIndex > window.after && t.logIndex < window.before);
  type Transfer = (typeof transfers)[number];
  // One Transfer's assignment under a given list (R6, or R6 before R13).
  const judge = (t: Transfer, standardOf: ((token: Address) => boolean) | undefined): TransferAssignment => {
    const noMovementFlag = eip3009.has(t.logIndex) || t.from.toLowerCase() === t.to.toLowerCase();
    const mine = chains.filter((c) => c.rootDelegator.toLowerCase() === t.from.toLowerCase());
    const judged = mine.map((c) => ({ logIndex: c.logIndex, m: transferMatch(c.caveats, t, table, { standard: standardOf, links: c.linkCaveats }) }));
    const open = judged.filter((j) => j.m !== "excluded");
    const candidates = (open.length ? open : judged).map((j) => j.logIndex);
    // S252: where the logs cannot place the Transfer in one call, nothing is credited; R7: nor a Transfer from a root
    // that sent the tx or ran a UserOperation in it.
    const from = t.from.toLowerCase();
    // R11 (S253): the sender's redemptions in this batch ran from its account; if that account failed the
    // verified-account rule, it may not have made the call its caveats were checked on, so no chain of it is excluded
    // or credited: the Transfer is paired with none, whatever the other rules say.
    const r11 = evidence.rootCheck?.(t.from);
    if (r11 && !r11.pass) return { transfer: t, redemptionLogIndex: null, assignment: "unverified-root" as const, candidates: mine.map((c) => c.logIndex), unprovenBasis: null, rootCheck: r11.reason, noMovementFlag };
    if (multiRun || redeemers.has(from) || selfCallers.has(from)) return { transfer: t, redemptionLogIndex: null, assignment: "ambiguous" as const, candidates, unprovenBasis: null, rootCheck: null, noMovementFlag };
    // R3: credited only when exactly one chain is left; by its terms only when they name the Transfer (R6: a listed
    // token, transferMatch), R9, it moved something, R12, no AuthorizationUsed is paired with it (it stays
    // credited as "possible", and so still counts in the capacity check below), and R14, it is not a self-transfer
    // (from == to moves nothing: the row is kept, as "possible", and never sets hadTransfer).
    if (open.length === 1) {
      const listed = (standardOf ?? (() => false))(t.token);
      const chain = mine.find((c) => c.logIndex === open[0]!.logIndex)!;
      // R15: whether the terms name it exactly; for a token off the list, judged as if its own token were on it.
      const exact =
        open[0]!.m === "identified" ||
        (!listed &&
          transferMatch(chain.caveats, t, table, { standard: (x) => x.toLowerCase() === t.token.toLowerCase() || (standardOf ?? (() => false))(x), links: chain.linkCaveats }) ===
            "identified");
      const unprovenBasis: UnprovenBasis | null = !listed
        ? "unverified-token"
        : t.amount === 0n
          ? "zero-amount"
          : eip3009.has(t.logIndex)
            ? "eip3009"
            : t.from.toLowerCase() === t.to.toLowerCase()
              ? "self-transfer"
              : null;
      const terms = open[0]!.m === "identified" && unprovenBasis === null;
      return {
        transfer: t,
        redemptionLogIndex: open[0]!.logIndex,
        assignment: terms ? ("terms" as const) : ("possible" as const),
        candidates,
        unprovenBasis: !terms && exact ? unprovenBasis : null,
        rootCheck: null,
        noMovementFlag,
      };
    }
    return { transfer: t, redemptionLogIndex: null, assignment: "ambiguous" as const, candidates, unprovenBasis: null, rootCheck: null, noMovementFlag };
  };
  const RANK = { "unverified-root": 0, ambiguous: 0, possible: 1, terms: 2 } as const;
  const assignments: TransferAssignment[] = transfers.map((t) => {
    const after = judge(t, evidence.standard);
    if (!evidence.standardBeforeR13) return after;
    // S254 relay 4, item 6: R13 only lowers. The assignment is the lower of the two lists' answers; two different
    // redemptions at one rank are none of them (ambiguous, every candidate of both).
    const before = judge(t, evidence.standardBeforeR13);
    if (RANK[after.assignment] < RANK[before.assignment]) return after;
    if (RANK[before.assignment] < RANK[after.assignment]) return before;
    if (after.redemptionLogIndex === before.redemptionLogIndex) return after;
    return { ...after, redemptionLogIndex: null, assignment: "ambiguous" as const, candidates: [...new Set([...after.candidates, ...before.candidates])].sort((a, b) => a - b), unprovenBasis: null };
  });
  // S251 A1 case 1: a redemption is never credited with more Transfers than its exact-call terms allow. When it would
  // be, none of them is known to be its own, so each is ambiguous with its candidates. Every credited Transfer counts,
  // "possible" too (S252: R10, checking "terms" only, raised results and is dropped; A1 Low is deferred).
  // R16 (the counted match): over it, a "terms" Transfer still keeps its permission where the whole transaction
  // agrees on the count: the logs are all there, every redemption's call list is bound, no other redemption of the
  // account lists the same payment, and the list this one ran holds exactly as many transfers like it as the
  // transaction's logs do.
  // R17 (one count for the whole transaction): a "terms" Transfer is ambiguous when the logs are shown not to be all
  // there, or when the transaction holds another number of Transfers like it than the terms list. Only lowers.
  const all = erc20TransfersFrom(logs, senders);
  const alike = (t: BatchTransfer) =>
    new Set(all.filter((x) => [x.token, x.from, x.to].every((v, i) => v.toLowerCase() === [t.token, t.from, t.to][i]!.toLowerCase()) && x.amount === t.amount).map((x) => x.logIndex)).size;
  const counted = (t: BatchTransfer, c: (typeof chains)[number]) => {
    if (evidence.whole?.logsWhole() !== true) return false;
    const bound = evidence.whole.callLists();
    const mine = bound?.filter((r) => r.root.toLowerCase() === t.from.toLowerCase() && positionsOf(r.calls, t) > 0) ?? [];
    return mine.length === 1 && mine[0]!.logIndex === c.logIndex && positionsOf(mine[0]!.calls, t) === alike(t);
  };
  const miscounted = (t: BatchTransfer, c: (typeof chains)[number]) => {
    if (evidence.whole?.logsWhole() === false) return true;
    const n = alike(t);
    return exactCallLists(c.caveats, table).some((list) => {
      const fits = list.filter((x) => listedFits(x, t));
      // A list that fixes the token ran whole on a token that reverts on failure: exactly as many. One that does not
      // fix it may have run elsewhere: no more.
      return fits.length > 0 && (fits.every((x) => x.token !== undefined) ? n !== fits.length : n > fits.length);
    });
  };
  for (const c of chains) {
    const mineHere = assignments.filter((a) => a.redemptionLogIndex === c.logIndex);
    if (mineHere.length === 0) continue;
    const over = !withinExactCalls(c.caveats, mineHere.map((a) => a.transfer), table);
    for (const a of mineHere)
      if (a.assignment === "terms" ? miscounted(a.transfer, c) || (over && !counted(a.transfer, c)) : over)
        Object.assign(a, { redemptionLogIndex: null, assignment: "ambiguous" as const, unprovenBasis: null });
  }
  // R18: tokens destroyed are not a payment. Left out last, so that they still count in the checks above.
  const payments = assignments.filter((a) => a.transfer.to !== zeroAddress);
  return { window, batch: batch.map((b) => b.logIndex), chains: chains.map((c) => c.links), assignments: payments };
}

/**
 * S251 A1 case 3: the delegation chains of one batch. DelegationManager v1.3.0 (vendor bfbdf979
 * src/DelegationManager.sol) runs a chain's execution from its ROOT delegator's account (:252-253), hooks every
 * link's caveats on that one execution (:235-271), and then emits one RedeemedDelegation per link, leaf first, each
 * with topic1 = the root delegator (:296-302). So a chain is a run of the batch's events ending at its root link
 * (authority ROOT_AUTHORITY); its Transfers are its root delegator's; its terms are every link's caveats together;
 * and its payments are stored against its root link's log (the root delegator's own permission).
 */
export function redemptionChains(batch: readonly { logIndex: number; redemption: Redemption }[]) {
  const out: { logIndex: number; links: number[]; rootDelegator: Address; caveats: Caveat[]; linkCaveats: Caveat[][] }[] = [];
  let run: (typeof batch)[number][] = [];
  const close = () => {
    const last = run[run.length - 1]!;
    out.push({ logIndex: last.logIndex, links: run.map((r) => r.logIndex), rootDelegator: last.redemption.rootDelegator, caveats: run.flatMap((r) => [...r.redemption.delegation.caveats]), linkCaveats: run.map((r) => [...r.redemption.delegation.caveats]) });
    run = [];
  };
  for (const b of batch) {
    run.push(b);
    if (hopOf(b.redemption.delegation) === "root") close();
  }
  if (run.length) close(); // not seen on chain: a run with no root link is kept as one chain
  return out;
}

type ListedTransfer = { token?: string; to: string; amount: string };

/** Whether a listed transfer is the one a Transfer log shows; one listed without a token fits any. */
const listedFits = (x: ListedTransfer, t: { token: Address; to: Address; amount: bigint }) =>
  (x.token === undefined || x.token.toLowerCase() === t.token.toLowerCase()) && x.to.toLowerCase() === t.to.toLowerCase() && BigInt(x.amount) === t.amount;

/** R16: how many calls of a list are the ERC-20 transfer a Transfer log shows: its token, no value, and exactly the 68
 *  bytes of transfer(to, amount). */
export function positionsOf(calls: BoundRedemption["calls"], t: Pick<BatchTransfer, "token" | "to" | "amount">): number {
  const data = `0xa9059cbb${t.to.slice(2).padStart(64, "0")}${t.amount.toString(16).padStart(64, "0")}`.toLowerCase();
  return calls.filter((c) => c.target.toLowerCase() === t.token.toLowerCase() && c.value === 0n && c.callData.toLowerCase() === data).length;
}

/**
 * The ERC-20 transfers each exact-call term of a delegation lists: one for a single-call term (ExactExecution,
 * ExactCalldata), one per listed execution for a batch term. A term whose call is not an ERC-20 transfer lists none.
 */
export function exactCallLists(caveats: readonly Caveat[], table: EnforcerTable = ENFORCER_TABLE): ListedTransfer[][] {
  const out: ListedTransfer[][] = [];
  for (const c of caveats) {
    const d = decodeCaveat(c, table);
    const terms = d.terms as Record<string, any> | null;
    if (!terms) continue;
    // The calldata forms enforce no target, so their listed token is not the token (case 2): listed without one.
    const calldata = d.name === "ExactCalldataEnforcer" || d.name === "ExactCalldataBatchEnforcer";
    const listed = (x: ListedTransfer): ListedTransfer => (calldata ? { to: x.to, amount: x.amount } : x);
    if (d.name === "ExactExecutionEnforcer" || d.name === "ExactCalldataEnforcer") out.push(terms.erc20Transfer ? [listed(terms.erc20Transfer)] : []);
    if (d.name === "ExactExecutionBatchEnforcer" || d.name === "ExactCalldataBatchEnforcer")
      out.push((terms.executions as { erc20Transfer?: ListedTransfer }[]).flatMap((e) => (e.erc20Transfer ? [listed(e.erc20Transfer)] : [])));
  }
  return out;
}

/**
 * S251 A1 case 1: whether every exact-call term of a delegation can explain all of `transfers` at once, each listed
 * transfer explaining at most one Transfer (a matching from Transfers to listed entries that fit them).
 */
export function withinExactCalls(caveats: readonly Caveat[], transfers: readonly { token: Address; to: Address; amount: bigint }[], table: EnforcerTable = ENFORCER_TABLE): boolean {
  return exactCallLists(caveats, table).every((listed) => {
    const owner: number[] = listed.map(() => -1);
    const place = (i: number, seen: boolean[]): boolean => {
      for (let j = 0; j < listed.length; j++) {
        if (seen[j] || !listedFits(listed[j]!, transfers[i]!)) continue;
        seen[j] = true;
        if (owner[j]! < 0 || place(owner[j]!, seen)) return ((owner[j] = i), true);
      }
      return false;
    };
    return transfers.every((_, i) => place(i, listed.map(() => false)));
  });
}
