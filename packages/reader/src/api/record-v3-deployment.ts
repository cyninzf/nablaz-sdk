// S250 Path A (CTO): whether NablaRecordV3 is deployed at a read's block is read from the chain, here in the API layer
// (src/api/** is outside Ponder's build id), never from a constant in the hashed src/. So the V3 build indexes from
// its fixed start block before the deploy, and the deploy changes no file and no build id.
//
// The test is the runtime code hash at the read's block. A CREATE2 address can hold only the code whose init code
// hashes to it, so code there is the expected record or nothing; a different hash is still reported, never assumed
// away. The record has no selfdestruct (proto src/record at b537f8b), so code present at block N is present at every
// later block, and no code at block N means none at any earlier block: both bounds are cached per address.

import { keccak256, type Address, type Hex } from "viem";

/**
 * extcodehash of NablaRecordV3 deployed from b537f8b's init code on Arbitrum One (chain id 42161, which the EIP-712
 * immutables carry): deploy sheet s249 §4. Measured S250 by deploying the fixture's init code through the CREATE2
 * deployer on a chain-id-42161 anvil, and pinned by the fork test.
 */
export const RECORD_V3_RUNTIME_CODEHASH: Hex = "0x242d6c0277f504a37b6509b34f6d0f9dc729a44bbcd89b192910b21eb4dcbf6e";

/** `deployed`: the expected code is there. `absent`: no code. `other-code`: code with another hash. `unknown`: the read failed. */
export type RecordV3Deployment = "deployed" | "absent" | "other-code" | "unknown";

type CodeReader = { getCode(args: { address: Address; blockNumber: bigint }): Promise<Hex | undefined> };

const bounds = new Map<string, { deployedFrom?: bigint; absentTo?: bigint }>();

export async function recordV3Deployment(client: CodeReader, chainId: number, address: Address, blockNumber: bigint): Promise<RecordV3Deployment> {
  const key = `${chainId}-${address.toLowerCase()}`;
  const b = bounds.get(key) ?? {};
  if (b.deployedFrom !== undefined && blockNumber >= b.deployedFrom) return "deployed";
  if (b.absentTo !== undefined && blockNumber <= b.absentTo) return "absent";
  let code: Hex | undefined;
  try {
    code = await client.getCode({ address, blockNumber });
  } catch {
    return "unknown";
  }
  if (!code || code === "0x") {
    bounds.set(key, { ...b, absentTo: b.absentTo === undefined || blockNumber > b.absentTo ? blockNumber : b.absentTo });
    return "absent";
  }
  if (keccak256(code) !== RECORD_V3_RUNTIME_CODEHASH) return "other-code";
  bounds.set(key, { ...b, deployedFrom: b.deployedFrom === undefined || blockNumber < b.deployedFrom ? blockNumber : b.deployedFrom });
  return "deployed";
}

/** The qualifier the coverage note carries after the address; none when the record is deployed at the block. */
export function deploymentQualifier(d: RecordV3Deployment | undefined): string {
  switch (d) {
    case "absent":
      return " (no code at this address at this block: not deployed)";
    case "other-code":
      return " (the code at this address at this block is not NablaRecordV3's)";
    case "unknown":
      return " (deployment not determined: the code read failed)";
    default:
      return "";
  }
}

/** Test seam: forget the cached bounds. */
export function resetRecordV3DeploymentCache(): void {
  bounds.clear();
}
