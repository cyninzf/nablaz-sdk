// The counted match: a payment names its permission when the call list its redemption ran holds exactly as many
// transfers like it as the whole transaction's logs do. Every case runs the real handler over a whole transaction
// (counted-match-harness.ts): calldata, receipt and chain reads.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { concat, encodeAbiParameters, pad, parseAbiParameters, type Address, type Hex } from "viem";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import { delegationHash, type Caveat, type ReceiptLogLike } from "../../src/delegation";
import { ponder } from "./handler-harness";
import { A, B, C, DAI, DM, ROUTER, SWAP, USDC, X, Y, delegation, exactCalldata, exactExecution, exactExecutionBatchCalls, periodTransfer, rd, transfer, transferCall } from "./dm-builders";
import { MODE, bloomOf, named, namedLogs, redeem, runTx, type Call, type Tx } from "./counted-match-harness";

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

beforeAll(async () => void (await import("../../src/external")));

const swap: Call = { target: ROUTER, callData: SWAP };
const pay = (to: Address, amount: bigint, target: Address = USDC): Call => ({ target, callData: transferCall(to, amount) });
const fee = pay(X, 5n);
const exact = (calls: Call[]): Caveat => exactExecutionBatchCalls(calls);
/** The router pulls 1,000 USDC from A: the swap's own Transfer, which no listed call names. */
const pull = (logIndex: number, amount = 1_000n) => transfer(logIndex, USDC, A, ROUTER, amount);
const feeLog = (logIndex: number) => transfer(logIndex, USDC, A, X, 5n);

/** One redemption of A's by C running `calls`, with `before` ahead of its event and `after` behind it. */
function one(calls: Call[], before: ReceiptLogLike[], after: ReceiptLogLike[] = [], o: Partial<Tx> & { mode?: Hex; listed?: Call[] } = {}) {
  const d = delegation(A, C, [exact(o.listed ?? calls)]);
  const at = before.length;
  const { mode, listed: _, ...tx } = o;
  return { at, hash: delegationHash(d), d, tx: { logs: [...before, rd(at, A, C, d), ...after], input: redeem([{ context: [d], calls, mode }]), ...tx } as Tx };
}

describe("counted match: named", () => {
  it("[swap, fee] with one matching fee names only the fee", async () => {
    const t = one([swap, fee], [pull(0), feeLog(1)]);
    const r = await runTx(t.tx);
    expect(named(r)).toEqual([
      [0, null, null, "ambiguous"],
      [1, t.hash, 2, "terms"],
    ]);
    // The permission stands on the payment's own row; the redemption moved tokens; the swap's Transfer stays unnamed.
    expect(r.redemptions.map((x) => [x.logIndex, x.hadTransfer, x.possiblyMoved, x.windowTransfers])).toEqual([[2, true, false, 2]]);
    expect(r.payments.find((p) => p.logIndex === 0)!.candidateRedemptions).toEqual([2]);
  });

  it("two real identical fees name both", async () => {
    const t = one([swap, fee, fee], [pull(0), feeLog(1), feeLog(2)]);
    expect(named(await runTx(t.tx))).toEqual([
      [0, null, null, "ambiguous"],
      [1, t.hash, 3, "terms"],
      [2, t.hash, 3, "terms"],
    ]);
  });

  it("terms stated at parent and child give the same result as terms stated once, for one fee and for two", async () => {
    for (const calls of [[swap, fee], [swap, fee, fee]]) {
      const fees = calls.length - 1;
      const before = [pull(0), ...Array.from({ length: fees }, (_, i) => feeLog(i + 1))];
      const once = one(calls, before);
      const root = delegation(A, B, [exact(calls)]);
      const leaf = delegation(B, C, [exact(calls)], delegationHash(root));
      const n = before.length;
      const twice = await runTx({ logs: [...before, rd(n, A, C, leaf), rd(n + 1, A, C, root)], input: redeem([{ context: [leaf, root], calls }]) });
      const shape = (rows: unknown[][], hash: string) => rows.map(([log, id, , assignment]) => [log, id === hash ? "the root's permission" : id, assignment]);
      const expected = [[0, null, "ambiguous"], ...Array.from({ length: fees }, (_, i) => [i + 1, "the root's permission", "terms"])];
      expect(shape(named(await runTx(once.tx)), once.hash)).toEqual(expected);
      expect(shape(named(twice), delegationHash(root))).toEqual(expected);
    }
  });

  it("two accounts in one call, each with its own [swap, fee]: each fee names its own account's permission", async () => {
    const a = delegation(A, C, [exact([swap, fee])]);
    const b = delegation(B, C, [exact([swap, fee])]);
    const logs = [pull(0), feeLog(1), transfer(2, USDC, B, ROUTER, 9n), transfer(3, USDC, B, X, 5n), rd(4, A, C, a), rd(5, B, C, b)];
    const r = await runTx({ logs, input: redeem([{ context: [a], calls: [swap, fee] }, { context: [b], calls: [swap, fee] }]) });
    expect(named(r)).toEqual([
      [0, null, null, "ambiguous"],
      [1, delegationHash(a), 4, "terms"],
      [2, null, null, "ambiguous"],
      [3, delegationHash(b), 5, "terms"],
    ]);
  });
});

