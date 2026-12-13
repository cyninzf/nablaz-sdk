// Builders for the DelegationManager assignment tests (dm-assignment-edges, dm-recheck-s252): receipts built from the
// real event and caveat encodings, with the enforcer addresses of the pinned table (src/generated/enforcers.json).

import { concat, encodeAbiParameters, getAbiItem, numberToHex, pad, parseAbiParameters, type Address, type Hex } from "viem";
import {
  DelegationManagerAbi,
  REDEEMED_DELEGATION_TOPIC,
  ROOT_AUTHORITY,
  TRANSFER_TOPIC,
  assignBatchTransfers,
  transferMatch,
  type Caveat,
  type Delegation,
  type ReceiptLogLike,
} from "../../src/delegation";

export const DM: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
export const USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
export const DAI: Address = "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1";
export const A: Address = "0x00000000000000000000000000000000000000a1";
export const B: Address = "0x00000000000000000000000000000000000000b2";
export const C: Address = "0x00000000000000000000000000000000000000c3";
export const X: Address = "0x0000000000000000000000000000000000000e01";
export const Y: Address = "0x0000000000000000000000000000000000000e02";
export const Z: Address = "0x0000000000000000000000000000000000000e03";

const EXACT_EXECUTION: Address = "0x146713078D39eCC1F5338309c28405ccf85Abfbb";
const EXACT_EXECUTION_BATCH: Address = "0x1e141e455d08721Dd5BCDA1BaA6Ea5633Afd5017";
const EXACT_CALLDATA: Address = "0x99F2e9bF15ce5eC84685604836F71aB835DBBdED";
const EXACT_CALLDATA_BATCH: Address = "0x982FD5C86BBF425d7d1451f974192d4525113DfD";
const ERC20_TRANSFER_AMOUNT: Address = "0xf100b0819427117EcF76Ed94B358B1A5b5C6D2Fc";
const ALLOWED_TARGETS: Address = "0x7F20f61b1f09b08D970938F6fa563634d65c4EeB";
const TIMESTAMP: Address = "0x1046bb45C8d673d4ea75321280DB34899413c069";
const ERC20_PERIOD_TRANSFER: Address = "0x474e3Ae7E169e940607cC624Da8A15Eb120139aB";
const ERC20_STREAMING: Address = "0x56c97aE02f233B29fa03502Ecc0457266d9be00e";
const MULTI_TOKEN_PERIOD: Address = "0xFB2f1a9BD76d3701B730E5d69C3219D42D80eBb7";
export const ROUTER: Address = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";
export const NATIVE: Address = "0x0000000000000000000000000000000000000000";

const RD_DATA = getAbiItem({ abi: DelegationManagerAbi, name: "RedeemedDelegation" }).inputs.filter((i) => !("indexed" in i && i.indexed));
const topicOf = (a: Address) => pad(a.toLowerCase() as Hex, { size: 32 });
const cav = (enforcer: Address, terms: Hex): Caveat => ({ enforcer, terms, args: "0x" });

/** ERC-20 transfer(to, amount) calldata. */
export const transferCall = (to: Address, amount: bigint) => concat(["0xa9059cbb", encodeAbiParameters(parseAbiParameters("address, uint256"), [to, amount])]);
const executions = (xs: { target: Address; to: Address; amount: bigint }[]) =>
  encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), [xs.map((x) => ({ target: x.target, value: 0n, callData: transferCall(x.to, x.amount) }))]);

