// R-D2B-2 as corrected by R-S191-11/12, end to end on an anvil fork of Arbitrum One, against the live permanent
// stack and the live ERC-8004 registries. A fork-only key W registers an agentId (its agentWallet is W).
//   1. A second rater R rates with no payment: not grounded.
//   2. A NablaZ account A (live factory, fork-only controller) rates before paying: not grounded.
//   3. A pays W 0.01 USDC from a grantee vault, then rates: grounded, the vault payment keeps its label.
//   4. R pays W 0.01 USDC by a plain transfer, then rates: grounded, (c) direct transfer (R-S191-11).
//   5. W transfers the identity away (the agentWallet clears), then R rates again: still grounded, because the
//      address is resolved at the payment block; "wallet at feedback: cleared" is reported beside it (R-S191-12).
//   6. R pays the new owner (no agentWallet), then rates: grounded, binding "owner, no agentWallet" (R-S191-16).
//   7. R pays P2; only then is a second identity minted and moved to P2; R rates it. GET /read of P2 (an owner,
//      never an agentWallet): not grounded, "identity did not exist at the payment block" (R-S191-16).
// GET /read of W must never carry a feedback's value, decimals, tags or URIs. No mainnet transaction.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  concat,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  hashTypedData,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  stringToHex,
  toFunctionSelector,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { arbitrum } from "viem/chains";
import { ARBITRUM_ONE } from "@nablaz/sdk/addresses";
import { NablaAccountFactoryPermanentAbi, NablaAccountV3_1Abi, NablaRecordAbi } from "@nablaz/sdk/abis";
import { TRANSFER_WITH_AUTHORIZATION_TYPES, granteeVaultSigner } from "@nablaz/sdk";
import { CHAINS } from "../../src/chains";
import { utcOf } from "../../src/api/utc";
import { FUNDING_BASIS } from "../../src/api/read";
import { indexOnce, startAnvil, type Anvil, type Served } from "./harness";

const C = ARBITRUM_ONE.contracts;
const FORK_BLOCK = 517_955_000;
const USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const WHALE: Address = "0x724dc807b04555b71ed48a6896b6F41593b8C637";
const IDENTITY = CHAINS[42161]!.external.IdentityRegistry!;
const REPUTATION = CHAINS[42161]!.external.ReputationRegistry!;
const PAY_ACTION_KEY = keccak256(concat([USDC, toFunctionSelector("transfer(address,uint256)")]));
const USDC_DOMAIN = { name: "USD Coin", version: "2", chainId: 42161, verifyingContract: USDC } as const;
// Distinctive values that must never appear in a read.
const LEAKS = { value: 7_777_777n, tag1: "zz-leak-tag-one", tag2: "zz-leak-tag-two", endpoint: "https://zz-leak-endpoint.example", uri: "ipfs://zz-leak-feedback-uri" };

const key = (s: string) => privateKeyToAccount(keccak256(stringToHex(`nablaz grounding fork ${s}`)));
const agentOwner = key("agent wallet W");
const controller = key("account A controller");
const grantee = key("vault grantee");
const otherRater = key("second rater");
const newOwner = key("identity's next owner");
const laterOwner = key("second identity's owner P2");

const identityAbi = parseAbi([
  "function register() returns (uint256)",
  "function transferFrom(address from, address to, uint256 tokenId)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
]);
const feedbackAbi = parseAbi([
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
]);
const usdcAbi = parseAbi([
  "function transfer(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
]);

let anvil: Anvil;
let pub: PublicClient;
let wallet: ReturnType<typeof createWalletClient>;
let served: Served;
let body: string;
let read: any;
const S = {} as { A: Address; agentId: bigint; agentId2: bigint; grantId: Hex; vault: Address; feedbackTx: Record<string, Hex>; settleTx: Hex; plainTx: Hex; ownerPayTx: Hex; endBlock: number };
let body2: string;
let read2: any;
/** GET /read of the NablaZ account A, and GET /feed over the whole window (R-S213-1), while served. */
let readA: any;
let feed: any;

const send = async (from: Address | PrivateKeyAccount, to: Address, data: Hex) => {
  const r = await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ account: from, to, data, chain: arbitrum }) });
  if (r.status !== "success") throw new Error(`reverted: ${r.transactionHash}`);
  return r;
};
const feedbackData = (agentId: bigint) =>
  encodeFunctionData({ abi: feedbackAbi, functionName: "giveFeedback", args: [agentId, LEAKS.value, 2, LEAKS.tag1, LEAKS.tag2, LEAKS.endpoint, LEAKS.uri, zeroHash] });
