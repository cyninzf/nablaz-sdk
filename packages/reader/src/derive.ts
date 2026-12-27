// Pure derivations shared by the Ponder handlers and the tests. No I/O.

import {
  getAddress,
  keccak256,
  pad,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";

// ── Kinds ───────────────────────────────────────────────────────────

export const KIND_NAMES = [
  "ACCOUNT_OPENED",
  "CONTROLLER_ROTATED",
  "IMPLEMENTATION_CHANGED",
  "DEPENDENCY_SET",
  "GRANT_SET",
  "GRANT_REVOKED",
  "KILL_SWITCH",
  "PAY",
  "APPROVE",
  "PAY_AUTHORIZED",
  "VAULT_SWEPT",
  "OBLIGATION_OPENED",
  "REPAY",
  "OBLIGATION_CLOSED",
  "DEPOSIT",
  "WITHDRAW",
  "ENCUMBER",
  "RELEASE",
  "PROOF_ACCEPTED",
  "EXTERNAL_ATTESTATION",
  // G1-A (NablaRecordV2; nablaz-protocol src/record/RecordKinds.sol at 1ab54ec). The record itself writes
  // CONSENT_GRANTED / CONSENT_REVOKED; V3_2 accounts write the rest.
  "CONSENT_GRANTED",
  "CONSENT_REVOKED",
  "HOOK_SURFACE_SET",
  "GUARDIAN_SET",
  "RECOVERY_INITIATED",
  "RECOVERY_CANCELLED",
  "RISK_TIER_SET",
  // G1-E.
  "DESCRIPTOR_SET",
  "REFUSED",
  // Record V3 (nablaz-protocol src/record/RecordKinds.sol at b459c309). ACTION_STATEMENT is a writer's kind on any
  // emitter; KEY_SET_CHANGED is record-managed on NablaRecordV3 only (kindName below).
  "ACTION_STATEMENT",
  "KEY_SET_CHANGED",
  // At b537f8b (S250 reconcile; in RecordKinds.sol since #378). A writer's kind on any emitter. Named only: the kind
  // alone grounds nothing (R6), and no grounded label comes from V3 until P5's gate is answered.
  "COUNTERPARTY_CONFIRMATION",
] as const;
/**
 * Kind 0 (bytes32(0)): written by NablaAccountV3_2 on the controller's delegate branch when no descriptor applies,
 * so the value moved is not priced (amount 0 = unknown, counterparty = the adapter). Not a RecordKinds constant and
 * not a keccak of its label; labeled here so the row is read, never dropped as unknown.
 */
export const UNPRICEABLE = "UNPRICEABLE" as const;
export type KindName = (typeof KIND_NAMES)[number] | typeof UNPRICEABLE;

/** kind = keccak256 of the kind name; UNPRICEABLE is bytes32(0). */
export const KIND: Record<KindName, Hex> = {
  ...(Object.fromEntries(KIND_NAMES.map((n) => [n, keccak256(stringToHex(n))])) as Record<(typeof KIND_NAMES)[number], Hex>),
  [UNPRICEABLE]: pad("0x0", { size: 32 }),
};

const KIND_BY_HASH = new Map<Hex, KindName>([...KIND_NAMES, UNPRICEABLE].map((n) => [KIND[n], n]));

/**
 * The kind's name, or null for a hash that is not a known kind. KEY_SET_CHANGED is named only on NablaRecordV3
 * (record-v3.md §7 R5): V3 writes it itself, while v1 and V2 do not refuse the name, so there it is any writer's
 * chosen hash and is read as an unknown kind.
 */
export function kindName(kind: Hex, x: { v3: boolean } = { v3: false }): KindName | null {
  const n = KIND_BY_HASH.get(kind.toLowerCase() as Hex) ?? null;
  return n === "KEY_SET_CHANGED" && !x.v3 ? null : n;
}

/** RecordKinds.isAccountAuthority: kinds that state a change to the account's own authority (R4, F11). */
export const ACCOUNT_AUTHORITY_KINDS = new Set<KindName>([
  "ACCOUNT_OPENED",
  "CONTROLLER_ROTATED",
  "IMPLEMENTATION_CHANGED",
  "DEPENDENCY_SET",
  "GRANT_SET",
  "GRANT_REVOKED",
  "KILL_SWITCH",
  "HOOK_SURFACE_SET",
  "GUARDIAN_SET",
  "RECOVERY_INITIATED",
  "RECOVERY_CANCELLED",
  "RISK_TIER_SET",
  "DESCRIPTOR_SET",
]);

export const OBLIGATION_KINDS = new Set<KindName>(["OBLIGATION_OPENED", "REPAY", "OBLIGATION_CLOSED"]);

/**
 * Kinds whose `counterparty` is the other side of a value movement or commitment. Configuration kinds
 * (grants, dependencies, implementation, controller) carry a grantee or a contract there, and
 * PAY_AUTHORIZED carries the grantee of a funding, so none of those count as counterparties.
 */
export const COUNTERPARTY_KINDS = new Set<KindName>([
  "PAY",
  "APPROVE",
  "OBLIGATION_OPENED",
  "REPAY",
  "OBLIGATION_CLOSED",
  "DEPOSIT",
  "WITHDRAW",
  "EXTERNAL_ATTESTATION",
]);

/**
 * NablaRecordV3's counterparty is a bytes32. These kinds state an action or a claim, whose counterparty may be
 * off-chain (a repository, a ticket, an order): on V3 it is kept whole, 32 bytes, even when its top 96 bits are zero (a
 * small off-chain id is not an address). Every other named kind's counterparty is an account or a contract by the
 * kind's meaning (a payee, a grantee, a mandate, an implementation, a controller), so a left-padded one is stored and
 * served as the 20-byte address, as V2 has it. An unknown kind's counterparty is kept whole.
 */
export const V3_WHOLE_COUNTERPARTY_KINDS = new Set<KindName>(["ACTION_STATEMENT", "COUNTERPARTY_CONFIRMATION", "PROOF_ACCEPTED", "REFUSED", "KEY_SET_CHANGED"]);

/** Whether a V3 counterparty of this kind is read as an address when it is one in form. */
export const v3CounterpartyIsAddressKind = (name: KindName | null): boolean => name !== null && !V3_WHOLE_COUNTERPARTY_KINDS.has(name);

/** DEPENDENCY_SET.writerAuth field id for the mandate. */
export const DEPENDENCY_FIELD_MANDATE: Hex = pad("0x0", { size: 32 });

// ── Obligations ─────────────────────────────────────────────────────

export const ZERO32: Hex = pad("0x0", { size: 32 });

export type ObligationRole = "OPENED" | "REPAY" | "CLOSED";

export function obligationRole(kind: KindName): ObligationRole | null {
  if (kind === "OBLIGATION_OPENED") return "OPENED";
  if (kind === "REPAY") return "REPAY";
  if (kind === "OBLIGATION_CLOSED") return "CLOSED";
  return null;
}

// ── Grantee key and vault address ───────────────────────────────────

// One implementation, in the SDK. predictVault takes the vault implementation as an argument: the handler
// passes the account's own VAULT_IMPL() at the funding block, never a constant.
export { granteeKeyOf, predictVault } from "@nablaz/sdk/vault";

export function bytes32ToAddress(b: Hex): Address {
  return getAddress(`0x${b.slice(-40)}`);
}

// ── Settlement pairing (P0-1) ───────────────────────────────────────

export const TRANSFER_TOPIC: Hex = keccak256(stringToHex("Transfer(address,address,uint256)"));
export const AUTHORIZATION_USED_TOPIC: Hex = keccak256(stringToHex("AuthorizationUsed(address,bytes32)"));

export type ReceiptLog = { address: Address; topics: readonly Hex[]; data: Hex; logIndex: number };

const topicAddress = (t: Hex | undefined) => (t ? bytes32ToAddress(t) : null);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** An ERC-20 Transfer log's shape, as the Transfer decoder (src/delegation.ts erc20TransfersFrom, S252 R9) reads it:
 *  three topics and one 32-byte word of data. */
export const isErc20TransferShape = (l: { topics: readonly Hex[]; data: Hex }) => l.topics.length === 3 && typeof l.data === "string" && /^0x[0-9a-fA-F]{64}$/.test(l.data);

/**
 * The token Transfer that settles the AuthorizationUsed at `authLogIndex`: the first Transfer from the
 * vault after it in the same receipt. Observed in Phase 0 (P0-1): USDC emits AuthorizationUsed, then the
 * Transfer, adjacent. S254 relay 4, item 5: if that first Transfer does not have the Transfer decoder's shape (three
 * topics, a 32-byte amount), nothing is paired (null): never a throw, and never the next Transfer in its place.
 */
export function pairTransfer(logs: readonly ReceiptLog[], token: Address, vault: Address, authLogIndex: number) {
  const t = [...logs]
    .sort((a, b) => a.logIndex - b.logIndex)
    .find(
      (l) =>
        l.logIndex > authLogIndex &&
        same(l.address, token) &&
        l.topics[0] === TRANSFER_TOPIC &&
        same(topicAddress(l.topics[1]) ?? "", vault),
    );
  if (!t || !isErc20TransferShape(t)) return null;
  return { logIndex: t.logIndex, to: topicAddress(t.topics[2])!, value: BigInt(t.data), topics: t.topics };
}

/**
 * R-D2B-6 settlements: one per AuthorizationUsed(authorizer = a vault), counted per log, never per tx.
 * Returns the AuthorizationUsed log indexes in the receipt whose authorizer is in `isVault`, in log order.
 */
export function vaultSettlementsInReceipt(
  logs: readonly ReceiptLog[],
  token: Address,
  isVault: (a: Address) => boolean,
): number[] {
  return logs
    .filter((l) => same(l.address, token) && l.topics[0] === AUTHORIZATION_USED_TOPIC)
    .filter((l) => isVault(topicAddress(l.topics[1])!))
    .map((l) => l.logIndex)
    .sort((a, b) => a - b);
}

/**
 * R-D2B-6 calls, for a NablaZ VAULT settlement (vault_payments) only. A call count is reported only where a
 * RecordEntry's counterpartyAuth carries a voucher-set root and the count is derivable from logs. No kind on either
 * record (NablaRecord, NablaRecordV2) defines a voucher-set root, and a vault settlement writes no RecordEntry, so the
 * answer is always "not determinable", with the reason. The EIP-3009 rail rows (rail_settlements, S243) carry no
 * calls field: they are not NablaZ settlements, and nothing here is said about them.
 */
export function callsForSettlement(recordEntriesForSubjectInTx: number): { calls: null; callsStatus: string } {
  return {
    calls: null,
    callsStatus:
      recordEntriesForSubjectInTx === 0
        ? "not determinable: no RecordEntry for the account in this settlement's tx carries a voucher-set root"
        : "not determinable: no record kind defines a voucher-set root in counterpartyAuth",
  };
}

// ── EIP-3009 rail settlements (S243 rulings 1–2) ────────────────────

/** UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256, bool, uint256, uint256). */
export const USER_OPERATION_EVENT_TOPIC: Hex = keccak256(stringToHex("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)"));

/**
 * ERC-4337 EntryPoints whose UserOperationEvent counts. Code read on Base (eth_getCode, 2026-12-04, S243): v0.6
 * 23,689 bytes (the EntryPoint PAY_TX 0x762c71ff…9635 runs through), v0.7 16,035 bytes, v0.8 21,738 bytes. The same
 * topic emitted by any other address is not read as a UserOp.
 */
export const ENTRY_POINTS: readonly Address[] = [
  "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
  "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
];

/** Most whole-amount forwards followed from the intake. */
export const MAX_FORWARD_HOPS = 8;

export type RailSettlement = {
  /** The authorization's `to`: the recipient of the Transfer paired with the AuthorizationUsed (P0-1 pairing). */
  intake: Address | null;
  amount: bigint | null;
  transferLogIndex: number | null;
  /**
   * The final in-tx receiver: from the intake, each later Transfer of the same token that sends the WHOLE amount on
   * is followed, up to MAX_FORWARD_HOPS. A split or partial forward ends the walk at the holder before it.
   */
  finalReceiver: Address | null;
  finalLogIndex: number | null;
  forwardHops: number;
  /** Ruling 1: the executing identity, an address with its citation, never a name. */
  executor: Address | null;
  executorKind: "userop-sender" | "tx-from" | "not determinable";
  /** The UserOperationEvent cited for a userop-sender; null otherwise. */
  executorLogIndex: number | null;
};

/**
 * One AuthorizationUsed on the rail: the chain-provable path (S243 ruling 1). The executing identity is the UserOp
 * sender when the settlement runs under ERC-4337 (a pinned EntryPoint's UserOperationEvent is in the receipt), else
 * the tx's `from`. An EntryPoint emits one UserOperationEvent after each op's execution, so the op that ran the
 * settlement is the first UserOperationEvent after it in log order; a 4337 receipt with none after it is "not
 * determinable".
 */
export function railSettlement(logs: readonly ReceiptLog[], token: Address, authorizer: Address, authLogIndex: number, txFrom: Address): RailSettlement {
  const sorted = [...logs].sort((a, b) => a.logIndex - b.logIndex);
  const paired = pairTransfer(sorted, token, authorizer, authLogIndex);
  let finalReceiver: Address | null = paired ? getAddress(paired.to) : null;
  let finalLogIndex: number | null = paired?.logIndex ?? null;
  let forwardHops = 0;
  if (paired) {
    while (forwardHops < MAX_FORWARD_HOPS) {
      const next = sorted.find(
        (l) =>
          l.logIndex > finalLogIndex! &&
          same(l.address, token) &&
          l.topics[0] === TRANSFER_TOPIC &&
          same(topicAddress(l.topics[1]) ?? "", finalReceiver!),
      );
      if (!next || BigInt(next.data) !== paired.value) break;
      finalReceiver = topicAddress(next.topics[2])!;
      finalLogIndex = next.logIndex;
      forwardHops++;
    }
  }
  const isUserOp = (l: ReceiptLog) => l.topics[0] === USER_OPERATION_EVENT_TOPIC && ENTRY_POINTS.some((e) => same(e, l.address));
  const userOps = sorted.filter(isUserOp);
  let executor: Address | null = getAddress(txFrom);
  let executorKind: RailSettlement["executorKind"] = "tx-from";
  let executorLogIndex: number | null = null;
  if (userOps.length) {
    const op = userOps.find((l) => l.logIndex > authLogIndex);
    executor = op ? topicAddress(op.topics[2]) : null;
    executorKind = op ? "userop-sender" : "not determinable";
    executorLogIndex = op?.logIndex ?? null;
  }
  return {
    intake: paired ? getAddress(paired.to) : null,
    amount: paired?.value ?? null,
    transferLogIndex: paired?.logIndex ?? null,
    finalReceiver,
    finalLogIndex,
    forwardHops,
    executor,
    executorKind,
    executorLogIndex,
  };
}

// ── Envelope read (R-S184-2) ────────────────────────────────────────

export const ENVELOPE_LABEL = "state read — needs archive RPC";
export const ENVELOPE_CHANGED = "not determinable (envelope changed within block N)";

export type EnvelopeRead = { grantId: Hex; expiry: bigint };

/** Reads at N−1 and N. Equal → that envelope. Different → not determinable, both reads kept. */
export function resolveEnvelope(atPrev: EnvelopeRead, atBlock: EnvelopeRead) {
  const equal = atPrev.grantId.toLowerCase() === atBlock.grantId.toLowerCase() && atPrev.expiry === atBlock.expiry;
  return equal
    ? { envelopeStatus: "determinate" as const, envelopeGrantId: atBlock.grantId, envelopeExpiry: atBlock.expiry }
    : { envelopeStatus: ENVELOPE_CHANGED, envelopeGrantId: null, envelopeExpiry: null };
}

// ── Reproducing commands ────────────────────────────────────────────

/** `cast logs` for exactly this log's block, emitter and topics. Pick the row's log index from the output. */
export function castLogs(block: bigint, address: Address, topics: readonly Hex[]): string {
  return `cast logs --from-block ${block} --to-block ${block} --address ${address} ${topics.join(" ")} --rpc-url "$RPC_URL"`;
}

/** The same query as a raw eth_getLogs body. */
export function ethGetLogs(block: bigint, address: Address, topics: readonly Hex[]): string {
  const b = toHex(block);
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getLogs",
    params: [{ fromBlock: b, toBlock: b, address, topics }],
  });
}

