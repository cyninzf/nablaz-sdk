// S243 rulings 1–3: the EIP-3009 rail. railSettlement (src/derive.ts) over PAY_TX's real receipt (Base, captured
// verbatim in test/fixtures/s243-pay-tx-receipt.json), and the served fact (src/api/read.ts railFacts).
import { getAddress, pad, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { AUTHORIZATION_USED_TOPIC, ENTRY_POINTS, TRANSFER_TOPIC, USER_OPERATION_EVENT_TOPIC, railSettlement, type ReceiptLog } from "../../src/derive";
import { RAIL_LABEL, RAIL_SHAPE, RAIL_SOURCE, cShare, railFacts } from "../../src/api/read";
import payTx from "../fixtures/s243-pay-tx-receipt.json" with { type: "json" };

const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const HOT = getAddress("0xCc885831ef9B284E7D5F199A6f4f72D290CC0243");
const INTAKE = getAddress("0x8612dfdc421f80336cd14e8ef9cb1e765db5ab88");
const FINAL = getAddress("0x62104e875d79b93cb0270e70de82c686b1fa8635");
const USEROP_SENDER = getAddress("0x00f8d7a519c70bf71d411e4bd89bf6d7e3065835");
const BUNDLER = getAddress("0xa140e5ddfe05fb671932718614c309915ad9d38d");
const logs = payTx.logs as ReceiptLog[];

describe("railSettlement on PAY_TX 0x762c71ff…9635 (block 66,159,019)", () => {
  const s = railSettlement(logs, USDC, HOT, 147, payTx.from as Address);
  it("the fixture is the settlement of record", () => {
    expect(payTx.txHash).toBe("0x762c71ff2c9befa18a5b9f298469fbc59bc013e1c79ed3e863c3ffb6ec139635");
    expect(payTx.blockNumber).toBe(66_159_019);
    const auth = logs.find((l) => l.logIndex === 147)!;
    expect(auth.topics[0]).toBe(AUTHORIZATION_USED_TOPIC);
    expect(getAddress(`0x${auth.topics[1]!.slice(26)}`)).toBe(HOT);
  });
  it("intake = the authorization's to, exactly 11,810,000 units, Transfer log 148", () => {
    expect(s.intake).toBe(INTAKE);
    expect(s.amount).toBe(11_810_000n);
    expect(s.transferLogIndex).toBe(148);
  });
  it("final in-tx receiver = the whole-amount forward, log 149, one hop", () => {
    expect(s.finalReceiver).toBe(FINAL);
    expect(s.finalLogIndex).toBe(149);
    expect(s.forwardHops).toBe(1);
  });
  it("executing identity = the UserOp sender (UserOperationEvent log 151), never the bundler (ruling 1)", () => {
    expect(s.executorKind).toBe("userop-sender");
    expect(s.executor).toBe(USEROP_SENDER);
    expect(s.executorLogIndex).toBe(151);
    expect(s.executor).not.toBe(BUNDLER);
    expect(getAddress(logs.find((l) => l.logIndex === 151)!.address)).toBe(ENTRY_POINTS[0]);
  });
});

describe("ENTRY_POINTS", () => {
  it("are checksummed addresses", () => {
    for (const e of ENTRY_POINTS) expect(getAddress(e)).toBe(e);
  });
});

describe("railSettlement rules", () => {
  const t = (i: number, from: Address, to: Address, v: bigint, token: Address = USDC): ReceiptLog => ({
    address: token,
    topics: [TRANSFER_TOPIC, pad(from, { size: 32 }), pad(to, { size: 32 })],
    data: pad(`0x${v.toString(16)}` as Hex, { size: 32 }),
    logIndex: i,
  });
  const auth = (i: number, who: Address): ReceiptLog => ({ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad(who, { size: 32 }), pad("0x01", { size: 32 })], data: "0x", logIndex: i });
  const userOp = (i: number, sender: Address, ep: Address = ENTRY_POINTS[1]!): ReceiptLog => ({
    address: ep,
    topics: [USER_OPERATION_EVENT_TOPIC, pad("0x0abc", { size: 32 }), pad(sender, { size: 32 }), pad("0x00", { size: 32 })],
    data: "0x",
    logIndex: i,
  });
  const A = getAddress("0x00000000000000000000000000000000000000a1");
  const B = getAddress("0x00000000000000000000000000000000000000b2");
  const C = getAddress("0x00000000000000000000000000000000000000c3");
  const FROM = getAddress("0x00000000000000000000000000000000000000f0");

  it("a direct settlement (no UserOp): executor is the tx's from; no forward, final = intake", () => {
    const s = railSettlement([auth(0, HOT), t(1, HOT, A, 5n)], USDC, HOT, 0, FROM);
    expect(s).toMatchObject({ intake: A, finalReceiver: A, forwardHops: 0, executor: FROM, executorKind: "tx-from", executorLogIndex: null });
  });
  it("a split or partial forward ends the walk at the holder before it", () => {
    const s = railSettlement([auth(0, HOT), t(1, HOT, A, 10n), t(2, A, B, 9n), t(3, A, C, 1n)], USDC, HOT, 0, FROM);
    expect(s.finalReceiver).toBe(A);
    expect(s.forwardHops).toBe(0);
  });
  it("a forward in another token is not followed", () => {
    const s = railSettlement([auth(0, HOT), t(1, HOT, A, 10n), t(2, A, B, 10n, getAddress("0x00000000000000000000000000000000000000dd"))], USDC, HOT, 0, FROM);
    expect(s.finalReceiver).toBe(A);
  });
  it("in a bundle, the op that ran the settlement is the first UserOperationEvent after it", () => {
    const s = railSettlement([userOp(0, C), auth(1, HOT), t(2, HOT, A, 3n), userOp(3, B), userOp(4, C)], USDC, HOT, 1, FROM);
    expect(s.executor).toBe(B);
    expect(s.executorLogIndex).toBe(3);
  });
  it("a 4337 receipt with no UserOperationEvent after the settlement is not determinable", () => {
    const s = railSettlement([userOp(0, C), auth(1, HOT), t(2, HOT, A, 3n)], USDC, HOT, 1, FROM);
    expect(s).toMatchObject({ executor: null, executorKind: "not determinable", executorLogIndex: null });
  });
  it("the UserOperationEvent topic from a non-EntryPoint address is not a UserOp", () => {
    const s = railSettlement([auth(0, HOT), t(1, HOT, A, 3n), userOp(2, B, getAddress("0x00000000000000000000000000000000000000ee"))], USDC, HOT, 0, FROM);
    expect(s).toMatchObject({ executor: FROM, executorKind: "tx-from" });
  });
  it("no paired Transfer: intake and amount are null", () => {
    const s = railSettlement([auth(0, HOT)], USDC, HOT, 0, FROM);
    expect(s).toMatchObject({ intake: null, amount: null, finalReceiver: null, forwardHops: 0 });
  });
});