/** A's controller calls `target` from A (ERC-7579 single call: target ‖ value ‖ calldata). */
const fromA = (target: Address, data: Hex) =>
  send(controller, S.A, encodeFunctionData({ abi: NablaAccountV3_1Abi, functionName: "execute", args: [zeroHash, encodePacked(["address", "uint256", "bytes"], [target, 0n, data])] }));

beforeAll(async () => {
  anvil = await startAnvil(FORK_BLOCK);
  const transport = http(anvil.url);
  pub = createPublicClient({ chain: arbitrum, transport }) as PublicClient;
  wallet = createWalletClient({ chain: arbitrum, transport });
  const test = createTestClient({ chain: arbitrum, mode: "anvil", transport });
  await test.impersonateAccount({ address: WHALE });
  for (const a of [WHALE, agentOwner.address, controller.address, otherRater.address]) await test.setBalance({ address: a, value: 10n ** 21n });
  S.feedbackTx = {};

  // W registers an agentId: register() sets agentWallet = msg.sender.
  const reg = await send(agentOwner, IDENTITY, encodeFunctionData({ abi: identityAbi, functionName: "register" }));
  S.agentId = parseEventLogs({ abi: identityAbi, eventName: "Registered", logs: reg.logs })[0]!.args.agentId;

  // A: a NablaZ account on the live factory, controller = a fork-only key.
  await send(controller, C.NablaAccountFactoryPermanent.address, encodeFunctionData({ abi: NablaAccountFactoryPermanentAbi, functionName: "createAccount", args: [[]] }));
  S.A = await pub.readContract({ address: C.NablaAccountFactoryPermanent.address, abi: NablaAccountFactoryPermanentAbi, functionName: "predictAddress", args: [controller.address] });

  // Feedback 1: the second rater, no payment ever.
  S.feedbackTx.other = (await send(otherRater, REPUTATION, feedbackData(S.agentId))).transactionHash;
  // Feedback 2: A, before it pays.
  S.feedbackTx.before = (await fromA(REPUTATION, feedbackData(S.agentId))).transactionHash;

  // A grants the grantee key 1 USDC, payee W, and reserves it into the grant's vault.
  const start = (await pub.getBlock()).timestamp;
  const expiry = start + 7n * 86_400n;
  const spec = {
    grantee: grantee.address,
    agentId: 0n,
    expiry,
    allowances: [{ tokenAddress: USDC, periodAmount: 1_000_000n, periodDuration: 0, startTime: start, perTx: 100_000n, secondWindow: { periodAmount: 0n, periodDuration: 0 } }],
    counterparties: [agentOwner.address],
    scope: [PAY_ACTION_KEY],
    descriptors: [],
  } as const;
  const g = await send(controller, S.A, encodeFunctionData({ abi: NablaAccountV3_1Abi, functionName: "grant", args: [spec] }));
  S.grantId = parseEventLogs({ abi: NablaRecordAbi, eventName: "RecordEntry", logs: g.logs })[0]!.args.writerAuth;
  await send(WHALE, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [S.A, 1_000_000n] }));
  const { result } = await pub.simulateContract({ address: S.A, abi: NablaAccountV3_1Abi, functionName: "reservePayment", args: [S.grantId, USDC, 1_000_000n, expiry], account: controller });
  await send(controller, S.A, encodeFunctionData({ abi: NablaAccountV3_1Abi, functionName: "reservePayment", args: [S.grantId, USDC, 1_000_000n, expiry] }));
  S.vault = result[0];

  // The payment: A's vault → W, 0.01 USDC, settled by an unrelated sender.
  const { timestamp } = await pub.getBlock();
  const granteeKey = keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "address" }], [0, grantee.address]));
  const signer = granteeVaultSigner({ grantee, account: S.A, vaultImpl: C.GranteeVaultV2.address, granteeKey, vault: S.vault, grantId: S.grantId, token: USDC, chainId: 42161, expiry, maxTimeoutSeconds: 300, now: () => Number(timestamp) });
  const m = { from: S.vault, to: agentOwner.address, value: 10_000n, validAfter: 0n, validBefore: timestamp + 300n, nonce: keccak256(stringToHex("grounding payment")) };
  void hashTypedData({ domain: USDC_DOMAIN, types: { TransferWithAuthorization: TRANSFER_WITH_AUTHORIZATION_TYPES }, primaryType: "TransferWithAuthorization", message: m });
  const sig = await signer.signTypedData({ domain: USDC_DOMAIN, types: {}, primaryType: "TransferWithAuthorization", message: m });
  S.settleTx = (await send(WHALE, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transferWithAuthorization", args: [m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce, sig] }))).transactionHash;

  // Feedback 3: A, after it paid.
  S.feedbackTx.after = (await fromA(REPUTATION, feedbackData(S.agentId))).transactionHash;

  // Feedback 4: R pays W by a plain USDC transfer (no permission object), then rates.
  await send(WHALE, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [otherRater.address, 20_000n] }));
  S.plainTx = (await send(otherRater, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [agentOwner.address, 10_000n] }))).transactionHash;
  S.feedbackTx.plain = (await send(otherRater, REPUTATION, feedbackData(S.agentId))).transactionHash;

  // Feedback 5: W moves the identity (the registry clears the agentWallet), then R rates again.
  await send(agentOwner, IDENTITY, encodeFunctionData({ abi: identityAbi, functionName: "transferFrom", args: [agentOwner.address, newOwner.address, S.agentId] }));
  S.feedbackTx.cleared = (await send(otherRater, REPUTATION, feedbackData(S.agentId))).transactionHash;

  // Feedback 6: R pays the new owner (the agentWallet is clear), then rates.
  S.ownerPayTx = (await send(otherRater, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [newOwner.address, 5_000n] }))).transactionHash;
  S.feedbackTx.owner = (await send(otherRater, REPUTATION, feedbackData(S.agentId))).transactionHash;

  // Feedback 7: R pays P2 first; then W mints a second identity and moves it to P2; then R rates it.
  await send(WHALE, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [otherRater.address, 10_000n] }));
  await send(otherRater, USDC, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [laterOwner.address, 5_000n] }));
  const reg2 = await send(agentOwner, IDENTITY, encodeFunctionData({ abi: identityAbi, functionName: "register" }));
  S.agentId2 = parseEventLogs({ abi: identityAbi, eventName: "Registered", logs: reg2.logs })[0]!.args.agentId;
  await send(agentOwner, IDENTITY, encodeFunctionData({ abi: identityAbi, functionName: "transferFrom", args: [agentOwner.address, laterOwner.address, S.agentId2] }));
  const last = await send(otherRater, REPUTATION, feedbackData(S.agentId2));
  S.feedbackTx.preIdentity = last.transactionHash;
  S.endBlock = Number(last.blockNumber);
  // Ponder treats blocks within 180 s of head as unfinalized; one block an hour later puts the window behind it.
  await test.setNextBlockTimestamp({ timestamp: (await pub.getBlock()).timestamp + 3_600n });
  await test.mine({ blocks: 1 });

  served = await indexOnce({ rpcUrl: anvil.url, startBlock: FORK_BLOCK + 1, endBlock: S.endBlock, sources: "nabla,external", serve: true });
  body = await (await fetch(`${served.url}/read/42161/${agentOwner.address}`)).text();
  read = JSON.parse(body);
  body2 = await (await fetch(`${served.url}/read/42161/${laterOwner.address}`)).text();
  read2 = JSON.parse(body2);
  readA = await (await fetch(`${served.url}/read/42161/${S.A}`)).json();
  feed = await (await fetch(`${served.url}/feed?limit=500`)).json();
}, 1_200_000);