describe("counted match: never named", () => {
  const nothing = async (tx: Tx) => expect(namedLogs(await runTx(tx))).toEqual([]);

  it("one listed fee and two identical logs, in the window", async () => {
    await nothing(one([swap, fee], [pull(0), feeLog(1), feeLog(2)]).tx);
  });
  it("one listed fee and two identical logs, the second after the window", async () => {
    await nothing(one([swap, fee], [pull(0), feeLog(1)], [feeLog(3)]).tx);
    // The same with no swap: the capacity check is met inside the window, and the second log is still counted.
    await nothing(one([fee], [feeLog(0)], [feeLog(2)]).tx);
  });
  it("a listed fee twice and one log: one of the two did not happen as listed", async () => {
    await nothing(one([swap, fee, fee], [pull(0), feeLog(1)]).tx);
    await nothing(one([fee, fee], [feeLog(0)]).tx);
  });
  it("two permissions of one account with the same payment: neither", async () => {
    const p = delegation(A, C, [exact([swap, fee])]);
    const q = delegation(A, C, [exact([swap, fee])]);
    const input = redeem([{ context: [p], calls: [swap, fee] }, { context: [q], calls: [swap, fee] }]);
    await nothing({ logs: [pull(0), feeLog(1), pull(2), feeLog(3), rd(4, A, C, p), rd(5, A, C, q)], input });
    await nothing({ logs: [pull(0), feeLog(1), rd(2, A, C, p), rd(3, A, C, q)], input });
  });
  it("a paired authorization", async () => {
    const used: ReceiptLogLike = { address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad(A, { size: 32 }), pad("0x01", { size: 32 })], data: "0x", logIndex: 1 };
    await nothing(one([swap, fee], [pull(0), used, feeLog(2)]).tx);
  });
  it("a zero transfer, a self transfer", async () => {
    await nothing(one([swap, pay(X, 0n)], [pull(0), transfer(1, USDC, A, X, 0n)]).tx);
    await nothing(one([swap, pay(A, 5n)], [pull(0), transfer(1, USDC, A, A, 5n)]).tx);
  });
  it("an unlisted token; a listed token on other code; a listed token upgraded in the block", async () => {
    await nothing(one([swap, pay(X, 5n, DAI)], [pull(0), transfer(1, DAI, A, X, 5n)]).tx);
    await nothing(one([swap, fee], [pull(0), feeLog(1)], [], { usdcCode: "0x6080604052" }).tx);
    await nothing(one([swap, fee], [pull(0), feeLog(1)], [], { upgrades: [{ address: USDC }] }).tx);
  });
  it("a token that failed silently: its listed transfer returned false, and an equal Transfer came from elsewhere", async () => {
    await nothing(one([swap, pay(X, 5n, DAI)], [transfer(0, DAI, A, X, 5n), pull(1)]).tx);
  });
  it("an unverified account", async () => {
    const r = await runTx(one([swap, fee], [pull(0), feeLog(1)], [], { rootCode: "0x6001" }).tx);
    expect(named(r).map((x) => [x[1], x[3]])).toEqual([[null, "unverified-root"], [null, "unverified-root"]]);
  });
  it("try mode", async () => {
    await nothing(one([swap, fee], [pull(0), feeLog(1)], [], { mode: MODE.batchTry }).tx);
  });
  it("a mode with a selector or a payload", async () => {
    await nothing(one([swap, fee], [pull(0), feeLog(1)], [], { mode: `0x01${"00".repeat(5)}deadbeef${"00".repeat(22)}` as Hex }).tx);
  });
  it("several manager runs", async () => {
    const t = one([swap, fee], [pull(0), feeLog(1)]);
    const inner = delegation(B, C, []);
    const logs = [...t.tx.logs, transfer(3, DAI, B, Y, 1n), rd(4, B, C, inner)];
    await nothing({ ...t.tx, logs });
    // Also where one direct call's calldata would list both, in order.
    await nothing({ ...t.tx, logs, input: redeem([{ context: [t.d], calls: [swap, fee] }, { context: [inner], calls: [pay(Y, 1n, DAI)] }]) });
  });

  describe("a call list that cannot be bound", () => {
    const t = () => one([swap, fee], [pull(0), feeLog(1)]);
    it("the bytes do not decode, or decode with bytes left over", async () => {
      const x = t();
      await nothing({ ...x.tx, input: redeem([{ context: [x.d], calls: "0x1234" }]) });
      const y = t();
      const { batchData } = await import("./counted-match-harness");
      await nothing({ ...y.tx, input: redeem([{ context: [y.d], calls: concat([batchData([swap, fee]), "0x01"]) }]) });
    });
    it("the permission in the calldata is not the one redeemed", async () => {
      await nothing({ ...t().tx, input: redeem([{ context: [delegation(A, C, [exact([swap, fee])])], calls: [swap, fee] }]) });
    });
    it("a redemption more in the calldata than in the logs, and one fewer", async () => {
      const x = t();
      const other = delegation(B, C, []);
      await nothing({ ...x.tx, input: redeem([{ context: [x.d], calls: [swap, fee] }, { context: [other], calls: [swap] }]) });
      const y = t();
      const logs = [...y.tx.logs, rd(3, B, C, other)];
      await nothing({ ...y.tx, logs, trace: { calls: [{ to: DM, input: redeem([{ context: [y.d], calls: [swap, fee] }, { context: [other], calls: [swap] }]) }] } });
    });
    it("an empty permission context: a call the redeemer ran with no permission", async () => {
      const x = t();
      await nothing({ ...x.tx, input: redeem([{ context: "empty", calls: [swap] }, { context: [x.d], calls: [swap, fee] }]) });
    });
    it("two redemptions in the other order", async () => {
      const p = delegation(A, C, [exact([swap, fee])]);
      const q = delegation(B, C, [exact([swap])]);
      const logs = [pull(0), feeLog(1), rd(2, A, C, p), rd(3, B, C, q)];
      await nothing({ logs, input: redeem([{ context: [q], calls: [swap] }, { context: [p], calls: [swap, fee] }]) });
    });
    it("a call relayed through another contract, though its trace is whole", async () => {
      const x = t();
      await nothing({ ...x.tx, to: ROUTER, input: "0x12345678", trace: { to: ROUTER, input: "0x12345678", calls: [{ to: DM, input: x.tx.input }] } });
      // The same bytes sent to another contract are not a call to the manager.
      await nothing({ ...x.tx, to: ROUTER, trace: { to: ROUTER, input: x.tx.input, calls: [{ to: DM, input: x.tx.input }] } });
    });
    it("the list that ran holds the payment another number of times than the logs, or in two redemptions of the account", async () => {
      await nothing(one([swap, fee, fee], [pull(0), feeLog(1)], [], { listed: [swap, fee] }).tx);
      const p = delegation(A, C, [exact([swap, fee])]);
      const other = pay(Y, 7n);
      const q = delegation(A, C, [exact([other])]);
      const logs = [pull(0), feeLog(1), transfer(2, USDC, A, Y, 7n), rd(3, A, C, p), rd(4, A, C, q)];
      expect(namedLogs(await runTx({ logs, input: redeem([{ context: [p], calls: [swap, fee] }, { context: [q], calls: [other] }]) }))).toContain(1);
      expect(namedLogs(await runTx({ logs, input: redeem([{ context: [p], calls: [swap, fee] }, { context: [q], calls: [other, fee] }]) }))).not.toContain(1);
    });
    it("a transaction the receipt does not give as successful", async () => {
      await nothing({ ...t().tx, receipt: { status: "reverted" } });
      await nothing({ ...t().tx, receipt: { status: undefined } });
    });
  });

  it("incomplete logs: a gap, a log missing by the bloom, no bloom", async () => {
    const x = one([swap, fee], [pull(0), feeLog(1)]).tx;
    await nothing({ ...x, logs: x.logs.map((l) => (l.logIndex === 2 ? { ...l, logIndex: 3 } : l)) });
    await nothing({ ...x, receipt: { logsBloom: bloomOf([...x.logs, transfer(3, DAI, B, Y, 1n)]) } });
    await nothing({ ...x, receipt: { logsBloom: undefined } });
    await nothing({ ...x, receipt: { logsBloom: `0x${"00".repeat(256)}` } });
  });
  it("logs shown to be incomplete name nothing, also where the capacity check is met", async () => {
    const x = one([fee], [feeLog(0)]).tx;
    expect(namedLogs(await runTx(x))).toEqual([0]);
    await nothing({ ...x, receipt: { logsBloom: bloomOf([...x.logs, transfer(2, DAI, B, Y, 1n)]) } });
    await nothing({ ...x, logs: [feeLog(0), { ...x.logs[1]!, logIndex: 2 }] });
  });
  it("an incomplete trace: the relayed call's trace misses a redemption", async () => {
    const x = one([swap, fee], [pull(0), feeLog(1)]).tx;
    await nothing({ ...x, to: ROUTER, input: "0x12345678", trace: { to: ROUTER, input: "0x12345678", calls: [] } });
  });
  it("a bundle: a listed call to the account itself, or to the manager", async () => {
    const inside = encodeAbiParameters(parseAbiParameters("bytes32, bytes"), [MODE.single, "0x"]);
    const bundle: Call = { target: A, callData: concat(["0xe9ae5c53", inside]) };
    await nothing(one([bundle, fee], [pull(0), feeLog(1)]).tx);
    await nothing(one([{ target: DM, callData: "0xcef6d209" }, fee], [pull(0), feeLog(1)]).tx);
  });
  it("a listed transfer that is not the exact 68 bytes, or carries value", async () => {
    await nothing(one([swap, { target: USDC, callData: concat([transferCall(X, 5n), `0x${"ab".repeat(32)}`]) }], [pull(0), feeLog(1)]).tx);
    await nothing(one([swap, { ...fee, value: 1n }], [pull(0), feeLog(1)], [], { listed: [swap, fee] }).tx);
  });
});

