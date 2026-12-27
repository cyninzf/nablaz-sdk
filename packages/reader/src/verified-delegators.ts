// R11 (S253, CTO): the verified-account list. Data only; the rule is src/verified-root.ts.
//
// The DelegationManager calls executeFromExecutor on a redemption's root account and checks nothing afterwards, so the
// reader takes a root to have made the call it was handed only when the root runs code on this list. The list names
// CODE, not accounts: an implementation per chain with its runtime code hash, and how a root points at it.
//
// Source: MetaMask Delegation Framework v1.3.0. Each implementation reports VERSION() = "1.3.0" and
// delegationManager() = DELEGATION_MANAGER. Code hashes, VERSION and delegationManager re-read in S253 on Arbitrum One
// at block 532,800,000 and on Base at 69,700,000, and at the chain head: all agree with the CTO's relay.
// Polygon and Linea (read 2026-12-26 at the head; the same code stood at Polygon block 94,537,902 and Linea block
// 26,769,936, before the first redemption checked there): the same three contracts at the same addresses. Verified
// source, on Sourcify for each chain, compiler 0.8.23: src/EIP7702/EIP7702StatelessDeleGator.sol (exact match),
// src/HybridDeleGator.sol (match: all but the metadata, as on Arbitrum One) and src/MultiSigDeleGator.sol (exact match);
// each source tree is byte for byte Arbitrum One's. The code differs from Arbitrum One's in its two immutables only, the
// chain id and the EIP-712 domain separator over it, and hashes to the row when both are computed for the chain
// (test/unit/accounts-polygon-linea.test.ts). test/fork/verified-delegators.fork.test.ts redeems through each of them.
// OP Mainnet has no rows: nothing is checked, and nothing is named, there.
// NablaZ's own account implementations are not on the list and cannot be DelegationManager roots (each reverts when
// handed a call); they are not to be added.
//
// This is a .ts file, not JSON, on purpose: the Ponder build id hashes src/**/*.ts only, so a change to this list moves
// the build id and is a reindex, as it must be.

import type { Address, Hex } from "viem";

/** The DelegationManager R11 covers (MetaMask Delegation Framework v1.3.0), the same address on every chain. */
export const DELEGATION_MANAGER: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";

/** How a root account reaches a listed implementation. */
export type PointerKind =
  /** EIP-7702: the account's code is exactly 0xef0100 ‖ implementation (23 bytes). */
  | "eip7702-designator"
  /** A proxy with the pinned runtime code (PINNED_PROXY) whose ERC-1967 implementation slot holds the implementation. */
  | "erc1967-slot";

export type VerifiedDelegator = {
  chainId: number;
  name: "EIP7702StatelessDeleGator" | "HybridDeleGator" | "MultiSigDeleGator";
  implementation: Address;
  /** keccak256 of the implementation's runtime code. */
  codeHash: Hex;
  pointer: PointerKind;
};

export const VERIFIED_DELEGATORS: readonly VerifiedDelegator[] = [
  { chainId: 42161, name: "EIP7702StatelessDeleGator", implementation: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B", codeHash: "0xa6603bc6f9f203be551ce8fcfe13b7802e3b6574828780b4c4fe05d1768d17de", pointer: "eip7702-designator" },
  { chainId: 42161, name: "HybridDeleGator", implementation: "0x48dBe696A4D990079e039489bA2053B36E8FFEC4", codeHash: "0x3b16f2ea4b4aa051963976148ed03f611006259dd9961137a90adfa6e58337d6", pointer: "erc1967-slot" },
  { chainId: 42161, name: "MultiSigDeleGator", implementation: "0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7", codeHash: "0x518460157dc0de65951b0b00c9fa0edb7afbeb1f08289a006d80db803813faaf", pointer: "erc1967-slot" },
  { chainId: 8453, name: "EIP7702StatelessDeleGator", implementation: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B", codeHash: "0x6af675ac126c441bec5d5013da3331a52e7465fc0d5a662a8708a9f33ce497ba", pointer: "eip7702-designator" },
  { chainId: 8453, name: "HybridDeleGator", implementation: "0x48dBe696A4D990079e039489bA2053B36E8FFEC4", codeHash: "0x0d4c08ee7b169e8f4b5e6fe81f03395f6887a3952c0fd6139efd5cf7a14b4a85", pointer: "erc1967-slot" },
  { chainId: 8453, name: "MultiSigDeleGator", implementation: "0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7", codeHash: "0x89a7e11b8eb1d04d947ea51264132374220dec4aee17ad296bab8227583dd70c", pointer: "erc1967-slot" },
  { chainId: 137, name: "EIP7702StatelessDeleGator", implementation: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B", codeHash: "0x0a0b90e8b2bb4701283c0b44939f18a5292af9ab58e0f1f4a3413fdbdbebcc35", pointer: "eip7702-designator" },
  { chainId: 137, name: "HybridDeleGator", implementation: "0x48dBe696A4D990079e039489bA2053B36E8FFEC4", codeHash: "0xd8b4fd0fcd44ec79c86d8421ca79950e4d2e2b9a3e0b40b258d5d90d03fabef1", pointer: "erc1967-slot" },
  { chainId: 137, name: "MultiSigDeleGator", implementation: "0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7", codeHash: "0x265a74833dc3134f5498b87f4e00bd72703c439530045703d84a50c41b5b4b18", pointer: "erc1967-slot" },
  { chainId: 59144, name: "EIP7702StatelessDeleGator", implementation: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B", codeHash: "0xeef4fc75d341d7b9b0ae6748cb847a4e6558f34e0d9f441b636c39e82b9a6082", pointer: "eip7702-designator" },
  { chainId: 59144, name: "HybridDeleGator", implementation: "0x48dBe696A4D990079e039489bA2053B36E8FFEC4", codeHash: "0x58abdb5dd3ec23a6576e7cc12d745befc09f06cc5a52ea7c613461ef4c63891d", pointer: "erc1967-slot" },
  { chainId: 59144, name: "MultiSigDeleGator", implementation: "0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7", codeHash: "0x92726c725a1e71541b3998f9bfa596c1e5b04914aa596ea448af86a01333d92d", pointer: "erc1967-slot" },
];

/**
 * The one proxy shape seen as a root: 163 bytes of runtime code with this hash (seen on Base at root
 * 0xe6e70ab86D6242cf99e5E02C7d080E9788805831). A proxy root passes only with this exact code AND a listed
 * implementation in its ERC-1967 slot: the slot alone is not enough.
 */
export const PINNED_PROXY = {
  size: 163,
  codeHash: "0x8678a7d794f76a790255c0db52d6276dc7259cc7a211426bca106e5ebb4b1ddf" as Hex,
  seenAt: { chainId: 8453, root: "0xe6e70ab86D6242cf99e5E02C7d080E9788805831" as Address },
} as const;

/** ERC-1967 implementation slot: bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1). */
export const ERC1967_IMPLEMENTATION_SLOT: Hex = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
