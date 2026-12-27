// S255 round 2: the NablaZ label at a row's own log, in steps GET /read and GET /search share (src/api/**, outside
// Ponder's build id). An account's history comes from the index (its Upgraded events and its counted DEPENDENCY_SET
// field-0 entries); each labelled row needs one code hash, of the mandate in force at that row, at that row's block
// (S251 B2); the label is nablaLabelAt over both. GET /read (src/api/index.ts labelHistoryOf) reads every hash it needs;
// GET /search (src/api/search.ts enrichSearch) reads them one by one within its provider budget. Same history, same keys,
// same rule: the same label.

import { getAddress, keccak256, type Address, type Hex } from "viem";
import { DEPENDENCY_FIELD_MANDATE } from "../derive.ts";
import { mandateAt, nablaLabelAt, type LabelHistory, type LogPosition, type NablaLabel } from "./nabla-label.ts";

type Row = Record<string, unknown>;

/** The contracts the initial-mandate rule names (src/chains.ts NablaContracts has them on a chain carrying NablaZ). */
export type MandateContracts = { nabla: { NablaAccountV3_2: Address; ConsumerAIMandateV4: Address; ConsumerAIMandateV5: Address } };

/** An account's label history from the index alone: no provider call. */
export type AccountHistory = Pick<LabelHistory, "upgrades" | "mandates" | "initial">;

/** The one provider read a label needs: an account's code at a block (Ponder's publicClients, or a counted stand-in). */
export type CodeReader = { getCode: (a: { address: Address; blockNumber: bigint }) => Promise<Hex | undefined> };

/** A row's log position: block, then log index. */
export const positionOf = (r: Row): LogPosition => ({ block: BigInt(r.blockNumber as bigint), logIndex: Number(r.logIndex) });

/**
 * The history: `upgrades`, the account's Upgraded rows of implementation_history (any order); `records`, any of its
 * record entries (only counted DEPENDENCY_SET field-0 entries are kept).
 */
export function accountHistory(chain: MandateContracts, upgrades: readonly Row[], records: readonly Row[]): AccountHistory {
  const byLog = (x: LogPosition, y: LogPosition) => (x.block === y.block ? x.logIndex - y.logIndex : x.block < y.block ? -1 : 1);
  const mandates = records
    // One naming a 32-byte id names no mandate contract, and is not read as one (src/derive.ts latestMandateDependency).
    .filter((r) => r.kindName === "DEPENDENCY_SET" && String(r.writerAuth).toLowerCase() === DEPENDENCY_FIELD_MANDATE.toLowerCase() && !r.authorityIgnored && String(r.counterparty).length === 42)
    .map((r) => ({ ...positionOf(r), mandate: getAddress(String(r.counterparty)) }))
    .sort(byLog);
  return {
    upgrades: upgrades.map((u) => ({ ...positionOf(u), implementation: getAddress(String(u.implementation)) })).sort(byLog),
    mandates,
    initial: { accountV3_2: chain.nabla.NablaAccountV3_2, camV4: chain.nabla.ConsumerAIMandateV4, camV5: chain.nabla.ConsumerAIMandateV5 },
  };
}

/** The code hash a row's label needs: the mandate in force at the row, at the row's block, and its cache key. */
export function codeHashNeed(h: AccountHistory, r: Row): { mandate: Address; block: bigint; key: string } {
  const at = positionOf(r);
  const mandate = getAddress(mandateAt(h, at));
  return { mandate, block: at.block, key: codeHashKey(mandate, at.block) };
}
export const codeHashKey = (m: Address, block: bigint) => `${getAddress(m)}-${block}`;

/** keccak256 of the account's runtime code at the block; null when it has none. One provider call. */
export async function codeHash(client: CodeReader, address: Address, blockNumber: bigint): Promise<Hex | null> {
  const code = await client.getCode({ address, blockNumber });
  return code && code !== "0x" ? keccak256(code) : null;
}

/** Code hashes of the canonical CAMs with code at the block: V4, and V5 from its deployment on. Two provider calls. */
export async function canonicalMandateHashes(client: CodeReader, chain: MandateContracts, blockNumber: bigint): Promise<Hex[]> {
  const hs = await Promise.all([chain.nabla.ConsumerAIMandateV4, chain.nabla.ConsumerAIMandateV5].map((a) => codeHash(client, a, blockNumber)));
  return hs.filter((x): x is Hex => x !== null);
}

/**
 * The label at a row's own log, from the history, the code hashes read (by codeHashKey) and the canonical hashes. A
 * row whose hash was not read is a caller's error, never a silent null.
 */
export function labelsFrom(h: AccountHistory, hashes: ReadonlyMap<string, Hex | null>, canonical: readonly Hex[]): (r: Row) => NablaLabel {
  const history: LabelHistory = {
    ...h,
    codeHashOf: (m, at) => {
      const k = codeHashKey(m, at.block);
      if (!hashes.has(k)) throw new Error(`label asked for a row not read: ${k}`);
      return hashes.get(k)!;
    },
    canonicalMandateCodeHashes: canonical,
  };
  return (r) => nablaLabelAt(history, positionOf(r));
}
