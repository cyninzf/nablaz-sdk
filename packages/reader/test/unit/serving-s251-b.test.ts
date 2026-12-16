// S251 Task B (#65 held): ten serving faults, each reproduced here before its fix. All of it is src/api, outside the
// build id (test/unit/build-id-scope.test.ts).

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress, HttpRequestError, type Address, type Hex, type PublicClient } from "viem";
import {
  groundingFact,
  groundingTransfers,
  paymentTransferOf,
  permissionFacts,
  permissionEventFacts,
  readFailed,
  type Binding,
  type GroundingInput,
  type RaterTransfer,
} from "../../src/api/read";
import { isRangeRefusal, transfersFrom } from "../../src/api/grounding-rpc";
import { settledValues, vaultPaymentItems } from "../../src/api/feed";
import { readTx, type TxDeps, type TxRows } from "../../src/api/tx";
import { withUtc } from "../../src/api/utc";
import { nablaLabelAt, type LabelHistory, type NablaLabel } from "../../src/api/nabla-label";

const RATER: Address = getAddress("0x00000000000000000000000000000000000c0001");
const WALLET: Address = getAddress("0x00000000000000000000000000000000000b0001");
const OTHER: Address = getAddress("0x00000000000000000000000000000000000d0001");
const USDC: Address = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const JUNK: Address = getAddress("0x00000000000000000000000000000000000f0001");
const PAY_TX: Hex = `0x${"cd".repeat(32)}`;
const TX: Hex = `0x${"ab".repeat(32)}`;
const tr = (o: Partial<RaterTransfer> = {}): RaterTransfer => ({ chainId: 8453, token: USDC, from: RATER, to: WALLET, amount: 10_000n, block: 50n, tx: PAY_TX, logIndex: 2, ...o });
const FEEDBACK = { chainId: 8453, blockNumber: 100n, blockTimestamp: 1_700_000_100n, txHash: TX, logIndex: 7, reproduce: "cast", agentId: 42n, client: RATER, feedbackIndex: 3n };
const bound = (): Binding => ({ kind: "agentWallet", address: WALLET });
const base: GroundingInput = {
  subject: WALLET,
  feedback: FEEDBACK,
  payments: { payments: [], preIdentity: [] },
  transfersRange: { from: 1, to: 100n },
  walletAtFeedback: WALLET,
  raterController: null,
  subjectController: null,
};
const ev = (logIndex: number, block = 100n) => ({ chainId: 42161, blockNumber: block, blockTimestamp: 1_700_000_000n + block, txHash: TX, logIndex, reproduce: "cast" });

afterEach(() => vi.restoreAllMocks());

describe("B1: a permission fact states what its cited log shows, not the latest status", () => {
  const row = { id: "42161-spm-0xp1", ...ev(1), source: "spm", subject: RATER, grantee: WALLET, permissionId: "0xp1", shape: "a", label: "(a) x", terms: {}, status: "revoked", firstSeen: "approval", useCount: 0 };
  it("a permission first seen at its approval, revoked later: the approval's fact says approved, and the latest status beside it", () => {
    const [f] = permissionFacts([row]);
    expect(f!.terms.status).toBe("approved");
    expect(f!.terms.currentStatus).toBe("revoked");
  });
});