export const ENVELOPE_OF_SIG = "envelopeOf(address,bytes32,address)(bytes32,uint64)";

/** `cast call --block N` for envelopeOf. Needs an archive RPC. */
export function castEnvelopeOf(block: bigint, mandate: Address, account: Address, key: Hex, token: Address): string {
  return `cast call --block ${block} ${mandate} "${ENVELOPE_OF_SIG}" ${account} ${key} ${token} --rpc-url "$ARCHIVE_RPC_URL"`;
}

export const rowId = (chainId: number, txHash: Hex, logIndex: number) => `${chainId}-${txHash}-${logIndex}`;

// ── SpendPermissionManager approvals and revocations (S251) ─────────

/** How a permission row was first seen: the log its evidence cites (ponder.schema.ts external_permissions.firstSeen). */
export type PermissionFirstSeen = "approval" | "revocation" | "use" | "redemption";

/**
 * What one SpendPermissionApproved or SpendPermissionRevoked writes. Every such log gets its own event row, with its
 * own evidence. The permission row is inserted when the permission is new (its evidence is this log, firstSeen says
 * which kind), else only its status and terms move: its evidence stays the first log that named it.
 */
export function spmApprovalOrRevocation<T>(
  existing: boolean,
  status: "approved" | "revoked",
  terms: T,
): { permission: { insert: { status: "approved" | "revoked"; firstSeen: PermissionFirstSeen; terms: T } } | { update: { status: "approved" | "revoked"; terms: T } }; event: { event: "approved" | "revoked"; terms: T } } {
  return {
    permission: existing ? { update: { status, terms } } : { insert: { status, firstSeen: status === "approved" ? "approval" : "revocation", terms } },
    event: { event: status, terms },
  };
}

// ── R4 / F11: the account's mandate after a hand-off (S251) ────────

/**
 * The account's latest DEPENDENCY_SET (field 0, the mandate) that still counts as its authority, from candidate rows
 * newest first. R4 / F11: an entry flagged authorityIgnored (a v1/V2 authority entry after the account handed off
 * to NablaRecordV3) never chooses the mandate. Nor does one naming a 32-byte id: that is no contract's address, and
 * reading it as one would stop an index build. Null when none counts.
 */
export function latestMandateDependency<R extends { authorityIgnored: boolean; counterparty: string }>(newestFirst: readonly R[]): R | null {
  return newestFirst.find((r) => !r.authorityIgnored && r.counterparty.length === 42) ?? null;
}
