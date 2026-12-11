// S250: the reader serves both record contracts in one GET /read. On an anvil fork of Arbitrum One, NablaRecordV3 as
// compiled at nablaz-protocol b537f8b (test/fixtures/record-v3/NablaRecordV3.b537f8b.json) is deployed through the
// CREATE2 deployer with the runbook's salt, so it lands at the placeholder address the reader is configured with
// (src/chains.ts). Then, on the live NablaRecordV2 and on V3:
//   H (a fresh code-free address) writes one entry about itself on V2 and one on V3, then advances its epoch on V3;
//   G (another) writes one entry about itself on V3 only.
// The indexer runs from scratch over the window and serves; GET /read for H and G must name each entry's emitter
// distinctly, and a record source holding nothing (v1 for H; v1 and V2 for G) is noted for that source only: an
// address with entries on V2 or V3 never reads as having nothing on the record. No mainnet transaction.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { concat, createPublicClient, createTestClient, createWalletClient, encodeFunctionData, getAddress, http, keccak256, stringToHex, type Abi, type Address, type Hex } from "viem";
import { arbitrum } from "viem/chains";
import { NablaRecordV2Abi } from "@nablaz/sdk/abis";
import { CHAINS, RECORD_V3_PLACEHOLDER } from "../../src/chains";
import { OPENER_CLOSE_NOTE } from "../../src/record-v3";
import { indexOnce, startAnvil, type Anvil, type Served } from "./harness";

// After V3's start block (531,718,896, the spec's pin) so its source is in the window; the block the spec's own
// re-pin read used (record-v3.md §R3-2).
const FORK_BLOCK = 532_136_327;
const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const SALT = keccak256(stringToHex("NablaZ.NablaRecordV3.v1"));
const ZERO32: Hex = `0x${"0".repeat(64)}`;
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const ACTION_STATEMENT = keccak256(stringToHex("ACTION_STATEMENT"));

const built = JSON.parse(readFileSync(new URL("../fixtures/record-v3/NablaRecordV3.b537f8b.json", import.meta.url), "utf8")) as { abi: Abi; initCode: Hex; create2: { address: Address } };
const V1 = getAddress(CHAINS[42161]!.nabla.NablaRecord!);
const V2 = getAddress(CHAINS[42161]!.nabla.NablaRecordV2!);
const V3 = getAddress(RECORD_V3_PLACEHOLDER.address);
const H = getAddress("0x00000000000000000000000000000000005250a1");
const G = getAddress("0x00000000000000000000000000000000005250b2");
const lc = (a: string) => a.toLowerCase();

const entry = (subject: Address, policyVersion: number) => ({
  subject,
  kind: ACTION_STATEMENT,
  writerAuth: ZERO32,
  counterparty: ZERO,
  counterpartyAuth: ZERO32,
  policyHash: ZERO32,
  policyVersion,
  asset: ZERO,
  amount: 0n,
  amountCommitment: ZERO32,
  obligationRef: ZERO32,
  source: ZERO32,
});

type Read = { facts: { source: string; label: string; shape: string; terms: Record<string, any> }[]; notes: string[]; authorityEpoch?: { epoch: string; meaning: string; advances: unknown[] } };

let anvil: Anvil;
let served: Served;
const reads: Record<string, Read> = {};
const preDeployCode: Record<string, Hex | undefined> = {};

beforeAll(async () => {
  anvil = await startAnvil(FORK_BLOCK);
  const transport = http(anvil.url);
  const pub = createPublicClient({ chain: arbitrum, transport });
  const test = createTestClient({ chain: arbitrum, mode: "anvil", transport });
  const wallet = createWalletClient({ chain: arbitrum, transport });
  const send = async (from: Address, to: Address, data: Hex) => {
    const hash = await wallet.sendTransaction({ account: from, to, data, chain: arbitrum });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`tx reverted: ${hash}`);
    return r;
  };
  for (const a of [H, G]) {
    preDeployCode[a] = await pub.getCode({ address: a });
    await test.impersonateAccount({ address: a });
    await test.setBalance({ address: a, value: 10n ** 20n });
  }
  preDeployCode[V3] = await pub.getCode({ address: V3 });

  await send(H, CREATE2_DEPLOYER, concat([SALT, built.initCode]));
  await send(H, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [entry(H, 2)] }));
  await send(H, V3, encodeFunctionData({ abi: built.abi, functionName: "write", args: [entry(H, 3)] }));
  await send(G, V3, encodeFunctionData({ abi: built.abi, functionName: "write", args: [entry(G, 3)] }));
  await send(H, V3, encodeFunctionData({ abi: built.abi, functionName: "advanceEpoch", args: [] }));
  // eth_blockNumber directly: viem caches getBlockNumber.
  const endBlock = Number(await pub.request({ method: "eth_blockNumber" }));
  // Ponder treats blocks within 180 s of head as unfinalized; one block an hour later puts the window behind it.
  await test.setNextBlockTimestamp({ timestamp: (await pub.getBlock()).timestamp + 3_600n });
  await test.mine({ blocks: 1 });

  served = await indexOnce({ rpcUrl: anvil.url, startBlock: FORK_BLOCK + 1, endBlock, serve: true });
  try {
    for (const a of [H, G]) {
      const r = await fetch(`${served.url}/read/42161/${a}`);
      if (r.status !== 200) throw new Error(`/read ${a}: ${r.status} ${await r.text()}`);
      reads[a] = (await r.json()) as Read;
    }
  } finally {
    await served.stop();
  }
}, 30 * 60_000);