describe("B2: labels are the label at each row's own log", () => {
  const OLD: NablaLabel = { shape: "a", label: "(a) old", canonicalImpl: true };
  const NEW: NablaLabel = { shape: "c", label: "(c) new", canonicalImpl: false, reason: "r" };
  it("GET /read/:chainId/tx/:txHash labels a vault payment as at its block, not at the read block", async () => {
    const vpay = { id: "v", ...ev(3, 100n), account: RATER, vault: "0x01", payee: "0x02", value: 9n, token: "0x03", nonce: "0x", submitter: "0x04", transferLogIndex: 4, fundingEntryId: null, settlements: 1, settlementOrdinalInTx: 0, settlementsInTx: 1, calls: null, callsStatus: "x" };
    const rows: TxRows = { records: [], vaultPayments: [vpay], permissions: [], payments: [], redemptions: [], creditLines: [], paymentPermissions: new Map(), permissionEvents: [], eventPermissions: new Map() } as TxRows;
    const deps = {
      asOfBlock: async () => 1_000n,
      rows: async () => rows,
      labelOf: async (_a: Hex, block: bigint) => (block <= 100n ? OLD : NEW),
      txBlock: async () => null,
    } as unknown as TxDeps;
    const a = await readTx({ chainId: "42161", txHash: TX }, { enabled: true, chainIds: [42161], deps: () => deps });
    expect((a.body as { facts: { label: string }[] }).facts[0]!.label).toBe(OLD.label);
  });
  it("a mandate's code hash is read at the row's own block, not at the read block", () => {
    const M = getAddress("0x00000000000000000000000000000000005251a0");
    const asked: unknown[] = [];
    const h: LabelHistory = {
      upgrades: [],
      mandates: [{ block: 10n, logIndex: 0, mandate: M }],
      initial: { accountV3_2: getAddress("0x0000000000000000000000000000000000000032"), camV4: getAddress("0x0000000000000000000000000000000000000004"), camV5: getAddress("0x0000000000000000000000000000000000000005") },
      codeHashOf: ((m: Address, at?: unknown) => (asked.push([m, at]), null)) as LabelHistory["codeHashOf"],
      canonicalMandateCodeHashes: [],
    };
    nablaLabelAt(h, { block: 50n, logIndex: 3 });
    expect(asked).toEqual([[M, { block: 50n, logIndex: 3 }]]);
  });
  it("GET /read's nested grounding payments and the tx door take no label from the read block (nablaLabelOf)", () => {
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    expect(src.match(/nablaLabelOf\(/g) ?? []).toEqual([]);
  });
});

describe("B3: /feed names a vault payment's PAY_AUTHORIZED as its funding, not its authorization", () => {
  it("the pairing role is funding", () => {
    const auth = { id: "e1", ...ev(1, 12n) };
    const vpay = { id: "v", ...ev(4, 20n), account: RATER, fundingEntryId: "e1" };
    const [i] = vaultPaymentItems([vpay], new Map([["e1", auth]]));
    expect(i!.citations[0]!.role).toBe("funding");
  });
});

describe("B4: an SPM payment's Transfer must be the one of its token, and the only one", () => {
  const p = { source: "spm", txHash: PAY_TX, payee: WALLET, amount: 10_000n, token: USDC, logIndex: 9 };
  it("a Transfer of another token, same payee and amount, is not the payment's", () => {
    expect(paymentTransferOf(p, [tr({ token: JUNK, logIndex: 2 })])).toBeUndefined();
  });
  it("two candidate Transfers: neither is chosen", () => {
    expect(paymentTransferOf(p, [tr({ logIndex: 2 }), tr({ logIndex: 5 })])).toBeUndefined();
  });
});

describe("B5: a rate limit never splits a getLogs range", () => {
  it("-32005 that says rate limited, and an HTTP 429 saying limit exceeded, are not range refusals", () => {
    expect(isRangeRefusal({ code: -32005, message: "daily request count exceeded, request rate limited" })).toBe(false);
    const e429 = new HttpRequestError({ url: "http://x", status: 429, body: { error: "limit exceeded" } as never, details: "limit exceeded" });
    expect(isRangeRefusal(e429)).toBe(false);
  });
  it("-32005 that names a result cap still splits", () => {
    expect(isRangeRefusal({ code: -32005, message: "query returned more than 10000 results" })).toBe(true);
  });
  it("transfersFrom makes one request on a 429, never more", async () => {
    let calls = 0;
    const client = { request: async () => { calls++; throw new HttpRequestError({ url: "http://x", status: 429, details: "limit exceeded" }); } } as unknown as PublicClient;
    await expect(transfersFrom(client, 8453, RATER, 1n, 1_000n)).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("B6: block time on a direct grounding transfer and on settledValue's citation", () => {
  it("a direct transfer's cite carries its block's time", () => {
    const { payments } = groundingTransfers([{ ...tr(), time: 1_700_000_050n } as RaterTransfer], bound, [], new Set([USDC]));
    expect(payments[0]!.fact.cite.time).toBe("1700000050");
  });
  it("settledValue.citation carries the settlement's time", () => {
    const v = settledValues([], [{ chainId: 42161, blockNumber: 20n, blockTimestamp: 1_700_000_020n, txHash: TX, logIndex: 2, token: USDC, amount: 5n }]);
    expect([...v.values()][0]!.citation).toMatchObject({ time: "1700000020" });
  });
});

describe("B7: the tx door finds a revocation-only transaction", () => {
  it("a tx whose only indexed row is a permission event is a 200 with that event's fact", async () => {
    const event = { id: "pe", ...ev(5), source: "spm", permissionRowId: "42161-spm-0xp1", permissionId: "0xp1", subject: RATER, grantee: WALLET, event: "revoked", terms: { start: 1_700_000_000, end: 1_800_000_000 } };
    const rows = { records: [], vaultPayments: [], permissions: [], payments: [], redemptions: [], creditLines: [], paymentPermissions: new Map(), permissionEvents: [event], eventPermissions: new Map() } as unknown as TxRows;
    const deps = { asOfBlock: async () => 1_000n, rows: async () => rows, labelOf: async () => null, txBlock: async () => 100n } as unknown as TxDeps;
    const a = await readTx({ chainId: "42161", txHash: TX }, { enabled: true, chainIds: [42161], deps: () => deps });
    expect(a.status).toBe(200);
    expect((a.body as { facts: { source: string }[] }).facts.map((f) => f.source)).toEqual(["coinbase:spend_permission_revocation"]);
  });
});

describe("B8: approval and revocation facts keep startUtc and endUtc", () => {
  it("a revocation fact's start and end gain their UTC siblings", () => {
    const event = { id: "pe", ...ev(5), source: "spm", permissionRowId: "x", permissionId: "0xp1", subject: RATER, grantee: WALLET, event: "revoked", terms: { start: 1_700_000_000, end: 1_800_000_000 } };
    const [f] = withUtc(permissionEventFacts([event], new Map()));
    expect(f!.terms).toMatchObject({ startUtc: "2023-11-14T22:13:20Z", endUtc: "2027-01-15T08:00:00Z" });
  });
});

describe("B9: grounding never says no Transfer when one exists that does not qualify", () => {
  it("a Transfer from the rater to an address not bound at its block: the reason says it exists and why it does not count", () => {
    const transfers = [tr({ to: OTHER })];
    const f = groundingFact({ ...base, payments: groundingTransfers(transfers, bound, [], new Set([USDC])) });
    expect(f.terms.grounding).toBe("not grounded");
    expect(String(f.terms.reason)).not.toMatch(/^no ERC-20 Transfer/);
    expect(String(f.terms.reason)).toMatch(/1 ERC-20 Transfer from the rater/);
  });
});

describe("B10: a failed chain read in grounding is logged, as dbfd2dc says", () => {
  it("readFailed writes the failure to the server's log", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    readFailed("grounding: rater transfers", new Error("upstream said no\nsecond line"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]![0])).toContain("upstream said no");
  });
});
