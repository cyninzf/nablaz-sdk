// R11 (S253) measurement: run the verified-account rule over a block window of DelegationManager redemptions and
// compare the reader's assignment with and without it. Per chain: redemptions read, roots, pass, fail per check; how
// many Transfers lose terms (lowered) and how many rise (raised, which must be 0); R11's extra RPC calls per
// redemption and its cache hit rate. Prints counts only; never an RPC URL.
//
// Usage, from packages/reader, with the chain's RPC variable set (src/chains.ts CHAINS[<id>].rpcEnv; Arbitrum One and Base
// only):
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/r11-measure.ts <chainId> <fromBlock> <toBlock> [out.json]

import { writeFileSync } from "node:fs";
import { createPublicClient, http, toHex, type Address, type Hex } from "viem";
import { REDEEMED_DELEGATION_TOPIC, assignBatchTransfers, decodeRedeemedDelegation, type ReceiptLogLike, type TransferAssignment } from "../src/delegation.ts";
import { assignmentEvidenceForTx } from "../src/standard-tokens.ts";
import { shapeOfDelegation, LABEL } from "../src/labels.ts";
import { DELEGATION_MANAGER } from "../src/verified-delegators.ts";
import { R11_STATS, resetR11, verifyRoots, type R11Verdict } from "../src/verified-root.ts";
import { CHAINS } from "../src/chains.ts";

// The two chains R11 is measured on, their RPC variable names from the canonical module (scripts/check-env-names.sh).
const RPC: Record<number, string> = Object.fromEntries([42161, 8453].map((id) => [id, Object.values(CHAINS).find((c) => c.chainId === id)!.rpcEnv]));
const [chainArg, fromArg, toArg, outPath] = process.argv.slice(2);
const chainId = Number(chainArg);
const from = BigInt(fromArg!);
const to = BigInt(toArg!);
const url = process.env[RPC[chainId]!];
if (!url) throw new Error(`${RPC[chainId]} is not set`);
const client = createPublicClient({ transport: http(url, { retryCount: 4, retryDelay: 500 }) });
const clean = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!.replace(/https?:\/\/\S+/g, "<rpc>");

/** Every RedeemedDelegation from the manager in [a, b], halving the range when the RPC refuses it. */
async function redemptionLogs(a: bigint, b: bigint): Promise<any[]> {
  try {
    return (await client.request({ method: "eth_getLogs", params: [{ address: DELEGATION_MANAGER, fromBlock: toHex(a), toBlock: toHex(b), topics: [REDEEMED_DELEGATION_TOPIC] }] })) as any[];
  } catch (e) {
    if (a === b) throw e;
    const m = (a + b) / 2n;
    return [...(await redemptionLogs(a, m)), ...(await redemptionLogs(m + 1n, b))];
  }
}

const logs: any[] = [];
for (let a = from; a <= to; a += 10_000n) logs.push(...(await redemptionLogs(a, a + 9_999n > to ? to : a + 9_999n)));
const byTx = new Map<string, any[]>();
for (const l of logs) byTx.set(l.transactionHash, [...(byTx.get(l.transactionHash) ?? []), l]);
console.log(`chain ${chainId} blocks ${from}..${to}: ${logs.length} RedeemedDelegation in ${byTx.size} txs`);

resetR11();
const RANK: Record<string, number> = { terms: 2, possible: 1, ambiguous: 0, "unverified-root": 0 };
const perEvent: { tx: string; logIndex: number; root: string; hop: string; verdict: R11Verdict; labelBefore: string }[] = [];
const transfers = { total: 0, lowered: 0, raised: 0, termsBefore: 0, termsAfter: 0, possibleBefore: 0, possibleAfter: 0, termsLost: 0, possibleLost: 0 };
const errors: string[] = [];

