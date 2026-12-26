// The counted match: the evidence that lets one Transfer keep its permission where the capacity check
// (src/delegation.ts withinExactCalls) would strike it, because the redemption also moved tokens its terms do not name
// (a swap and its fee in one call list). The whole transaction must agree on the count: the transfers like it in the
// one call list that ran, and the Transfer logs like it in the receipt.
//
// Only a direct call to the manager is read: its calldata holds each redemption's permission context, mode and call
// list, bound one to one, in order, to the receipt's redemptions by delegation hash. Anything else binds nothing, and
// the capacity check's answer stands. Pure; no I/O.

import { decodeAbiParameters, encodeAbiParameters, hexToBytes, keccak256, parseAbiParameters, size, slice, type Address, type Hex } from "viem";
import { REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, delegationHash, redemptionChains, redemptionWindow, type BoundRedemption, type ReceiptLogLike } from "./delegation";
import { REDEEM_DELEGATIONS_SELECTOR } from "./verified-root";

/** The transaction and the receipt fields the evidence is read from. */
export type WholeTx = { to?: Address | null; input?: Hex | null; status?: unknown; logsBloom?: Hex | null };

const lc = (a: string) => a.toLowerCase();
const REDEEM_ARGS = parseAbiParameters("bytes[], bytes32[], bytes[]");
const CONTEXT = parseAbiParameters("(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]");
const EXECUTIONS = parseAbiParameters("(address target, uint256 value, bytes callData)[]");
/** ERC-7579 modes: one call, or a batch, each in default mode, with no selector and no payload. */
const SINGLE: Hex = `0x${"00".repeat(32)}`;
const BATCH: Hex = `0x01${"00".repeat(31)}`;

type Call = BoundRedemption["calls"][number];

/** The calls one execution's bytes hold under its mode. Throws where they are not exactly that encoding. */
function callList(mode: Hex, data: Hex): Call[] {
  if (lc(mode) === SINGLE) {
    if (size(data) < 52) throw new Error("a single execution shorter than its target and value");
    return [{ target: slice(data, 0, 20), value: BigInt(slice(data, 20, 52)), callData: size(data) > 52 ? slice(data, 52) : "0x" }];
  }
  if (lc(mode) !== BATCH) throw new Error("not a default-mode single or batch execution");
  const [calls] = decodeAbiParameters(EXECUTIONS, data);
  // Only the one canonical encoding: no bytes left over, no offset two decoders could read apart.
  if (lc(encodeAbiParameters(EXECUTIONS, [calls])) !== lc(data)) throw new Error("not the canonical encoding");
  return calls.map((c) => ({ target: c.target, value: c.value, callData: c.callData }));
}

/**
 * The call list each redemption of the transaction ran, or null where the calldata does not bind to the receipt:
 * a transaction that is not a successful redeemDelegations call to the manager itself; more than one run of
 * redemption events; an empty permission context (a call with no permission and no event); a redemption more or fewer,
 * or in another order, than the receipt's, compared link by link by delegation hash; a mode other than default; bytes
 * that do not decode; or a listed call to the manager or to one of the redeeming accounts (a bundle, whose inner calls
 * are not read).
 */
export function bindCallLists(tx: WholeTx, logs: readonly ReceiptLogLike[], manager: Address): BoundRedemption[] | null {
  if (tx.status !== "success" || !tx.to || lc(tx.to) !== lc(manager) || !tx.input || lc(tx.input.slice(0, 10)) !== REDEEM_DELEGATIONS_SELECTOR) return null;
  try {
    const events = logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && lc(l.address) === lc(manager)).sort((a, b) => a.logIndex - b.logIndex);
    if (events.length === 0 || new Set(events.map((l) => redemptionWindow(logs, manager, l.logIndex).before)).size !== 1) return null;
    const batch = events.map((l) => ({ logIndex: l.logIndex, redemption: decodeRedeemedDelegation(l) }));
    const hashes = new Map(batch.map((b) => [b.logIndex, delegationHash(b.redemption.delegation)]));
    const chains = redemptionChains(batch);
    const [contexts, modes, executions] = decodeAbiParameters(REDEEM_ARGS, slice(tx.input, 4));
    if (contexts.length !== chains.length || modes.length !== chains.length || executions.length !== chains.length) return null;
    const out = chains.map((c, i): BoundRedemption => {
      const [links] = decodeAbiParameters(CONTEXT, contexts[i]!); // an empty context does not decode
      if (links.length === 0 || links.length !== c.links.length || links.some((d, j) => delegationHash(d) !== hashes.get(c.links[j]!))) throw new Error("another permission");
      if (lc(links[links.length - 1]!.delegator) !== lc(c.rootDelegator)) throw new Error("another account");
      return { logIndex: c.logIndex, root: c.rootDelegator, calls: callList(modes[i]!, executions[i]!) };
    });
    const closed = new Set([lc(manager), ...out.map((r) => lc(r.root))]);
    return out.some((r) => r.calls.some((c) => closed.has(lc(c.target)))) ? null : out;
  } catch {
    return null; // bytes that do not decode bind nothing
  }
}

/** A receipt's log bloom, computed from its logs: three bits of 2,048 for each log's address and each topic. */
function bloomOf(logs: readonly ReceiptLogLike[]): bigint {
  let bloom = 0n;
  for (const item of new Set(logs.flatMap((l) => [l.address, ...l.topics].map(lc)))) {
    const h = hexToBytes(keccak256(item as Hex));
    for (const i of [0, 2, 4]) bloom |= 1n << BigInt(((h[i]! << 8) | h[i + 1]!) & 2047);
  }
  return bloom;
}

/**
 * Whether the receipt's logs are all there: true when their indexes run without a gap and they give the receipt's own
 * bloom; false when either disagrees; null when the RPC gave no usable bloom (none, or an empty one beside logs), so
 * it cannot be told. A missing last or first log whose address and topics another log of the receipt carries too is
 * not seen by this.
 */
export function logsWhole(logs: readonly ReceiptLogLike[], logsBloom: Hex | null | undefined): boolean | null {
  const at = logs.map((l) => l.logIndex).sort((a, b) => a - b);
  if (at.some((n, i) => i > 0 && n !== at[i - 1]! + 1)) return false;
  if (!logsBloom || !/^0x[0-9a-fA-F]{512}$/.test(logsBloom) || (logs.length > 0 && BigInt(logsBloom) === 0n)) return null;
  return bloomOf(logs) === BigInt(logsBloom);
}

/** The whole-transaction evidence assignBatchTransfers takes (AssignEvidence.whole), each part read once, when asked. */
export function wholeTxEvidence(tx: WholeTx, logs: readonly ReceiptLogLike[], manager: Address) {
  let bound: BoundRedemption[] | null | undefined;
  let whole: boolean | null | undefined;
  return {
    callLists: () => (bound === undefined ? (bound = bindCallLists(tx, logs, manager)) : bound),
    logsWhole: () => (whole === undefined ? (whole = logsWhole(logs, tx.logsBloom)) : whole),
  };
}