describe("the capacity check stays the default", () => {
  it("inside it, a payment is named with no call list at all: a relayed call with a whole trace", async () => {
    const x = one([fee], [feeLog(0)]);
    const r = await runTx({ ...x.tx, to: ROUTER, input: "0x12345678", trace: { to: ROUTER, input: "0x12345678", calls: [{ to: DM, input: x.tx.input }] } });
    expect(named(r)).toEqual([[0, x.hash, 1, "terms"]]);
  });
  it("over it, a payment its terms do not name stays ambiguous", async () => {
    const x = one([swap, fee], [pull(0), feeLog(1)]);
    expect(named(await runTx(x.tx))[0]).toEqual([0, null, null, "ambiguous"]);
  });
});

describe("R10's cases (a capacity check on \"terms\" only, dropped because it raised results) replayed on a whole transaction", () => {
  it("the unpinned ExactCalldata sole candidate beside a period cap of 50, Transfer 100: ambiguous, as before", async () => {
    const p = delegation(A, C, [exactCalldata(Y, 5n)]);
    const q = delegation(A, C, [periodTransfer(USDC, 50n)]);
    const input = redeem([
      { context: [p], mode: MODE.single, calls: [pay(Y, 5n, DAI)] },
      { context: [q], mode: MODE.single, calls: [pay(X, 1n)] },
    ]);
    expect(named(await runTx({ logs: [transfer(0, USDC, A, X, 100n), rd(1, A, C, p), rd(2, A, C, q)], input }))).toEqual([[0, null, null, "ambiguous"]]);
  });
  it("a terms Transfer beside a possible one on a one-call chain: named only when the call list is bound and the logs whole; the other never", async () => {
    const d = delegation(A, C, [exactExecution(USDC, X, 100n)]);
    const logs = [transfer(0, USDC, A, X, 100n), transfer(1, DAI, A, Y, 7n), rd(2, A, C, d)];
    const input = redeem([{ context: [d], mode: MODE.single, calls: [pay(X, 100n)] }]);
    expect(named(await runTx({ logs, input }))).toEqual([
      [0, delegationHash(d), 2, "terms"],
      [1, null, null, "ambiguous"],
    ]);
    // With no whole evidence it is what it was: both ambiguous.
    expect(named(await runTx({ logs, input, receipt: { logsBloom: undefined } }))).toEqual([
      [0, null, null, "ambiguous"],
      [1, null, null, "ambiguous"],
    ]);
  });
});
