// S250: the reader serves both record contracts in one GET /read. On an anvil fork of Arbitrum One, NablaRecordV3 as
// compiled at nablaz-protocol b537f8b (test/fixtures/record-v3/NablaRecordV3.b537f8b.json) is deployed through the
// CREATE2 deployer with the runbook's salt, so it lands at the address the reader is configured with (src/chains.ts,
// RECORD_V3_ARBITRUM). S250 Path A: its runtime code hash there is the deploy sheet's, and the API's chain read
// (src/api/record-v3-deployment.ts) says absent at the pin and deployed after it. Then, on the live NablaRecordV2 and on V3:
//   H (a fresh code-free address) writes one entry about itself on V2 and one on V3, then advances its epoch on V3;
//   G (another) writes one entry about itself on V3 only.
// The indexer runs from scratch over the window and serves; GET /read for H and G must name each entry's emitter
// distinctly, and a record source holding nothing (v1 for H; v1 and V2 for G) is noted for that source only: an
// address with entries on V2 or V3 never reads as having nothing on the record.
// S250 RESERVED_CONSENT_ID (#385): K (a key-held EOA) signs two consents with the sdk's builder, identical but for the
// id. The one under OPENER_CLOSE is refused by the real contract (RESERVED_CONSENT_ID), a correctly signed control
// under another id lands, and the reader indexes the control only: no entry it serves carries the marker as a consent
// id, so OPENER_CLOSE_NOTE never meets one. No mainnet transaction.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BaseError, ContractFunctionRevertedError, concat, createPublicClient, createTestClient, createWalletClient, encodeFunctionData, getAddress, http, keccak256, parseAbi, stringToHex, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { addressId, buildConsentV3, type ConsentV3 } from "@nablaz/sdk/record-v3";
import { OPENER_CLOSE } from "@nablaz/sdk/record-v3-rules";
import { arbitrum } from "viem/chains";
import { NablaRecordV2Abi } from "@nablaz/sdk/abis";
import { CHAINS, RECORD_V3_ARBITRUM } from "../../src/chains";
import { OPENER_CLOSE_NOTE } from "../../src/record-v3";
import { KIND } from "../../src/derive";
import { AUTHORITY_IGNORED } from "../../src/api/read";
import { RECORD_V3_RUNTIME_CODEHASH, recordV3Deployment, type RecordV3Deployment } from "../../src/api/record-v3-deployment";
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
const V3 = getAddress(RECORD_V3_ARBITRUM.address);
const H = getAddress("0x00000000000000000000000000000000005250a1");
const G = getAddress("0x00000000000000000000000000000000005250b2");
const lc = (a: string) => a.toLowerCase();
// K signs, so it is a key-held EOA (a test key, never funded on any chain).
const K_KEY = keccak256(stringToHex("nablaz-sdk S250 fork test K"));
const K = privateKeyToAccount(K_KEY);
const CONTROL_ID = keccak256(stringToHex("S250 control consent"));
// R4 / F11 (S251): J hands its authority to V3 on V2 (IMPLEMENTATION_CHANGED naming IMPL, whose RECORD() is V3), then
// writes V2 authority entries after it. IMPL is set by anvil_setCode: runtime that returns V3 to any call.
const J = getAddress("0x00000000000000000000000000000000005251a1");
const IMPL = getAddress("0x00000000000000000000000000000000005251c0");
const MANDATE_X = getAddress("0x00000000000000000000000000000000005251d0");
const IMPL_RUNTIME = `0x73${V3.slice(2).toLowerCase()}60005260206000f3` as Hex;
const authorityEntry = (kind: Hex, counterparty: Address, policyVersion: number) => ({ ...entry(J, policyVersion), kind, counterparty });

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

const consent = (consentId: Hex, validUntil: bigint): ConsentV3 => ({
  subject: addressId(K.address),
  writer: addressId(H),
  kinds: [ACTION_STATEMENT],
  counterparty: ZERO32,
  scope: ZERO32,
  validAfter: 0n,
  validUntil,
  maxEntries: 1n,
  consentId,
});

type Read = { facts: { source: string; label: string; shape: string; terms: Record<string, any> }[]; notes: string[]; authorityEpoch?: { epoch: string; meaning: string; advances: unknown[] } };