afterAll(async () => {
  await served?.stop();
  await anvil?.stop();
});

const grounding = () => read.facts.filter((f: any) => f.source === "erc8004:feedback_grounding");
const byTx = (tx: Hex) => grounding().find((f: any) => f.cite.tx === tx);

describe("GET /feed over the NablaZ scenario (R-S213-1)", () => {
  const ofA = () => feed.items.filter((i: any) => i.subject === S.A.toLowerCase());
  it("A's first appearance is its ACCOUNT_OPENED entry, and its GRANT_SET is a grant, each citing its own record log", () => {
    const record = (kindName: string) => readA.facts.find((f: any) => f.source === "nablaz:record" && f.terms.kindName === kindName);
    for (const [kind, kindName] of [["account", "ACCOUNT_OPENED"], ["grant", "GRANT_SET"]] as const) {
      const fact = record(kindName);
      expect(fact, kindName).toBeDefined();
      const items = ofA().filter((i: any) => i.kind === kind);
      expect(items, kind).toHaveLength(1);
      expect(items[0]).toMatchObject({ chainId: 42161, source: "nablaz:record", block: fact.cite.block, logIndex: fact.cite.logIndex });
      expect(items[0].citations).toEqual([{ role: "entry", block: fact.cite.block, time: fact.cite.time, tx: fact.cite.tx, logIndex: fact.cite.logIndex }]);
    }
  });

  it("A's vault payment is one item: the PAIR, its PAY_AUTHORIZED entry and its USDC settlement, both cited (R-S187-1)", () => {
    const pays = ofA().filter((i: any) => i.kind === "payment");
    expect(pays).toHaveLength(1);
    const p = pays[0];
    const settlement = readA.facts.find((f: any) => f.source === "nablaz:vault_payment");
    const reservation = readA.facts.find((f: any) => f.source === "nablaz:record" && f.terms.kindName === "PAY_AUTHORIZED");
    expect(p.source).toBe("nablaz:vault_payment");
    expect(p.citations).toEqual([
      // S251: each citation carries its log's block time (finding 26); the funding says what it is (finding 4) and is
      // the one /read cites (finding 22).
      // S251 B3: the latest funding is the pairing, named as such, never "authorization".
      { role: "funding", block: reservation.cite.block, time: reservation.cite.time, tx: reservation.cite.tx, logIndex: reservation.cite.logIndex, basis: FUNDING_BASIS },
      { role: "settlement", block: settlement.cite.block, time: settlement.cite.time, tx: S.settleTx, logIndex: settlement.cite.logIndex },
    ]);
    expect(settlement.terms.authorization.funding.cite).toEqual(reservation.cite);
    expect(settlement.terms.authorization.funding.fundingCount).toBe(1);
    expect([p.block, p.logIndex]).toEqual([settlement.cite.block, settlement.cite.logIndex]);
    expect(p.timestampUtc).toBe(utcOf(p.timestamp));
    expect(JSON.stringify(feed)).not.toMatch(/"(amount|value|count|total)"/i);
    expect(feed.asOfBlock).toEqual({ "42161": String(S.endBlock) });
  });
});