afterAll(async () => {
  await anvil?.stop();
});

const recordFacts = (a: Address) => reads[a]!.facts.filter((f) => f.source === "nablaz:record");

describe("setup", () => {
  it("the compiled b537f8b record lands at the reader's placeholder address; nothing was there before", () => {
    expect(built.create2.address).toBe(V3);
    expect(preDeployCode[V3] ?? "0x").toBe("0x");
  });
  it("both holders are code-free at the pin", () => {
    expect(preDeployCode[H] ?? "0x").toBe("0x");
    expect(preDeployCode[G] ?? "0x").toBe("0x");
  });
});

describe("GET /read: a V2 entry and a V3 entry about one holder, in one read", () => {
  it("H has exactly two record facts, one from V2 and one from V3, each naming its emitter", () => {
    const facts = recordFacts(H);
    expect(facts.map((f) => lc(f.terms.emitter)).sort()).toEqual([lc(V2), lc(V3)].sort());
    for (const f of facts) {
      expect(f.terms.kindName).toBe("ACTION_STATEMENT");
      expect(lc(f.terms.subject ?? H)).toBe(lc(H));
      expect(lc(f.terms.writer)).toBe(lc(H));
    }
    // seq is per emitter: each is seq 0 on its own record, two different entries.
    expect(facts.map((f) => String(f.terms.seq))).toEqual(["0", "0"]);
    // V3 fields on the V3 fact only (R1); policyVersion shows which write each fact is.
    const v3 = facts.find((f) => lc(f.terms.emitter) === lc(V3))!;
    const v2 = facts.find((f) => lc(f.terms.emitter) === lc(V2))!;
    expect(String(v3.terms.policyVersion)).toBe("3");
    expect(String(v2.terms.policyVersion)).toBe("2");
    expect(v3.terms.evidence).toBeDefined();
    expect(v2.terms.evidence).toBeUndefined();
    expect(v3.terms.writerAuthNote).toBeUndefined();
    expect(OPENER_CLOSE_NOTE).toBeTruthy();
  });

  it("both are H's self-statements (f): no grounded label from V3, none from a non-account on V2", () => {
    for (const f of recordFacts(H)) expect(f.shape).toBe("f");
  });

  it("only v1 is noted as holding nothing; V2 and V3 are not", () => {
    const notes = reads[H]!.notes;
    expect(notes.some((n) => n.startsWith(`NablaRecord ${V1} entries about this address: nothing indexed`))).toBe(true);
    expect(notes.some((n) => n.includes(V2) || n.toLowerCase().includes(lc(V2)))).toBe(false);
    expect(notes.some((n) => n.includes(V3) || n.toLowerCase().includes(lc(V3)))).toBe(false);
  });

  it("H's authority epoch is 1, from its AuthorityEpochAdvanced, with the sdk's meaning", () => {
    const e = reads[H]!.authorityEpoch!;
    expect(e.epoch).toBe("1");
    expect(e.advances).toHaveLength(1);
    expect(e.meaning).toMatch(/Nothing on the record changed/);
  });
});

describe("GET /read: an address v1 and V2 hold nothing for, V3 holds an entry", () => {
  it("G's one record fact is V3's", () => {
    expect(recordFacts(G).map((f) => lc(f.terms.emitter))).toEqual([lc(V3)]);
  });
  it("v1 and V2 are each noted for themselves; V3 is not; nothing reads as an empty record", () => {
    const notes = reads[G]!.notes;
    expect(notes.some((n) => n.startsWith(`NablaRecord ${V1} entries about this address: nothing indexed`))).toBe(true);
    expect(notes.some((n) => n.startsWith(`NablaRecordV2 ${V2} entries about this address: nothing indexed`))).toBe(true);
    expect(notes.some((n) => n.toLowerCase().includes(lc(V3)))).toBe(false);
    expect(recordFacts(G).length).toBe(1);
  });
  it("G advanced no epoch: none is stated", () => {
    expect(reads[G]!.authorityEpoch).toBeUndefined();
  });
});
