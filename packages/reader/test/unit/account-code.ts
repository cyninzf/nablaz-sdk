// The runtime code of a listed account implementation on another chain, from Arbitrum One's recorded code
// (test/fixtures/s253-root-evidence.json): the same published source compiles to the same bytes but for its two
// immutables, the chain id and the EIP-712 domain separator over it. Not a test file itself.

import { domainSeparator, numberToHex, type Address, type Hex } from "viem";
import { replayKey } from "../../scripts/r11-evidence";
import type { VerifiedDelegator } from "../../src/verified-delegators";
import rootEvidence from "../fixtures/s253-root-evidence.json" with { type: "json" };

const reads = (rootEvidence as { reads: Record<string, unknown> }).reads;
export const ARBITRUM = 42161;
export const arbitrumCode = (implementation: string) => reads[replayKey("getCode", { chainId: ARBITRUM, address: implementation, blockNumber: "latest" })] as Hex | undefined;
const separator = (name: string, chainId: number, verifyingContract: Address) => domainSeparator({ domain: { name, version: "1", chainId, verifyingContract } }).slice(2);

/** Arbitrum One's code of `name` with its chain id and domain separator set to `chainId`'s. */
export function codeOn(chainId: number, name: VerifiedDelegator["name"], implementation: Address): Hex {
  const code = arbitrumCode(implementation)!;
  const from = separator(name, ARBITRUM, implementation);
  const at = code.indexOf(from);
  if (at < 0 || code.indexOf(from, at + 1) >= 0) throw new Error("the domain separator is not in the code exactly once");
  // The chain id is a two-byte push that ends ten bytes before the separator.
  const id = at - 24;
  if (code.slice(id, id + 4) !== numberToHex(ARBITRUM).slice(2)) throw new Error("the chain id is not where the code holds it");
  return `${code.slice(0, id)}${numberToHex(chainId, { size: 2 }).slice(2)}${code.slice(id + 4, at)}${separator(name, chainId, implementation)}${code.slice(at + 64)}` as Hex;
}
