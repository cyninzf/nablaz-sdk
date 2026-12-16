// The chain reads behind feedback grounding (R-S191-11, R-S191-16), shared by GET /read and the AFG test.
//
// Plain transfers are not indexed: no source filter can name every rater in advance. They are read at read
// time with eth_getLogs, topic0 = Transfer, topic1 = the rater, any token address, over an explicit block range
// that ends at the feedback block. ERC-721 Transfers (four topics) are dropped. A transfer counts only if its
// recipient is the address bound at the transfer's own block (R-S191-16): getAgentWallet there, else ownerOf
// there. Candidates are the recipients that appear in the agentId's agentWallet history (MetadataSet, s3 §6.4b
// (10)) or owner history (the Identity Registry's ERC-721 Transfer, s3 §6.4b (11)); each candidate's binding is
// read at exactly the transfer's block, never later.

import { getAddress, hexToBigInt, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { IdentityRegistryAbi } from "../external-abis.ts";
import { AGENT_WALLET_KEY_TOPIC } from "../oneliners.ts";
import { TRANSFER_TOPIC } from "../delegation.ts";
import type { Binding, GroundingPayment, RaterTransfer } from "./read.ts";

const ownerOfAbi = parseAbi(["function ownerOf(uint256 tokenId) view returns (address)"]);

const METADATA_SET_TOPIC: Hex = "0x2c149ed548c6d2993cd73efe187df6eccabe4538091b33adbd25fafdb8a1468b";
const ZERO = "0x0000000000000000000000000000000000000000";
const pad32 = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;

type RawLog = { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex; logIndex: Hex; blockTimestamp?: Hex };

/** Every error in a cause chain (viem nests the RPC's answer as `cause`), at most 8 deep. */
function causeChain(e: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (let x = e, d = 0; d < 8 && typeof x === "object" && x !== null; d++, x = (x as { cause?: unknown }).cause) out.push(x as Record<string, unknown>);
  return out;
}

/** A rate limit, quota or capacity refusal: retrying smaller ranges only spends more of it. */
const RATE_LIMIT_TEXT = /rate.?limit|too many requests|request (count|rate)|requests? per (second|minute|day)|credits?|compute units|capacity|throughput|quota/i;
/** A refusal of the range or the result's size. */
const RANGE_TEXT =
  /block range|range (is )?too (large|wide|big)|limited to [\d,]+ (block )?range|exceed(s|ed)? (the )?(max(imum)?|limit) (block )?range|more than [\d,]+ (results|logs|blocks)|too many (results|logs)|response size|query timeout|query returned more than|log(s)? (response|result) (size|limit)/i;

/**
 * S251: an RPC's refusal of a range or a result size (result caps, range caps, a response too large, a query timeout).
 * Only these are worth a smaller range; any other error (auth, a node down) fails at once. S251 B5: a rate limit never
 * splits: an HTTP 429 or a JSON-RPC 429 anywhere in the cause chain, or rate-limit or quota text, is not a range
 * refusal, whatever else it says, and -32005 or "limit exceeded" alone is not enough (providers use both for rate
 * limits); the text must name a range or a result size.
 */
export function isRangeRefusal(e: unknown): boolean {
  const chain = causeChain(e);
  if (chain.some((x) => x.status === 429 || x.code === 429)) return false;
  const text = chain
    .flatMap((x) => [x.message, x.shortMessage, x.details, typeof x.body === "string" ? x.body : x.body ? JSON.stringify(x.body) : undefined])
    .filter((t): t is string => typeof t === "string")
    .concat(typeof e === "string" ? [e] : [])
    .join("\n");
  if (RATE_LIMIT_TEXT.test(text)) return false;
  return RANGE_TEXT.test(text);
}

/** eth_getLogs over [from, to], halving the range whenever the RPC refuses it for its size (isRangeRefusal). */
async function getLogsSplit(client: PublicClient, filter: { address?: Address; topics: (Hex | null)[] }, from: bigint, to: bigint): Promise<RawLog[]> {
  try {
    return (await client.request({
      method: "eth_getLogs",
      params: [{ ...filter, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` } as never],
    })) as RawLog[];
  } catch (e) {
    if (to - from < 1n || !isRangeRefusal(e)) throw e;
    const mid = (from + to) / 2n;
    return [...(await getLogsSplit(client, filter, from, mid)), ...(await getLogsSplit(client, filter, mid + 1n, to))];
  }
}

/** Every ERC-20 Transfer whose sender (topic1) is `from`, in [fromBlock, toBlock]. */
export async function transfersFrom(client: PublicClient, chainId: number, from: Address, fromBlock: bigint, toBlock: bigint): Promise<RaterTransfer[]> {
  const logs = await getLogsSplit(client, { topics: [TRANSFER_TOPIC, pad32(from)] }, fromBlock, toBlock);
  return logs
    .filter((l) => l.topics.length === 3 && (l.data.length - 2) / 2 === 32)
    .map((l) => ({
      chainId,
      token: getAddress(l.address),
      from: getAddress(`0x${l.topics[1]!.slice(26)}`),
      to: getAddress(`0x${l.topics[2]!.slice(26)}`),
      amount: hexToBigInt(l.data),
      block: hexToBigInt(l.blockNumber),
      tx: l.transactionHash,
      logIndex: Number(hexToBigInt(l.logIndex)),
      // S251 B6: the block's time when the RPC includes it in the log (newer nodes do); else the caller reads it.
      ...(typeof l.blockTimestamp === "string" ? { time: hexToBigInt(l.blockTimestamp) } : {}),
    }));
}

/**
 * S251 B6: a qualifying payment's citation with its block's time. Only the payments groundingTransfers kept are timed
 * (never every transfer of the rater); a block is read only when the log did not carry its time, once per block
 * through `cache` (shared across one request).
 */
export async function withPaymentTimes(client: PublicClient, payments: GroundingPayment[], cache: Map<bigint, Promise<bigint>>): Promise<GroundingPayment[]> {
  return Promise.all(
    payments.map(async (p) => {
      if (p.fact.cite.time !== undefined) return p;
      if (!cache.has(p.block)) cache.set(p.block, client.getBlock({ blockNumber: p.block }).then((b) => b.timestamp));
      const time = (await cache.get(p.block)!).toString();
      return { ...p, fact: { ...p.fact, cite: { ...p.fact.cite, time } } };
    }),
  );
}

/** Every address `agentId`'s agentWallet has held up to `toBlock` (MetadataSet with the agentWallet key). */
export async function agentWalletHistory(client: PublicClient, registry: Address, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<Set<string>> {
  const logs = await getLogsSplit(client, { address: registry, topics: [METADATA_SET_TOPIC, pad32(`0x${agentId.toString(16)}`), AGENT_WALLET_KEY_TOPIC] }, fromBlock, toBlock);
  const out = new Set<string>();
  for (const l of logs) {
    // data = abi.encode(string metadataKey, bytes metadataValue); a 20-byte value is a wallet, empty clears.
    const value = l.data.slice(2);
    const off = Number(BigInt(`0x${value.slice(64, 128)}`)) * 2;
    const len = Number(BigInt(`0x${value.slice(off, off + 64)}`));
    if (len === 20) out.add(`0x${value.slice(off + 64, off + 64 + 40)}`.toLowerCase());
  }
  return out;
}

/** getAgentWallet(agentId) at a block; the zero address reads as null. */
export async function walletAt(client: PublicClient, registry: Address, agentId: bigint, blockNumber: bigint): Promise<Address | null> {
  const w = await client.readContract({ address: registry, abi: IdentityRegistryAbi, functionName: "getAgentWallet", args: [agentId], blockNumber });
  return w === ZERO ? null : getAddress(w);
}

/**
 * Every address that has owned `agentId` up to `toBlock` (the Identity Registry's ERC-721 Transfer, topic3), and
 * the identity's mint block: the first of those Transfers from the zero address in [fromBlock, toBlock], or null when
 * none is in the range (then nothing is known about blocks before it).
 */
export async function ownerHistoryAndMint(
  client: PublicClient,
  registry: Address,
  agentId: bigint,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<{ owners: Set<string>; mintBlock: bigint | null }> {
  const logs = await getLogsSplit(client, { address: registry, topics: [TRANSFER_TOPIC, null, null, pad32(`0x${agentId.toString(16)}`)] }, fromBlock, toBlock);
  const owners = new Set<string>();
  let mintBlock: bigint | null = null;
  for (const l of logs) {
    if (l.topics.length !== 4) continue;
    owners.add(`0x${l.topics[2]!.slice(26)}`.toLowerCase());
    const b = hexToBigInt(l.blockNumber);
    if (`0x${l.topics[1]!.slice(26)}`.toLowerCase() === ZERO && (mintBlock === null || b < mintBlock)) mintBlock = b;
  }
  owners.delete(ZERO);
  return { owners, mintBlock };
}

/** Every address that has owned `agentId` up to `toBlock` (the Identity Registry's ERC-721 Transfer, topic3). */
export async function ownerHistory(client: PublicClient, registry: Address, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<Set<string>> {
  return (await ownerHistoryAndMint(client, registry, agentId, fromBlock, toBlock)).owners;
}

/**
 * R-S191-16 at one block: getAgentWallet, else ownerOf; "none" when ownerOf reverts with the registry's
 * ERC721NonexistentToken (the identity did not exist). Any other failure is thrown: a read that cannot be made.
 * `mintBlock` (R-S214-5, S213 A2): the identity's mint block when known. Before it the identity did not exist, so
 * ownerOf there can only revert with ERC721NonexistentToken; that call is not issued and the binding is "none", the
 * answer the revert gives. getAgentWallet is still read first, as at every block. At and after the mint block, and
 * whenever it is unknown (null/undefined), nothing changes.
 */
export async function bindingAt(client: PublicClient, registry: Address, agentId: bigint, blockNumber: bigint, mintBlock?: bigint | null): Promise<Binding> {
  const wallet = await walletAt(client, registry, agentId, blockNumber);
  if (wallet) return { kind: "agentWallet", address: wallet };
  if (mintBlock != null && blockNumber < mintBlock) return { kind: "none" };
  try {
    const owner = await client.readContract({ address: registry, abi: ownerOfAbi, functionName: "ownerOf", args: [agentId], blockNumber });
    return { kind: "owner", address: getAddress(owner) };
  } catch (e) {
    // ERC721NonexistentToken(uint256): selector 0x7e273289, in the message or any field of the error and its causes.
    // viem errors carry the call's args (BigInt): serialize them as strings, so any other error is rethrown as is
    // (row O).
    if (/0x7e273289/.test(String((e as { message?: string }).message ?? e)) || /0x7e273289/.test(JSON.stringify(e, (k, v) => (typeof v === "bigint" ? v.toString() : v)))) return { kind: "none" };
    throw e;
  }
}

/**
 * Every address the agentId has been bound to up to `toBlock` (its agentWallet history and its owner history), and
 * its mint block from the same owner logs (ownerHistoryAndMint): no extra RPC call.
 */
export async function boundHistoryAndMint(
  client: PublicClient,
  registry: Address,
  agentId: bigint,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<{ bound: Set<string>; mintBlock: bigint | null }> {
  const [w, o] = await Promise.all([agentWalletHistory(client, registry, agentId, fromBlock, toBlock), ownerHistoryAndMint(client, registry, agentId, fromBlock, toBlock)]);
  return { bound: new Set([...w, ...o.owners]), mintBlock: o.mintBlock };
}

/** Every address the agentId has been bound to up to `toBlock`: its agentWallet history and its owner history. */
export async function boundHistory(client: PublicClient, registry: Address, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<Set<string>> {
  return (await boundHistoryAndMint(client, registry, agentId, fromBlock, toBlock)).bound;
}

/**
 * The binding at each candidate transfer's own block, for transfers whose recipient is in `candidates`. Returns
 * the lookup groundingTransfers takes; a block with no candidate transfer reads as undefined. `mintBlock`: as
 * bindingAt (boundHistoryAndMint gives it).
 */
export async function bindingsAtTransferBlocks(
  client: PublicClient,
  registry: Address,
  agentId: bigint,
  transfers: RaterTransfer[],
  candidates: Set<string>,
  mintBlock?: bigint | null,
): Promise<(block: bigint) => Binding | undefined> {
  const at = new Map<bigint, Binding>();
  for (const t of transfers) {
    if (!candidates.has(t.to.toLowerCase()) || at.has(t.block)) continue;
    at.set(t.block, await bindingAt(client, registry, agentId, t.block, mintBlock));
  }
  return (block) => at.get(block);
}
