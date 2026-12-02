#!/usr/bin/env node
// S237 8004 Phase 1b: verification reads of agentId 1650 on eip155:42161, read only (eth_getLogs, eth_getTransaction,
// eth_getTransactionReceipt, eth_getBlock, eth_call at the latest block and at one archive block). Nothing is signed or
// sent. The findings are recorded in docs/runbooks/hosted-read.md, "agentId 1650: identity record and at-block test
// (S237, 2026-12-02)". The output from that run is 8004-verify-out.txt beside this file, with RPC hosts masked.
//
//   node docs/measurements/s237/8004-verify.mjs   with the env var named by CHAINS[42161].rpcEnv
//                                                 (packages/reader/src/chains.ts) set to an archive-capable RPC.
//
// V1: every registry log naming agentId 1650, from its mint block to the head, each with its block time, tx sender
//     and decoded call.
// V2: getAgentWallet(1650) and ownerOf(1650) at block 518234369, the block of the record's single vault_payment row
//     as the reader serves it (GET /read/42161/0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c, cite.block).
// V4: ownerOf, getAgentWallet, tokenURI, registry owner() and getVersion() at the head.
// (V3, the served file's bytes against the committed file, was a curl, sha256sum and cmp; its result is in the runbook.)
// Changes from the script that produced the output, neither touching a read:
// - viem is imported relative to the repository, not from an absolute path;
// - the RPC env name is resolved from packages/reader/src/chains.ts (CHAINS[42161].rpcEnv), not written out
//   (scripts/check-env-names.sh; the s234-attribution-feasibility.mjs form).
const V = new URL("../../../packages/reader/node_modules/viem/_esm/index.js", import.meta.url).href;
const { createPublicClient, http, parseAbi, parseAbiItem, decodeEventLog, decodeFunctionData, pad, toHex } = await import(V);
const REG = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const ID = 1650n;
const { execFileSync } = await import("node:child_process");
const rpcEnv = execFileSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e",
  `const { CHAINS } = await import(${JSON.stringify(new URL("../../../packages/reader/src/chains.ts", import.meta.url).pathname)}); process.stdout.write(CHAINS[42161].rpcEnv);`]).toString();
if (!process.env[rpcEnv]) throw new Error(`${rpcEnv} is not set`);
const arb = createPublicClient({ transport: http(process.env[rpcEnv]) });
const abi = parseAbi([
  "function getVersion() pure returns (string)", "function owner() view returns (address)",
  "function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)", "function getAgentWallet(uint256) view returns (address)",
  "function register() returns (uint256)", "function register(string agentURI) returns (uint256)",
  "function register(string agentURI, (string metadataKey, bytes metadataValue)[] metadata) returns (uint256)",
  "function setAgentURI(uint256 agentId, string newURI)", "function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)",
  "function unsetAgentWallet(uint256 agentId)", "function setMetadata(uint256 agentId, string metadataKey, bytes metadataValue)",
  "function transferFrom(address,address,uint256)", "function safeTransferFrom(address,address,uint256)", "function safeTransferFrom(address,address,uint256,bytes)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue)",
  "event URIUpdated(uint256 indexed agentId, string newURI, address indexed updatedBy)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
]);
const iso = (ts) => new Date(Number(ts) * 1000).toISOString();
const j = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
const safe = async (p) => { try { return await p; } catch (e) { return `REVERT: ${String(e.shortMessage ?? e.message).split("\n")[0]}`; } };

// ── V1: every event naming agentId 1650, from the chain ──
const head = await arb.getBlockNumber();
const regTx = await arb.getTransactionReceipt({ hash: "0x8b557287171326abe268a6482590bfdffa6ed6be20d051aa226368905367d6c4" });
const FROM = regTx.blockNumber; // nothing can name 1650 before its mint
const idTopic = pad(toHex(ID), { size: 32 });
const logs = [];
let step = 2_000_000n;
for (let b = FROM; b <= head; ) {
  const to = b + step - 1n > head ? head : b + step - 1n;
  try {
    const raw = await Promise.all([
      arb.request({ method: "eth_getLogs", params: [{ address: REG, fromBlock: toHex(b), toBlock: toHex(to), topics: [null, idTopic] }] }), // Registered, MetadataSet, URIUpdated
      arb.request({ method: "eth_getLogs", params: [{ address: REG, fromBlock: toHex(b), toBlock: toHex(to), topics: [null, null, null, idTopic] }] }), // Transfer, Approval
    ]);
    logs.push(...raw.flat());
    b = to + 1n;
  } catch (e) {
    if (step <= 10_000n) throw e;
    step /= 4n;
  }
}
console.log(`V1 scan: registry ${REG} on 42161, topics naming agentId ${ID}, blocks ${FROM}..${head} (final chunk size ${step})`);
const blocks = new Map();
for (const l of logs.sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)))) {
  const bn = BigInt(l.blockNumber);
  if (!blocks.has(bn)) blocks.set(bn, (await arb.getBlock({ blockNumber: bn })).timestamp);
  let ev;
  try { ev = decodeEventLog({ abi, data: l.data, topics: l.topics }); } catch { ev = { eventName: `undecoded ${l.topics[0]}` }; }
  const tx = await arb.getTransaction({ hash: l.transactionHash });
  let call;
  try { const d = decodeFunctionData({ abi, data: tx.input }); call = `${d.functionName}(${j(d.args).slice(1, -1).slice(0, 160)})`; } catch { call = `selector ${tx.input.slice(0, 10)} (to ${tx.to})`; }
  console.log(`  block ${bn} ${iso(blocks.get(bn))} tx ${l.transactionHash} log ${Number(BigInt(l.logIndex))}: ${ev.eventName} ${j(ev.args ?? {})} | from ${tx.from} call ${call}`);
}
console.log(`  events: ${logs.length}`);

// ── V2: at-block binding at the vault_payment's block (from the reader: cite.block 518234369) ──
const PAY = 518234369n;
const payTx = await arb.getTransactionReceipt({ hash: "0x0ce09b201fd76ec8b439a23ef71b2204996c6ec57381d64495d77d7afb643ee0" });
console.log(`\nV2: vault_payment tx block (receipt) ${payTx.blockNumber}, status ${payTx.status}, ts ${iso((await arb.getBlock({ blockNumber: payTx.blockNumber })).timestamp)}`);
for (const b of [PAY]) {
  console.log(`  at block ${b}: getAgentWallet(1650) = ${await safe(arb.readContract({ address: REG, abi, functionName: "getAgentWallet", args: [ID], blockNumber: b }))}`);
  console.log(`  at block ${b}: ownerOf(1650) = ${await safe(arb.readContract({ address: REG, abi, functionName: "ownerOf", args: [ID], blockNumber: b }))}`);
}
console.log(`  register block ${regTx.blockNumber} minus payment block ${PAY} = ${regTx.blockNumber - PAY} blocks`);

// ── V4: the current map ──
const now = await arb.getBlockNumber();
console.log(`\nV4 at block ${now}:`);
for (const [f, args] of [["ownerOf", [ID]], ["getAgentWallet", [ID]], ["tokenURI", [ID]], ["owner", []], ["getVersion", []]])
  console.log(`  ${f}(${args.join(",")}) = ${await safe(arb.readContract({ address: REG, abi, functionName: f, args, blockNumber: now }))}`);