export const exactExecution = (token: Address, to: Address, amount: bigint) => cav(EXACT_EXECUTION, concat([token, numberToHex(0n, { size: 32 }), transferCall(to, amount)]));
export const exactExecutionBatch = (xs: { target: Address; to: Address; amount: bigint }[]) => cav(EXACT_EXECUTION_BATCH, executions(xs));
export const exactCalldata = (to: Address, amount: bigint) => cav(EXACT_CALLDATA, transferCall(to, amount));
export const exactCalldataBatch = (xs: { target: Address; to: Address; amount: bigint }[]) => cav(EXACT_CALLDATA_BATCH, executions(xs));
export const transferAmount = (token: Address, max: bigint) => cav(ERC20_TRANSFER_AMOUNT, concat([token, numberToHex(max, { size: 32 })]));
export const allowedTargets = (targets: Address[]) => cav(ALLOWED_TARGETS, concat(targets));
const u = (n: bigint) => numberToHex(n, { size: 32 });
export const periodTransfer = (token: Address, periodAmount: bigint) => cav(ERC20_PERIOD_TRANSFER, concat([token, u(periodAmount), u(86_400n), u(1n)]));
export const streaming = (token: Address, maxAmount: bigint) => cav(ERC20_STREAMING, concat([token, u(0n), u(maxAmount), u(1n), u(1n)]));
export const multiTokenPeriod = (entries: [Address, bigint][]) => cav(MULTI_TOKEN_PERIOD, concat(entries.flatMap(([t, a]) => [t, u(a), u(86_400n), u(1n)])));
/** One call that is not an ERC-20 transfer: a router call with arbitrary calldata. */
export const exactExecutionCall = (target: Address, callData: Hex) => cav(EXACT_EXECUTION, concat([target, u(0n), callData]));
export const exactExecutionBatchCalls = (xs: { target: Address; callData: Hex }[]) =>
  cav(EXACT_EXECUTION_BATCH, encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), [xs.map((x) => ({ target: x.target, value: 0n, callData: x.callData }))]));
export const SWAP: Hex = "0x4630a0d8000000000000000000000000000000000000000000000000000000000000002a";
export const timestamp = () => cav(TIMESTAMP, concat([numberToHex(0n, { size: 16 }), numberToHex(2n ** 100n, { size: 16 })]));

let salt = 1n;
export const delegation = (delegator: Address, delegate: Address, caveats: Caveat[], authority: Hex = ROOT_AUTHORITY): Delegation => ({
  delegate,
  delegator,
  authority,
  caveats,
  salt: salt++,
  signature: "0x",
});

/** A RedeemedDelegation log as DelegationManager emits it: topic1 the chain's root delegator, topic2 the redeemer. */
export const rd = (logIndex: number, root: Address, redeemer: Address, d: Delegation): ReceiptLogLike => ({
  address: DM,
  topics: [REDEEMED_DELEGATION_TOPIC, topicOf(root), topicOf(redeemer)],
  data: encodeAbiParameters(RD_DATA, [d]),
  logIndex,
});
export const transfer = (logIndex: number, token: Address, from: Address, to: Address, amount: bigint): ReceiptLogLike => ({
  address: token,
  topics: [TRANSFER_TOPIC, topicOf(from), topicOf(to)],
  data: numberToHex(amount, { size: 32 }),
  logIndex,
});

/** transferMatch with the tests' standard tokens (R6). */
export const match = (caveats: Caveat[], t: { token: Address; to: Address; amount: bigint }) => transferMatch(caveats, t, undefined, { standard: STANDARD });

/** [Transfer log, redemption log stored against, assignment, candidates], by Transfer log. */
/** S252 R6: the tests' synthetic USDC and DAI stand for tokens on the verified-standard list (src/standard-tokens.ts
 *  holds the real list), with Base's USDC for the recorded Base receipt; any other token here is off it. */
export const BASE_USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const STANDARD = (token: Address) => [USDC, DAI, BASE_USDC].some((s) => s.toLowerCase() === token.toLowerCase());
export const assigned = (logs: ReceiptLogLike[], at: number, txFrom?: Address) =>
  assignBatchTransfers(logs, DM, at, undefined, undefined, { standard: STANDARD, txFrom })
    .assignments.map((a) => [a.transfer.logIndex, a.redemptionLogIndex, a.assignment, a.candidates] as const)
    .sort((p, q) => p[0] - q[0]);