describe("feedback grounding on an Arbitrum fork (R-S191-11, R-S191-12, R-S191-16)", () => {
  it("one grounding fact per feedback about W's agentId, each the rater's attestation (e)", () => {
    console.log(JSON.stringify({ agentId: S.agentId.toString(), A: S.A, W: agentOwner.address, vault: S.vault, settleTx: S.settleTx, plainTx: S.plainTx, feedbackTx: S.feedbackTx, grounding: grounding().map((f: any) => ({ tx: f.cite.tx, block: f.cite.block, ...f.terms, payment: f.terms.payment && { source: f.terms.payment.source, label: f.terms.payment.label, cite: f.terms.payment.cite } })) }, null, 2));
    // W minted both identities, so W's read covers both: six feedbacks about the first, one about the second.
    expect(grounding().filter((f: any) => f.terms.agentId === S.agentId.toString())).toHaveLength(6);
    expect(grounding().filter((f: any) => f.terms.agentId === S.agentId2.toString()).map((f: any) => f.cite.tx)).toEqual([S.feedbackTx.preIdentity]);
    for (const f of grounding()) {
      expect(f.shape).toBe("e");
      expect(f.terms.feedbackURI).toBe("not read");
      expect(f.terms.transfersRead).toMatch(new RegExp(`^blocks ${FORK_BLOCK + 1}\\.\\.\\d+$`));
    }
  });

  it("A's feedback after its vault payment to W is grounded, citing that settlement with its own label", () => {
    const f = byTx(S.feedbackTx.after!);
    expect(f.terms.grounding).toBe("grounded");
    expect(f.terms.payment.source).toBe("nablaz:vault_payment");
    expect(f.terms.payment.cite.tx).toBe(S.settleTx);
    expect(f.terms.payment.payer.toLowerCase()).toBe(S.A.toLowerCase());
    expect(f.terms.payment.label).toBe("(a) within mandate by construction");
    expect(f.terms.payment.terms.authorization.grantIdFromLogs.toLowerCase()).toBe(S.grantId.toLowerCase());
    // R-S205-5, through the served route: the nested vault payment's envelopeExpiry has its reader-computed Utc sibling.
    const auth = f.terms.payment.terms.authorization;
    expect(auth).toHaveProperty("envelopeExpiryUtc", utcOf(auth.envelopeExpiry));
    if (auth.envelopeExpiry !== null) expect(auth.envelopeExpiryUtc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(f.terms.walletAtFeedback).toBe(`wallet at feedback: ${agentOwner.address}`);
  });

  it("R-S191-11: R's plain transfer to W grounds R's next feedback, labelled (c) direct transfer", () => {
    const f = byTx(S.feedbackTx.plain!);
    expect(f.terms.grounding).toBe("grounded");
    expect(f.terms.payment).toMatchObject({ source: "erc20:transfer", shape: "c", label: "(c) not determinable" });
    expect(f.terms.payment.terms.reason).toBe("direct transfer, no permission object");
    expect(f.terms.payment.cite.tx).toBe(S.plainTx);
    expect(f.terms.payment.boundAtPayment).toBe(agentOwner.address);
    expect(f.terms.binding).toBe("agentWallet");
  });

  it("R-S191-12: after the identity moves and the wallet clears, the payment still grounds; the cleared wallet is reported beside it", () => {
    const f = byTx(S.feedbackTx.cleared!);
    expect(f.terms.grounding).toBe("grounded");
    expect(f.terms.payment.cite.tx).toBe(S.plainTx);
    expect(f.terms.walletAtFeedback).toBe("wallet at feedback: cleared");
  });

  it("R-S191-16: with the agentWallet clear, R's payment to the owner grounds its next feedback, binding owner", () => {
    const f = byTx(S.feedbackTx.owner!);
    expect(f.terms.grounding).toBe("grounded");
    expect(f.terms.binding).toBe("owner, no agentWallet");
    expect(f.terms.payment.cite.tx).toBe(S.ownerPayTx);
    expect(f.terms.payment.boundAtPayment).toBe(newOwner.address);
  });

  it("R-S191-16: a payment made before the identity existed does not ground (GET /read of the later owner)", () => {
    const g = read2.facts.filter((f: any) => f.source === "erc8004:feedback_grounding");
    expect(g).toHaveLength(1);
    expect(g[0].cite.tx).toBe(S.feedbackTx.preIdentity);
    expect(g[0].terms).toMatchObject({ agentId: S.agentId2.toString(), grounding: "not grounded", reason: "identity did not exist at the payment block" });
    expect(read2.notes).toContain("native-token transfers not read");
  });

  it("A's feedback before paying, and R's first feedback, are not grounded, with the range read", () => {
    for (const tx of [S.feedbackTx.before!, S.feedbackTx.other!]) {
      const f = byTx(tx);
      expect(f.terms.grounding).toBe("not grounded");
      expect(f.terms.reason).toMatch(new RegExp(`^no ERC-20 Transfer from the rater to the address bound at its block \\(agentWallet, else owner\\), before the feedback \\(blocks ${FORK_BLOCK + 1}\\.\\.\\d+\\)$`));
    }
  });

  it("the controller comparison: A is a NablaZ account, W is not", () => {
    expect(byTx(S.feedbackTx.after!).terms.sameController).toMatch(/^not determinable/);
  });

  it("never carries the feedback's value, decimals, tags, endpoint or URI", () => {
    for (const leak of [LEAKS.value.toString(), LEAKS.tag1, LEAKS.tag2, LEAKS.endpoint, LEAKS.uri]) {
      expect(body).not.toContain(leak);
      expect(body2).not.toContain(leak);
    }
    // The grounding fact's own terms: the cited payment fact keeps its own fields (a vault payment's value is the
    // settled amount, not the feedback's).
    for (const f of grounding()) {
      const own = Object.keys(f.terms);
      for (const k of ["value", "valueDecimals", "tag1", "tag2", "endpoint", "feedbackHash"]) expect(own).not.toContain(k);
    }
  });

  it("says the feedbackURI is not read, and carries the (c) share per token", () => {
    expect(read.notes).toContain("feedbackURI not read: proofOfPayment and the feedback file are off chain and are not fetched");
    expect(read.cShare).toMatchObject({ chainId: 42161 });
    console.log(`(c) share in /read of W: ${JSON.stringify(read.cShare)}`);
  });
});