let anvil: Anvil;
let served: Served;
const reads: Record<string, Read> = {};
const preDeployCode: Record<string, Hex | undefined> = {};
/** E: an address nothing was written about; its read carries the V3 coverage note as the served API words it. */
const E = getAddress(keccak256(stringToHex("nablaz-sdk S250 fork test E")).slice(0, 42));
const deployment: { codeHash?: Hex; atPin?: RecordV3Deployment; after?: RecordV3Deployment } = {};
const reserved = { errorName: "" as string | undefined, controlLanded: false };
const handoff = { implRecord: null as Address | null };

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
  preDeployCode[K.address] = await pub.getCode({ address: K.address });
  await test.setBalance({ address: K.address, value: 10n ** 20n });
  for (const a of [H, G, J]) {
    preDeployCode[a] = await pub.getCode({ address: a });
    await test.impersonateAccount({ address: a });
    await test.setBalance({ address: a, value: 10n ** 20n });
  }
  preDeployCode[V3] = await pub.getCode({ address: V3 });

  await send(H, CREATE2_DEPLOYER, concat([SALT, built.initCode]));
  const deployedCode = await pub.getCode({ address: V3 });
  deployment.codeHash = deployedCode ? keccak256(deployedCode) : undefined;
  deployment.atPin = await recordV3Deployment(pub, 42161, V3, BigInt(FORK_BLOCK));
  deployment.after = await recordV3Deployment(pub, 42161, V3, await pub.getBlockNumber({ cacheTime: 0 }));
  await send(H, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [entry(H, 2)] }));
  await send(H, V3, encodeFunctionData({ abi: built.abi, functionName: "write", args: [entry(H, 3)] }));
  await send(G, V3, encodeFunctionData({ abi: built.abi, functionName: "write", args: [entry(G, 3)] }));
  await send(H, V3, encodeFunctionData({ abi: built.abi, functionName: "advanceEpoch", args: [] }));

  // R4 / F11 (S251): before, the hand-off, after.
  await test.setCode({ address: IMPL, bytecode: IMPL_RUNTIME });
  handoff.implRecord = (await pub.readContract({ address: IMPL, abi: parseAbi(["function RECORD() view returns (address)"]), functionName: "RECORD" })) as Address;
  await send(J, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [authorityEntry(KIND.GRANT_SET, MANDATE_X, 1)] }));
  await send(J, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [authorityEntry(KIND.IMPLEMENTATION_CHANGED, IMPL, 2)] }));
  await send(J, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [authorityEntry(KIND.GRANT_SET, MANDATE_X, 3)] }));
  await send(J, V2, encodeFunctionData({ abi: NablaRecordV2Abi, functionName: "write", args: [{ ...authorityEntry(KIND.DEPENDENCY_SET, MANDATE_X, 4), writerAuth: ZERO32 }] }));

  // RESERVED_CONSENT_ID: both consents signed by K at its current epoch (0), the only difference the id.
  const where = { chainId: 42161, record: V3 };
  const until = (await pub.getBlock()).timestamp + 86_400n;
  const signed = async (id: Hex) => {
    const c = consent(id, until);
    const epoch = (await pub.readContract({ address: V3, abi: built.abi, functionName: "authorityEpoch", args: [c.subject] })) as bigint;
    const sig = await K.signTypedData(buildConsentV3(where, c, { subjectEpoch: epoch }) as Parameters<typeof K.signTypedData>[0]);
    return [c, { threshold: 1n, members: [K.address], sigs: [sig] }] as const;
  };
  try {
    await pub.simulateContract({ account: K.address, address: V3, abi: built.abi, functionName: "registerConsent", args: await signed(OPENER_CLOSE) });
    reserved.errorName = "(no revert)";
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    reserved.errorName = r instanceof ContractFunctionRevertedError ? r.data?.errorName : `(other: ${String(e).split("\n")[0]})`;
  }
  const control = await wallet.sendTransaction({ account: K, to: V3, data: encodeFunctionData({ abi: built.abi, functionName: "registerConsent", args: await signed(CONTROL_ID) }), chain: arbitrum });
  reserved.controlLanded = (await pub.waitForTransactionReceipt({ hash: control })).status === "success";
  // eth_blockNumber directly: viem caches getBlockNumber.
  const endBlock = Number(await pub.request({ method: "eth_blockNumber" }));
  // Ponder treats blocks within 180 s of head as unfinalized; one block an hour later puts the window behind it.
  await test.setNextBlockTimestamp({ timestamp: (await pub.getBlock()).timestamp + 3_600n });
  await test.mine({ blocks: 1 });

  served = await indexOnce({ rpcUrl: anvil.url, startBlock: FORK_BLOCK + 1, endBlock, serve: true });
  try {
    for (const a of [H, G, K.address, E, J]) {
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
  it("the compiled b537f8b record lands at the reader's configured address; nothing was there before", () => {
    expect(built.create2.address).toBe(V3);
    expect(preDeployCode[V3] ?? "0x").toBe("0x");
  });
  it("S250 Path A: its runtime code hash is the deploy sheet's, and the chain read says absent at the pin, deployed after", () => {
    expect(deployment.codeHash).toBe(RECORD_V3_RUNTIME_CODEHASH);
    expect(deployment.atPin).toBe("absent");
    expect(deployment.after).toBe("deployed");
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

describe("S250 Path A: the served V3 coverage note after the deploy", () => {
  it("E, with nothing on any record, gets V3's note with no deployment qualifier: the record is deployed at the read's block", () => {
    const notes = reads[E]!.notes.filter((n) => n.startsWith("NablaRecordV3 "));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(new RegExp(`^NablaRecordV3 ${V3} entries about this address: nothing indexed \\(blocks \\d+\\.\\.\\d+\\)$`));
  });
});

describe("RESERVED_CONSENT_ID (#385) on the real contract, and what the reader then serves", () => {
  it("K is code-free at the pin", () => {
    expect(preDeployCode[K.address] ?? "0x").toBe("0x");
  });
  it("a correctly signed consent under OPENER_CLOSE is refused RESERVED_CONSENT_ID", () => {
    expect(reserved.errorName).toBe("RESERVED_CONSENT_ID");
  });
  it("the control, signed the same way under another id, lands", () => {
    expect(reserved.controlLanded).toBe(true);
  });
  it("K's read carries the control's CONSENT_GRANTED, and no entry carries the marker", () => {
    const facts = recordFacts(K.address);
    const granted = facts.filter((f) => f.terms.kindName === "CONSENT_GRANTED");
    expect(granted.map((f) => lc(f.terms.writerAuth))).toEqual([lc(CONTROL_ID)]);
    for (const f of facts) {
      expect(lc(f.terms.writerAuth)).not.toBe(lc(OPENER_CLOSE));
      expect(f.terms.writerAuthNote).toBeUndefined();
    }
  });
});

describe("R4 / F11 (S251): V2 authority after the hand-off to NablaRecordV3, through the indexer", () => {
  it("IMPL's RECORD() is the chain's V3, and J is code-free at the pin", () => {
    expect(handoff.implRecord).toBe(V3);
    expect(preDeployCode[J] ?? "0x").toBe("0x");
  });
  it("the entries before and at the hand-off count; the V2 GRANT_SET and DEPENDENCY_SET after it are kept, flagged and say why", () => {
    const byVersion = new Map(recordFacts(J).map((f) => [String(f.terms.policyVersion), f]));
    expect([...byVersion.keys()].sort()).toEqual(["1", "2", "3", "4"]);
    expect(byVersion.get("1")!.terms.kindName).toBe("GRANT_SET");
    expect(byVersion.get("1")!.terms.authority).toBeUndefined();
    expect(byVersion.get("2")!.terms.kindName).toBe("IMPLEMENTATION_CHANGED");
    expect(byVersion.get("2")!.terms.authority).toBeUndefined();
    expect(byVersion.get("3")!.terms.kindName).toBe("GRANT_SET");
    expect(byVersion.get("3")!.terms.authority).toBe(AUTHORITY_IGNORED);
    expect(byVersion.get("4")!.terms.kindName).toBe("DEPENDENCY_SET");
    expect(byVersion.get("4")!.terms.authority).toBe(AUTHORITY_IGNORED);
  });
});