async function oneTx(hash: string, events: any[]) {
  const receipt = await client.getTransactionReceipt({ hash: hash as Hex });
  const tx = await client.getTransaction({ hash: hash as Hex });
  const rlogs: ReceiptLogLike[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
  const block = receipt.blockNumber;
  // As the indexer does: every RedeemedDelegation handler of the tx runs verifyRoots (the cache answers the repeats).
  let verdicts: ReadonlyMap<string, R11Verdict> = new Map();
  for (const _ of events) verdicts = await verifyRoots(client as never, { chainId, manager: DELEGATION_MANAGER, blockNumber: block, blockHash: receipt.blockHash, tx: { hash: hash as Hex, to: tx.to, input: tx.input }, logs: rlogs });
  // As the indexer does (S254 relay 5, item 3): every handler reads the token evidence through the per-tx memo.
  let evidence!: Awaited<ReturnType<typeof assignmentEvidenceForTx>>;
  for (const _ of events) evidence = await assignmentEvidenceForTx(client as never, chainId, { number: block, hash: receipt.blockHash }, { hash: hash as Hex, from: tx.from }, rlogs);
  const verdictOf = (r: Address): R11Verdict => verdicts.get(r.toLowerCase()) ?? { pass: false, reason: "incomplete", detail: "no verdict" };
  const seen = new Map<number, [TransferAssignment, TransferAssignment]>();
  for (const e of events) {
    const li = Number(e.logIndex);
    const rd = decodeRedeemedDelegation(rlogs.find((l) => l.logIndex === li)!);
    perEvent.push({ tx: hash, logIndex: li, root: rd.rootDelegator.toLowerCase(), hop: rd.delegation.authority.toLowerCase().startsWith("0xffffffff") ? "root" : "child", verdict: verdictOf(rd.rootDelegator), labelBefore: shapeOfDelegation(rd.delegation.caveats).label });
    const before = assignBatchTransfers(rlogs, DELEGATION_MANAGER, li, undefined, undefined, evidence).assignments;
    const after = assignBatchTransfers(rlogs, DELEGATION_MANAGER, li, undefined, undefined, { ...evidence, rootCheck: verdictOf }).assignments;
    before.forEach((b, k) => seen.has(b.transfer.logIndex) || seen.set(b.transfer.logIndex, [b, after[k]!]));
  }
  for (const [b, a] of seen.values()) {
    transfers.total++;
    if (b.assignment === "terms") transfers.termsBefore++;
    if (a.assignment === "terms") transfers.termsAfter++;
    if (b.assignment === "possible") transfers.possibleBefore++;
    if (a.assignment === "possible") transfers.possibleAfter++;
    if (RANK[a.assignment]! < RANK[b.assignment]!) transfers.lowered++;
    if (RANK[a.assignment]! > RANK[b.assignment]! || (a.assignment === "terms" && b.redemptionLogIndex !== a.redemptionLogIndex)) transfers.raised++;
    if (b.assignment === "terms" && a.assignment !== "terms") transfers.termsLost++;
    if (b.assignment === "possible" && a.assignment !== "possible") transfers.possibleLost++;
  }
}

const queue = [...byTx.entries()];
const started = Date.now();
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        await oneTx(job[0], job[1]);
      } catch (e) {
        errors.push(`${job[0]}: ${clean(e)}`);
      }
    }
  }),
);

const count = <T,>(xs: T[], key: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => ((m[key(x)] = (m[key(x)] ?? 0) + 1), m), {});
const reasonOf = (v: R11Verdict) => (v.pass ? "pass" : v.reason);
const roots = new Map<string, Set<string>>();
for (const e of perEvent) roots.set(e.root, new Set([...(roots.get(e.root) ?? []), reasonOf(e.verdict)]));
const rootClass = (s: Set<string>) => (s.size === 1 ? [...s][0]! : `mixed(${[...s].sort().join("+")})`);
const totalCalls = Object.values(R11_STATS.calls).reduce((a, b) => a + b, 0);
const hits = Object.values(R11_STATS.hits).reduce((a, b) => a + b, 0);
const misses = Object.values(R11_STATS.misses).reduce((a, b) => a + b, 0);
const out = {
  chainId,
  window: [String(from), String(to)],
  redemptionsRead: perEvent.length,
  rootLinks: perEvent.filter((e) => e.hop === "root").length,
  txs: byTx.size,
  roots: roots.size,
  redemptionsByCheck: count(perEvent, (e) => reasonOf(e.verdict)),
  rootsByCheck: count([...roots.values()], rootClass),
  failDetail: count(perEvent.filter((e) => !e.verdict.pass), (e) => (e.verdict as { detail: string }).detail),
  incompleteByFailure: count(perEvent.filter((e) => !e.verdict.pass && e.verdict.reason === "incomplete"), (e) => `${(e.verdict as { failure?: string }).failure ?? "none"}:${(e.verdict as { read?: string }).read ?? "none"}`),
  redemptionLabelsLowered: perEvent.filter((e) => !e.verdict.pass && e.labelBefore !== LABEL.c).length,
  transfers,
  rpc: { r11Calls: R11_STATS.calls, r11CallsTotal: totalCalls, perRedemption: +(totalCalls / Math.max(perEvent.length, 1)).toFixed(3), perTx: +(totalCalls / Math.max(byTx.size, 1)).toFixed(3) },
  cache: { hits: R11_STATS.hits, misses: R11_STATS.misses, hitRate: +(hits / Math.max(hits + misses, 1)).toFixed(4) },
  skippedAuthorizations: R11_STATS.skippedAuthorizations,
  errors,
  seconds: Math.round((Date.now() - started) / 1000),
};
console.log(JSON.stringify(out, null, 1));
if (outPath) writeFileSync(outPath, JSON.stringify({ ...out, events: perEvent.map((e) => ({ ...e, verdict: reasonOf(e.verdict) })) }, null, 1) + "\n");