describe("railFacts: the served settlement fact (ruling 1)", () => {
  const s = railSettlement(logs, USDC, HOT, 147, payTx.from as Address);
  const row = {
    id: `8453-${payTx.txHash}-147`,
    chainId: 8453,
    blockNumber: 66_159_019n,
    blockTimestamp: 1n,
    txHash: payTx.txHash,
    logIndex: 147,
    token: USDC.toLowerCase(),
    authorizer: HOT.toLowerCase(),
    nonce: logs.find((l) => l.logIndex === 147)!.topics[2],
    ...s,
  };
  const [f] = railFacts([row]);
  it("PAY_TX is a settlement fact for the hot key, with the chain-provable path and its citations", () => {
    expect(f!.source).toBe(RAIL_SOURCE);
    expect(f!.label).toBe(RAIL_LABEL);
    expect(f!.shape).toBe(RAIL_SHAPE);
    expect(f!.cite).toEqual({ chainId: 8453, block: "66159019", time: "1", tx: payTx.txHash, logIndex: 147 });
    expect(f!.terms).toMatchObject({
      rail: "EIP-3009",
      authorizer: HOT.toLowerCase(),
      amount: "11810000",
      intake: INTAKE,
      finalReceiver: FINAL,
      forwardHops: 1,
      executor: { address: USEROP_SENDER, kind: "userop-sender", logIndex: 151 },
      logIndexes: { authorizationUsed: 147, intakeTransfer: 148, finalTransfer: 149 },
    });
  });
  it("names no brand and asserts no x402 (rulings 1–2)", () => {
    expect(JSON.stringify(f)).not.toMatch(/x402|coinbase|cdp|porkbun|facilitator/i);
  });
  it("reproduces with the AuthorizationUsed log and the receipt", () => {
    expect(f!.reproduce).toContain("cast logs --from-block 66159019 --to-block 66159019 --address 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(f!.reproduce).toContain(`cast receipt ${payTx.txHash} --rpc-url "$BASE_RPC_URL"`);
  });
  it("is not a payment fact in cShare (no permission shape)", () => {
    expect(cShare([f!])).toEqual({});
  });
});
