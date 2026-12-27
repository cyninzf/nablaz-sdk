// R11 (S253, CTO): a DelegationManager redemption reads terms, and pairs a Transfer, only when its root account runs
// verified code (src/verified-root.ts, src/verified-delegators.ts). Unit tests over recorded receipts
// (test/fixtures/s253-r11-receipts.json, s251-*) and the reads scripts/r11-evidence.ts recorded for them
// (test/fixtures/s253-root-evidence.json); a scenario changes one recorded read. No RPC.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, pad, parseAbi, parseAbiParameters, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseSignature } from "viem";
import { hashAuthorization, recoverAuthorizationAddress } from "viem/utils";
import { REDEEMED_DELEGATION_TOPIC, assignBatchTransfers, decodeRedeemedDelegation, type ReceiptLogLike } from "../../src/delegation";
import { UPGRADE_LIST, type UpgradeList } from "../../src/standard-tokens";
import { DELEGATION_MANAGER, ERC1967_IMPLEMENTATION_SLOT, PINNED_PROXY, VERIFIED_DELEGATORS } from "../../src/verified-delegators";
import {
  R11_STATS,
  TRY_EXECUTE_UNSUCCESSFUL_TOPIC,
  authorityOf,
  UPGRADED_TOPIC,
  codeShape,
  designatorTarget,
  redeemBatches,
  resetR11,
  rootLinks,
  verifyRoot,
  verifyRoots,
  type R11Verdict,
  type RootReader,
} from "../../src/verified-root";
import { R11_REASON, TRANSFER_NOT_ESTABLISHED, paymentFacts, redemptionFacts, unverifiedRedemption, unverifiedRootPayment } from "../../src/api/read";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import { bannedHits } from "../../lib/wording";
import { replayKey, replaying } from "../../scripts/r11-evidence";
import { LABEL } from "../../src/labels";
import { handlers, memoryDb, ponder } from "./handler-harness";
import { r11Event, reportR11Incomplete, resetR11Reports, sentryTarget } from "../../src/r11-report";
import * as schema from "../../ponder.schema";
import rootEvidence from "../fixtures/s253-root-evidence.json" with { type: "json" };
import r11Receipts from "../fixtures/s253-r11-receipts.json" with { type: "json" };
import s251 from "../fixtures/s251-dm-redemption-receipts.json" with { type: "json" };
import tokenEvidence from "../fixtures/s252-token-evidence.json" with { type: "json" };

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

type Fx = { chainId: number; blockNumber: number | string; logs: ReceiptLogLike[] };
const receipts: Record<string, Fx> = { ...(s251.receipts as unknown as Record<string, Fx>), ...(r11Receipts.receipts as unknown as Record<string, Fx>) };
const reads = (rootEvidence as { reads: Record<string, unknown> }).reads;
const txs = (rootEvidence as { txs: Record<string, { to: Address | null; input: Hex }> }).txs;

const PROXY_TX = "0x7c473786eabf90123e1d4b4ea3c91bd35ba6ace9b0aca4dc966ba32ee3e6469b"; // Base, root 0xe6e70ab8
const LISTED_TX = "0x0675b34800f771777eac8d36a005cedd4e2757acaf9c0da3026a64a1e7612166"; // Arbitrum, root 0x841c0a4e
const REPOINTED_TX = "0x75b5969b26cdfa57c657547a93455261b77b64677ed7d11c2e0ff71f0199c590"; // Arbitrum, root 0x5c580000
const CHANGED_TX = "0xc23bf8d08905411dcd5354975091feb7687d1e625be3bceed607a0a8966d4809"; // Base, root 0x454a1f17
const TWO_IN_ONE = "0x75b167e4ce66a4016256f81e70d71c31c4842d18a554b236ffde98974b8de894"; // Arbitrum, root 0x5a0a3340

const rootOf = (tx: string) => decodeRedeemedDelegation(receipts[tx]!.logs.find((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC)!).rootDelegator;

/** The recorded reads, with some replaced: `code` and `slot` by (address, block); `fail` throws on the n-th read. */
function client(chainId: number, o: { code?: Record<string, Hex>; slot?: Record<string, Hex>; request?: (a: { method: string; params: unknown[] }) => unknown; failAt?: number; failIf?: (what: string) => boolean; failCode?: number; failStatus?: number; failWith?: (m: string) => unknown; seen?: string[] } = {}): RootReader {
  const base = replaying(chainId, reads);
  let n = 0;
  const step = (what: string) => {
    o.seen?.push(what);
    // A transport failure by default; with failCode, a JSON-RPC error with that code; with failStatus, an HTTP error
    // with that status under a wrapping error (as viem carries them).
    const err = (m: string) =>
      o.failWith
        ? o.failWith(m)
        : o.failStatus !== undefined
        ? Object.assign(new Error(`wrapped: ${m}`), { cause: Object.assign(new Error(m), { status: o.failStatus }) })
        : Object.assign(new Error(m), o.failCode === undefined ? {} : { code: o.failCode });
    if (o.failIf?.(what)) throw err(`injected RPC failure (${what})`);
    if (++n === o.failAt) throw err(`injected RPC failure at read ${n} (${what})`);
  };
  return {
    getCode: async (a) => {
      const k = `${a.address.toLowerCase()}:${a.blockNumber ?? "latest"}`;
      step(`getCode ${k}`);
      if (o.code && k in o.code) return o.code[k] === "0x" ? undefined : o.code[k];
      return base.getCode(a);
    },
    getStorageAt: async (a) => {
      const k = `${a.address.toLowerCase()}:${a.blockNumber}`;
      step(`getStorageAt ${k}`);
      if (o.slot && k in o.slot) return o.slot[k];
      return base.getStorageAt(a);
    },
    request: async (a) => {
      step(a.method);
      const v = o.request?.(a) as Record<string, unknown> | undefined;
      // A block a test builds stands for the indexed block unless it names its own number or hash (item 2's test does).
      if (v && a.method === "eth_getBlockByNumber" && typeof v === "object" && !("number" in v) && !("hash" in v)) {
        const n = (a.params as [Hex])[0];
        return { number: n, hash: hashOf(n, chainId), ...v };
      }
      return v !== undefined ? v : base.request(a);
    },
  };
}

/** The indexed block's hash: the recorded block's own where its read is recorded (S254 relay 5, item 2: R11 checks
 *  the block it reads against it), else a stand-in (the hash then only keys R11's caches). */
const hashOf = (n: bigint | number | string, chainId?: number) => {
  const recorded = chainId === undefined ? undefined : (reads[replayKey("request", { chainId, method: "eth_getBlockByNumber", params: [toHex(BigInt(n)), true] })] as { hash?: Hex } | undefined);
  return recorded?.hash ?? keccak256(toHex(BigInt(n)));
};

function run(tx: string, c: RootReader, logs?: ReceiptLogLike[], txOver: { input?: Hex } = {}): Promise<R11Verdict> {
  const r = receipts[tx]!;
  return verifyRoot(c, { chainId: r.chainId, manager: DELEGATION_MANAGER, root: rootOf(tx), blockNumber: BigInt(r.blockNumber), blockHash: hashOf(r.blockNumber, r.chainId), tx: { hash: tx as Hex, ...txs[tx]!, ...txOver }, logs: logs ?? r.logs });
}

const REDEEM_ABI = parseAbi(["function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)"]);
const DELEGATIONS_ABI = parseAbiParameters("(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]");
/** The recorded block of 0x75b5969b (Arbitrum 532,609,913): its one type-4 tx is 0x75b5969b, authorizing 0x5c580000. */
const authBlock = () => (r11Receipts as unknown as { blocks: Record<string, { transactions: { hash: string; type: string }[] }> }).blocks["42161:532609913"]!;
/** Assignment order: a Transfer under R11 never ranks above itself without it. */
const RANK: Record<string, number> = { terms: 2, possible: 1, ambiguous: 0, "unverified-root": 0 };
const reasonOf = (v: R11Verdict) => (v.pass ? "pass" : v.reason);
const at = (tx: string, d = 0n) => `${rootOf(tx).toLowerCase()}:${BigInt(receipts[tx]!.blockNumber) - d}`;
const designator = (impl: string) => `0xef0100${impl.slice(2).toLowerCase()}` as Hex;

beforeEach(() => resetR11());

describe("R11 the list", () => {
  it("twelve rows, Arbitrum One, Base, Polygon and Linea, each with a code hash and a pointer kind; the pinned proxy is 163 bytes", () => {
    expect(VERIFIED_DELEGATORS.map((r) => [r.chainId, r.name, r.pointer])).toEqual([
      [42161, "EIP7702StatelessDeleGator", "eip7702-designator"],
      [42161, "HybridDeleGator", "erc1967-slot"],
      [42161, "MultiSigDeleGator", "erc1967-slot"],
      [8453, "EIP7702StatelessDeleGator", "eip7702-designator"],
      [8453, "HybridDeleGator", "erc1967-slot"],
      [8453, "MultiSigDeleGator", "erc1967-slot"],
      [137, "EIP7702StatelessDeleGator", "eip7702-designator"],
      [137, "HybridDeleGator", "erc1967-slot"],
      [137, "MultiSigDeleGator", "erc1967-slot"],
      [59144, "EIP7702StatelessDeleGator", "eip7702-designator"],
      [59144, "HybridDeleGator", "erc1967-slot"],
      [59144, "MultiSigDeleGator", "erc1967-slot"],
    ]);
    expect(PINNED_PROXY.size).toBe(163);
  });

  // Polygon's and Linea's rows: accounts-polygon-linea.test.ts.
  it("each listed implementation's recorded code hashes to its row, on Arbitrum One and Base", () => {
    for (const r of VERIFIED_DELEGATORS.filter((x) => x.chainId === 42161 || x.chainId === 8453)) {
      const code = reads[replayKey("getCode", { chainId: r.chainId, address: r.implementation, blockNumber: "latest" })] as Hex;
      expect(keccak256(code), `${r.chainId} ${r.name}`).toBe(r.codeHash);
    }
  });

  it("a designator is exactly 0xef0100 || 20 bytes; anything longer or shorter is not one", () => {
    const impl = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B";
    expect(designatorTarget(designator(impl))).toBe(getAddress(impl));
    expect(designatorTarget(`${designator(impl)}00` as Hex)).toBeNull();
    expect(designatorTarget(designator(impl).slice(0, -2) as Hex)).toBeNull();
    const verified = new Set([impl.toLowerCase()]);
    expect(codeShape(42161, designator(impl), verified)).toBe("eip7702");
    // The HybridDeleGator is listed behind a proxy only: a designator to it is not listed.
    expect(codeShape(42161, designator("0x48dBe696A4D990079e039489bA2053B36E8FFEC4"), new Set(["0x48dbe696a4d990079e039489ba2053b36e8ffec4"]))).toBe("unlisted");
    expect(codeShape(10, designator(impl), verified)).toBe("unlisted");
  });
});

describe("R11 the checks (recorded receipts and reads)", () => {
  it("listed 7702 root, the same designator at N-1 and N: passes (Arbitrum 0x841c0a4e, 0x0675b348…)", async () => {
    expect(await run(LISTED_TX, client(42161))).toEqual({ pass: true });
  });

  // S254 ruling 3: the relay described 0x5c580000 as re-pointed to 0xb0ba02b8 at its redemption. The chain says
  // otherwise: no code at 532,609,912 and the listed EIP7702StatelessDeleGator designator at 532,609,913 (set by its
  // own authorization in 0x75b5969b); the designator to 0xb0ba02b8 is at the head (read 2026-12-14), set later. So
  // the unlisted case is simulated: 0xb0ba02b8 is put at N-1 and N.
  it("SIMULATED unlisted 7702 root: Arbitrum 0x5c580000 given 0xef0100||0xb0ba02b8 at N-1 and N fails as not on the list (on chain it was listed at N)", async () => {
    const bad = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    const v = await run(REPOINTED_TX, client(42161, { code: { [at(REPOINTED_TX)]: bad, [at(REPOINTED_TX, 1n)]: bad } }));
    expect(reasonOf(v)).toBe("unlisted-code");
  });

  it("the same root as recorded (no code at N-1, the designator at N, set by its own authorization in the redemption tx): passes (S254 ruling 1)", async () => {
    expect(await run(REPOINTED_TX, client(42161))).toEqual({ pass: true });
  });

  // S254 ruling 3: the relay described 0x841c0a4e as cleared after its redemption. On chain it still holds the listed
  // EIP7702StatelessDeleGator designator at the head (read 2026-12-14), as at 532,523,741 and 532,523,742. The
  // clearing is simulated: the head read is replaced by no code.
  it("SIMULATED code cleared after the redemption (Arbitrum 0x841c0a4e, listed at N-1 and N; on chain still listed at the head): passes; the rule never reads the root at the head", async () => {
    const seen: string[] = [];
    const root = rootOf(LISTED_TX).toLowerCase();
    expect(await run(LISTED_TX, client(42161, { code: { [`${root}:latest`]: "0x" }, seen }))).toEqual({ pass: true });
    expect(seen.filter((s) => s.startsWith(`getCode ${root}`))).toEqual([`getCode ${at(LISTED_TX)}`, `getCode ${at(LISTED_TX, 1n)}`]);
  });

  it("the real same-tx pattern passes: Base 0x454a1f17 (0xc23bf8d0…, one of the 427 S253 failures), no code at 69,658,976, the designator at 69,658,977, set by its authorization in that tx", async () => {
    expect(receipts[CHANGED_TX]!.blockNumber).toBe(69_658_977);
    expect(await run(CHANGED_TX, client(8453))).toEqual({ pass: true });
  });

  it("the same pattern plus an authorization for the root in another tx of block N: fails as changed in that block", async () => {
    const block = authBlock();
    const own = block.transactions.find((t) => t.type === "0x4")!;
    const other = { ...own, hash: `0x${"ab".repeat(32)}` };
    const v = await run(REPOINTED_TX, client(42161, { request: (a) => (a.method === "eth_getBlockByNumber" ? { transactions: [...block.transactions, other] } : undefined) }));
    expect(reasonOf(v)).toBe("code-changed");
    expect(v.pass ? "" : v.detail).toMatch(/another transaction/);
  });

  it("the recorded block 532,609,913 plus another tx holding a copy of its authorization that does not recover (r = 5, on no curve point), has r out of range, or names chain 1: passes, the copy skipped and counted", async () => {
    const block = authBlock() as unknown as { transactions: { hash: string; type: string; authorizationList?: Record<string, string>[] }[] };
    const own = block.transactions.find((t) => t.type === "0x4")!;
    for (const [why, bad] of [["does-not-recover", { r: "0x5" }], ["signature", { r: `0x${"ff".repeat(32)}` }], ["chain-id", { chainId: "0x1" }]] as const) {
      resetR11();
      const other = { ...own, hash: `0x${"ab".repeat(32)}`, authorizationList: own.authorizationList!.map((a) => ({ ...a, ...bad })) };
      const v = await run(REPOINTED_TX, client(42161, { request: (a) => (a.method === "eth_getBlockByNumber" ? { transactions: [...block.transactions, other] } : undefined) }));
      expect(v, why).toEqual({ pass: true });
      expect(R11_STATS.skippedAuthorizations, why).toEqual({ [why]: own.authorizationList!.length });
    }
  });

  it("listed at N-1 and N, and an authorization for the root only in another tx of block N: fails as changed in that block", async () => {
    const listed = designator("0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B");
    const block = authBlock();
    // The own tx stays in the block (relay 4, item 1), now with no authorization; its authorization moves to another tx.
    const moved = { transactions: [...block.transactions.map((t) => (t.type === "0x4" ? { ...t, hash: `0x${"cd".repeat(32)}` } : t)), { hash: REPOINTED_TX, type: "0x2" }] };
    const v = await run(REPOINTED_TX, client(42161, { code: { [at(REPOINTED_TX)]: listed, [at(REPOINTED_TX, 1n)]: listed }, request: (a) => (a.method === "eth_getBlockByNumber" ? moved : undefined) }));
    expect(reasonOf(v)).toBe("code-changed");
  });

  // S254 relay 3, item 1: PE's case (proto #393 section 8, test_fork_S254_stateless7702_repointWithinBlock_noLog).
  it("PE repoint within the block: two other txs of block N re-point the root and point it back, no log, the code at N-1 and N both listed: not verified", async () => {
    const LISTED = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B" as Address;
    const UNLISTED = "0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7" as Address;
    const N = 532_609_913n;
    const account = privateKeyToAccount(generatePrivateKey());
    const root = account.address;
    const raw = (a: { chainId: number; address: Address; nonce: number; yParity?: number; r: Hex; s: Hex }) => ({ chainId: toHex(a.chainId), address: a.address, nonce: toHex(a.nonce), yParity: toHex(a.yParity ?? 0), r: a.r, s: a.s });
    const away = raw(await account.signAuthorization({ chainId: 42161, address: UNLISTED, nonce: 1 }));
    const back = raw(await account.signAuthorization({ chainId: 42161, address: LISTED, nonce: 2 }));
    const OWN = `0x${"11".repeat(32)}` as Hex;
    const block = { transactions: [{ hash: `0x${"a1".repeat(32)}`, type: "0x4", authorizationList: [away] }, { hash: OWN, type: "0x2" }, { hash: `0x${"a2".repeat(32)}`, type: "0x4", authorizationList: [back] }] };
    const c = client(42161, {
      code: { [`${root.toLowerCase()}:${N - 1n}`]: designator(LISTED), [`${root.toLowerCase()}:${N}`]: designator(LISTED) },
      request: (a) => (a.method === "eth_getBlockByNumber" ? block : undefined),
    });
    const v = await verifyRoot(c, { chainId: 42161, manager: DELEGATION_MANAGER, root, blockNumber: N, blockHash: hashOf(N, 42161), tx: { hash: OWN, to: null, input: null }, logs: [] });
    expect(v).toMatchObject({ pass: false, reason: "code-changed" });
    expect(v.pass ? "" : v.detail).toMatch(/another transaction/);
  });

  // S254 relay 3, item 3(b): check 1's designator is the one in force when the redemption tx runs, not the block's
  // start (N-1) alone nor its end (N) alone. With the root's authorization in its own tx and none elsewhere, the code
  // at N is what the tx ran under; with one elsewhere, nothing is passed (PE repoint test above).
  it("the designator is taken as of the redemption tx: unlisted at the block's start and listed by the tx's own authorization passes; listed at the start and unlisted after the tx fails", async () => {
    const listed = designator("0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B");
    const unlisted = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    expect(await run(REPOINTED_TX, client(42161, { code: { [at(REPOINTED_TX, 1n)]: unlisted, [at(REPOINTED_TX)]: listed } }))).toEqual({ pass: true });
    resetR11();
    expect(reasonOf(await run(REPOINTED_TX, client(42161, { code: { [at(REPOINTED_TX, 1n)]: listed, [at(REPOINTED_TX)]: unlisted } })))).toBe("unlisted-code");
  });

  // S254 relay 4, item 1: the block's evidence must be whole.
  it("block evidence that is not whole is incomplete (definitive), never a pass: hashes in place of objects, an empty list, an entry without a hash or a type, the redemption's own tx missing", async () => {
    const block = authBlock();
    const cases: [string, unknown][] = [
      ["hashes in place of objects", { transactions: block.transactions.map((t) => t.hash) }],
      ["an empty list", { transactions: [] }],
      ["an entry without a type", { transactions: [...block.transactions, { hash: `0x${"ee".repeat(32)}` }] }],
      ["an entry without a hash", { transactions: [...block.transactions, { type: "0x2" }] }],
      ["the own tx missing", { transactions: block.transactions.filter((t) => t.hash.toLowerCase() !== REPOINTED_TX) }],
    ];
    for (const [why, b] of cases) {
      resetR11();
      // Both shapes of 7702 root: one whose code changed in the block (the recorded one), one listed at N-1 and N.
      for (const code of [{}, { [at(REPOINTED_TX, 1n)]: designator("0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B") }]) {
        resetR11();
        const v = await run(REPOINTED_TX, client(42161, { code, request: (a) => (a.method === "eth_getBlockByNumber" ? b : undefined) }));
        expect(v, why).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive", read: "eth_getBlockByNumber" });
      }
    }
  });

  // S254 relay 4, item 4.
  it("a reorg: the same block number with another hash reuses nothing; the same hash reuses every read", async () => {
    const block = authBlock();
    const own = block.transactions.find((t) => t.type === "0x4")!;
    const r = receipts[REPOINTED_TX]!;
    const H1 = `0x${"01".repeat(32)}` as Hex; // the fork's hash
    const H2 = hashOf(r.blockNumber, 42161); // the canonical block's (recorded)
    // The fork: another tx authorizes the root. Each answer names its own hash (S254 relay 5, item 2).
    const forked = { number: toHex(BigInt(r.blockNumber)), hash: H1, transactions: [...block.transactions, { ...own, hash: `0x${"ab".repeat(32)}` }] };
    let answer: unknown = forked;
    const seen: string[] = [];
    const c = client(42161, { seen, request: (a) => (a.method === "eth_getBlockByNumber" ? answer : undefined) });
    const at = (blockHash: Hex) => verifyRoot(c, { chainId: 42161, manager: DELEGATION_MANAGER, root: rootOf(REPOINTED_TX), blockNumber: BigInt(r.blockNumber), blockHash, tx: { hash: REPOINTED_TX as Hex, ...txs[REPOINTED_TX]! }, logs: r.logs });
    expect(reasonOf(await at(H1))).toBe("code-changed");
    const first = seen.length;
    // The canonical block at the same number, after the reorg: every per-block read is made again, and it passes.
    answer = undefined;
    expect(await at(H2)).toEqual({ pass: true });
    const second = seen.slice(first);
    expect(second.filter((w) => w.startsWith(`getCode ${rootOf(REPOINTED_TX).toLowerCase()}`)).length).toBe(2);
    expect(second).toContain("eth_getBlockByNumber");
    // The first hash again: answered from its own cache, unchanged by the second.
    const before = seen.length;
    expect(reasonOf(await at(H1))).toBe("code-changed");
    expect(seen.length).toBe(before);
  });

  it("code differs between N-1 and N with no authorization for the root anywhere in block N: fails as changed in that block", async () => {
    const v = await run(CHANGED_TX, client(8453, { request: (a) => (a.method === "eth_getBlockByNumber" ? { transactions: [{ hash: CHANGED_TX, type: "0x2" }] } : undefined) }));
    expect(reasonOf(v)).toBe("code-changed");
    expect(v.pass ? "" : v.detail).toMatch(/no authorization for it is in the redemption's own transaction/);
  });

  describe("two authorizations for one root inside the redemption tx (a fresh key, signed here)", () => {
    const LISTED_IMPL = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B" as Address;
    const UNLISTED_IMPL = "0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7" as Address;
    const OWN = `0x${"11".repeat(32)}` as Hex;
    const N = 532_609_913n;

    type Signed = { chainId: number; address: Address; nonce: number; yParity?: number; r: Hex; s: Hex };
    const rawOf = (a: Signed) => ({ chainId: toHex(a.chainId), address: a.address, nonce: toHex(a.nonce), yParity: toHex(a.yParity ?? 0), r: a.r, s: a.s });
    const OTHER = `0x${"33".repeat(32)}` as Hex;

    /** `other`: the authorization list of another type-4 tx in block N, made with the root's key. */
    async function synthetic(last: Address, other?: (account: ReturnType<typeof privateKeyToAccount>) => Promise<unknown[]>) {
      const account = privateKeyToAccount(generatePrivateKey());
      const root = account.address;
      const auths = [await account.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 0 }), await account.signAuthorization({ chainId: 42161, address: last, nonce: 1 })];
      const raw = auths.map(rawOf);
      const block = { transactions: [{ hash: OWN, type: "0x4", authorizationList: raw }, ...(other ? [{ hash: OTHER, type: "0x4", authorizationList: await other(account) }] : [])] };
      // One redeemDelegations batch naming the root, default mode, seen in a trace (the tx is not a direct call).
      const ctx = encodeAbiParameters(DELEGATIONS_ABI, [[{ delegate: root, delegator: root, authority: `0x${"ff".repeat(32)}`, caveats: [], salt: 0n, signature: "0x" }]]);
      const input = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [[ctx], [`0x${"00".repeat(32)}`], ["0x"]] });
      const c = client(42161, {
        code: { [`${root.toLowerCase()}:${N - 1n}`]: "0x", [`${root.toLowerCase()}:${N}`]: designator(last) },
        request: (a) => (a.method === "eth_getBlockByNumber" ? block : a.method === "debug_traceTransaction" ? { to: DELEGATION_MANAGER, input } : undefined),
      });
      return verifyRoot(c, { chainId: 42161, manager: DELEGATION_MANAGER, root, blockNumber: N, blockHash: hashOf(N, 42161), tx: { hash: OWN, to: null, input: null }, logs: [] });
    }

    it("ending on a listed designator: passes", async () => {
      expect(await synthetic(LISTED_IMPL)).toEqual({ pass: true });
    });

    it("ending on an unlisted designator: fails at check 1, not on the list", async () => {
      expect(reasonOf(await synthetic(UNLISTED_IMPL))).toBe("unlisted-code");
    });

    // S254 relay 2, item 2: an authorization the protocol skips changes no code, so it is skipped here and counted.
    it("a block with one valid and one invalid authorization: the complete, provably invalid one (another chain, does not recover, r or s out of range, bad y-parity) is skipped and counted, never incomplete", async () => {
      const cases: [string, (a: ReturnType<typeof privateKeyToAccount>) => Promise<unknown[]>][] = [
        ["chain-id", async (a) => [rawOf(await a.signAuthorization({ chainId: 1, address: UNLISTED_IMPL, nonce: 2 }))]],
        ["does-not-recover", async (a) => [{ ...rawOf(await a.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 2 })), r: "0x5" }]],
        ["signature", async (a) => [{ ...rawOf(await a.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 2 })), s: `0x${"ff".repeat(32)}` }]],
        ["signature", async (a) => [{ ...rawOf(await a.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 2 })), r: `0x${"ff".repeat(32)}` }]],
        ["y-parity", async (a) => [{ ...rawOf(await a.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 2 })), yParity: "0x5" }]],
      ];
      for (const [why, other] of cases) {
        resetR11();
        expect(await synthetic(LISTED_IMPL, other), why).toEqual({ pass: true });
        expect(R11_STATS.skippedAuthorizations, why).toEqual({ [why]: 1 });
      }
    });

    // S254 relay 5, item 1: an entry missing a field, or one that does not parse, is not an invalid authorization.
    it("an authorization entry missing a field or not parsing in another tx: incomplete (definitive), never skipped", async () => {
      const bad: [string, (r: Record<string, string>) => unknown][] = [
        ["address too short", (r) => ({ ...r, address: "0x1234" })],
        ["no address", ({ address: _, ...r }) => r],
        ["no r", ({ r: _, ...r }) => r],
        ["no s", ({ s: _, ...r }) => r],
        ["no nonce", ({ nonce: _, ...r }) => r],
        ["no chainId", ({ chainId: _, ...r }) => r],
        ["no yParity and no v", ({ yParity: _, ...r }) => r],
        ["nonce not hex", (r) => ({ ...r, nonce: "12" })],
        ["s longer than 32 bytes", (r) => ({ ...r, s: `0x1${"00".repeat(32)}` })],
        ["not an object", () => "0xdeadbeef"],
        ["null", () => null],
      ];
      for (const [why, f] of bad) {
        resetR11();
        const v = await synthetic(LISTED_IMPL, async (a) => [f(rawOf(await a.signAuthorization({ chainId: 42161, address: UNLISTED_IMPL, nonce: 2 })) as Record<string, string>)]);
        expect(v, why).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive", read: "eth_getBlockByNumber" });
        expect(R11_STATS.skippedAuthorizations, why).toEqual({});
      }
      // v in place of yParity is complete.
      resetR11();
      expect(await synthetic(LISTED_IMPL, async (a) => [(({ yParity, ...r }) => ({ ...r, v: yParity }))(rawOf(await a.signAuthorization({ chainId: 1, address: UNLISTED_IMPL, nonce: 2 })))])).toEqual({ pass: true });
    });

    // S254 relay 4, item 8: nonces stay bigint; one at 2^64 - 1 or above is invalid (skipped and counted).
    const signedAt = async (a: ReturnType<typeof privateKeyToAccount>, chainId: number, address: Address, nonce: bigint) => {
      // viem's own encoding, given a bigint nonce (numberToHex takes one), signed as a raw hash.
      const sig = parseSignature(await a.sign({ hash: hashAuthorization({ chainId, address, nonce: nonce as never }) }));
      return { chainId: toHex(chainId), address, nonce: toHex(nonce), yParity: toHex(sig.yParity!), r: sig.r, s: sig.s };
    };

    it("a valid authorization in the other tx with a nonce above 2^53 (2^53 + 1, 2^64 - 2) recovers to the root and counts: changed in the block", async () => {
      for (const nonce of [2n ** 53n + 1n, 2n ** 64n - 2n]) {
        resetR11();
        const v = await synthetic(LISTED_IMPL, async (a) => [await signedAt(a, 42161, UNLISTED_IMPL, nonce)]);
        expect(reasonOf(v), String(nonce)).toBe("code-changed");
        expect(R11_STATS.skippedAuthorizations).toEqual({});
      }
    });

    it("an authorization whose nonce is exactly 2^64 - 1 is invalid: skipped and counted, never incomplete", async () => {
      resetR11();
      expect(await synthetic(LISTED_IMPL, async (a) => [await signedAt(a, 42161, UNLISTED_IMPL, 2n ** 64n - 1n)])).toEqual({ pass: true });
      expect(R11_STATS.skippedAuthorizations).toEqual({ nonce: 1 });
    });

    // S254 relay 6: outside the encoding is incomplete, not skipped.
    it("an authorization whose nonce is 2^64 or more is outside its encoding: incomplete (definitive), never skipped", async () => {
      for (const nonce of [2n ** 64n, 2n ** 200n]) {
        resetR11();
        expect(await synthetic(LISTED_IMPL, async (a) => [await signedAt(a, 42161, UNLISTED_IMPL, nonce)]), String(nonce)).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive", read: "eth_getBlockByNumber" });
        expect(R11_STATS.skippedAuthorizations).toEqual({});
      }
    });

    it("authorityOf agrees with viem's recoverAuthorizationAddress where a nonce fits a number", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      for (const nonce of [0, 1, 2 ** 40]) {
        const a = await account.signAuthorization({ chainId: 42161, address: LISTED_IMPL, nonce });
        const raw = rawOf(a);
        expect(await authorityOf(raw as never)).toBe(account.address);
        expect(await recoverAuthorizationAddress({ authorization: a })).toBe(account.address);
      }
    });

    it("the same root's valid authorization in the other tx, for this chain or for chain 0, still counts: changed in the block", async () => {
      for (const chainId of [42161, 0]) {
        resetR11();
        const v = await synthetic(LISTED_IMPL, async (a) => [rawOf(await a.signAuthorization({ chainId, address: UNLISTED_IMPL, nonce: 2 }))]);
        expect(reasonOf(v), String(chainId)).toBe("code-changed");
        expect(R11_STATS.skippedAuthorizations).toEqual({});
      }
    });
  });

  it("proxy root with the pinned proxy hash and a listed slot: passes (Base 0xe6e70ab8, HybridDeleGator)", async () => {
    expect(await run(PROXY_TX, client(8453))).toEqual({ pass: true });
  });

  it("proxy root with a listed slot but other proxy code: fails as not on the list", async () => {
    const code = reads[replayKey("getCode", { chainId: 8453, address: rootOf(PROXY_TX), blockNumber: BigInt(receipts[PROXY_TX]!.blockNumber) })] as Hex;
    const other = `${code.slice(0, -2)}${code.endsWith("00") ? "01" : "00"}` as Hex;
    expect(keccak256(other)).not.toBe(PINNED_PROXY.codeHash);
    const v = await run(PROXY_TX, client(8453, { code: { [at(PROXY_TX)]: other, [at(PROXY_TX, 1n)]: other } }));
    expect(reasonOf(v)).toBe("unlisted-code");
  });

  it("proxy root whose slot names an unlisted implementation: fails as not on the list; a slot change at N-1: changed", async () => {
    const unlisted = pad("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    expect(reasonOf(await run(PROXY_TX, client(8453, { slot: { [at(PROXY_TX)]: unlisted } })))).toBe("unlisted-code");
    resetR11();
    const multisig = pad("0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7".toLowerCase() as Hex);
    expect(reasonOf(await run(PROXY_TX, client(8453, { slot: { [at(PROXY_TX, 1n)]: multisig } })))).toBe("code-changed");
  });

  it("proxy root with an Upgraded log of its own in the receipt: fails as upgraded in that transaction", async () => {
    const root = rootOf(PROXY_TX);
    const logs = [...receipts[PROXY_TX]!.logs, { address: root, topics: [UPGRADED_TOPIC, pad("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7")], data: "0x" as Hex, logIndex: 999 }];
    expect(reasonOf(await run(PROXY_TX, client(8453), logs))).toBe("upgraded");
  });

  // S254 relay 3, item 3(a).
  it("an Upgraded log from the root disqualifies it whatever address it names: listed implementations, the slot's own, zero, unlisted; proxy or 7702 root", async () => {
    const named = [...new Set(VERIFIED_DELEGATORS.map((d) => d.implementation.toLowerCase())), "0x0000000000000000000000000000000000000000", "0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7"] as Hex[];
    for (const tx of [PROXY_TX, LISTED_TX])
      for (const impl of named) {
        resetR11();
        const logs = [...receipts[tx]!.logs, { address: rootOf(tx), topics: [UPGRADED_TOPIC, pad(impl)], data: "0x" as Hex, logIndex: 999 }];
        expect(reasonOf(await run(tx, client(receipts[tx]!.chainId), logs)), `${tx.slice(0, 10)} ${impl}`).toBe("upgraded");
      }
  });

  // S254 relay 3, item 2: an opcode walk, PUSH1-PUSH32 data skipped.
  it("the pinned 163-byte proxy bytecode holds no SSTORE (0x55) opcode", () => {
    const code = reads[replayKey("getCode", { chainId: 8453, address: rootOf(PROXY_TX), blockNumber: BigInt(receipts[PROXY_TX]!.blockNumber) })] as Hex;
    expect(keccak256(code)).toBe(PINNED_PROXY.codeHash);
    const bytes = Buffer.from(code.slice(2), "hex");
    expect(bytes.length).toBe(PINNED_PROXY.size);
    const ops: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const op = bytes[i]!;
      ops.push(op);
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f; // PUSH1..PUSH32: skip the immediate
    }
    expect(ops).not.toContain(0x55);
    // The walk is real: the proxy delegates (DELEGATECALL 0xf4) and reads the slot (SLOAD 0x54).
    expect(ops).toContain(0xf4);
    expect(ops).toContain(0x54);
  });

  it("proxy root that emitted Upgraded in another tx of block N: fails as changed in that block", async () => {
    const v = await run(PROXY_TX, client(8453, { request: (a) => (a.method === "eth_getLogs" ? [{ transactionHash: "0x01" }] : undefined) }));
    expect(reasonOf(v)).toBe("code-changed");
  });

  // S254 relay 4, item 2.
  it("a trace must cover the receipt's root links as a multiset, repeated roots counted: one batch for a root with two root links is incomplete; two pass", async () => {
    const r = receipts[TWO_IN_ONE]!;
    const root = rootOf(TWO_IN_ONE);
    const links = rootLinks(r.logs, DELEGATION_MANAGER).filter((l) => decodeRedeemedDelegation(l).rootDelegator.toLowerCase() === root.toLowerCase()).length;
    expect(links).toBe(2);
    const ctx = encodeAbiParameters(DELEGATIONS_ABI, [[{ delegate: root, delegator: root, authority: `0x${"ff".repeat(32)}`, caveats: [], salt: 0n, signature: "0x" }]]);
    const call = (n: number) => ({ to: DELEGATION_MANAGER, input: encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [Array(n).fill(ctx), Array(n).fill(`0x${"00".repeat(32)}`), Array(n).fill("0x")] }) });
    const traced = (trace: unknown) => client(42161, { request: (a) => (a.method === "debug_traceTransaction" ? trace : undefined) });
    expect(await run(TWO_IN_ONE, traced(call(1)))).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive", read: "debug_traceTransaction" });
    resetR11();
    // Two frames of one batch each also cover it; so does one frame of two.
    expect(await run(TWO_IN_ONE, traced({ to: "0x0000000000000000000000000000000000000001", input: "0x", calls: [call(1), call(1)] }))).toEqual({ pass: true });
    resetR11();
    expect(await run(TWO_IN_ONE, traced(call(2)))).toEqual({ pass: true });
    resetR11();
    // A batch for another root does not stand in for this one.
    const other = encodeAbiParameters(DELEGATIONS_ABI, [[{ delegate: root, delegator: "0x00000000000000000000000000000000000000a1", authority: `0x${"ff".repeat(32)}`, caveats: [], salt: 0n, signature: "0x" }]]);
    const mixed = { to: DELEGATION_MANAGER, input: encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [[ctx, other], [`0x${"00".repeat(32)}`, `0x${"00".repeat(32)}`], ["0x", "0x"]] }) };
    expect(await run(TWO_IN_ONE, traced(mixed))).toMatchObject({ reason: "incomplete", failure: "definitive" });
  });

  it("calldata covers the root links only as a multiset: a direct call with as many batches as links, but for another root, falls back to the trace", async () => {
    const r = receipts[TWO_IN_ONE]!;
    const root = rootOf(TWO_IN_ONE);
    const other = encodeAbiParameters(DELEGATIONS_ABI, [[{ delegate: root, delegator: "0x00000000000000000000000000000000000000a1", authority: `0x${"ff".repeat(32)}`, caveats: [], salt: 0n, signature: "0x" }]]);
    const input = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [[other, other], [`0x${"00".repeat(32)}`, `0x${"00".repeat(32)}`], ["0x", "0x"]] });
    const seen: string[] = [];
    const v = await verifyRoot(client(42161, { seen }), { chainId: 42161, manager: DELEGATION_MANAGER, root, blockNumber: BigInt(r.blockNumber), blockHash: hashOf(r.blockNumber, r.chainId), tx: { hash: TWO_IN_ONE as Hex, to: DELEGATION_MANAGER, input }, logs: r.logs });
    expect(seen).toContain("debug_traceTransaction");
    expect(v).toEqual({ pass: true }); // the recorded trace covers both
  });

  it("try mode by calldata: the root's batch with exec type 0x01 fails", async () => {
    const abi = parseAbi(["function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)"]);
    // 0x7c473786 calls the manager directly with one batch: its own calldata gives the mode.
    const { input } = txs[PROXY_TX]!;
    expect(redeemBatches(input).map((b) => b.root.toLowerCase())).toEqual([rootOf(PROXY_TX).toLowerCase()]);
    const { args } = decodeFunctionData({ abi, data: input });
    const modes = (args[1] as Hex[]).map((m) => `${m.slice(0, 4)}01${m.slice(6)}` as Hex);
    const tryInput = encodeFunctionData({ abi, functionName: "redeemDelegations", args: [args[0], modes, args[2]] });
    expect(await run(PROXY_TX, client(8453))).toEqual({ pass: true });
    resetR11();
    expect(reasonOf(await run(PROXY_TX, client(8453), undefined, { input: tryInput }))).toBe("try-mode");
  });

  it("try mode by log: TryExecuteUnsuccessful from the root in the receipt fails", async () => {
    const logs = [...receipts[LISTED_TX]!.logs, { address: rootOf(LISTED_TX), topics: [TRY_EXECUTE_UNSUCCESSFUL_TOPIC], data: "0x" as Hex, logIndex: 999 }];
    expect(reasonOf(await run(LISTED_TX, client(42161), logs))).toBe("try-mode");
  });

  it("a trace with no redeemDelegations batch for the root: could not be completed", async () => {
    // 0x75b167e4 is a router call: the modes come from the trace.
    const v = await run(TWO_IN_ONE, client(42161, { request: (a) => (a.method === "debug_traceTransaction" ? { to: "0x0000000000000000000000000000000000000001", input: "0x", calls: [] } : undefined) }));
    expect(reasonOf(v)).toBe("incomplete");
  });

  // S254 relay 2, ruling 4: a read that still fails after the transport's retries is "incomplete" (transport), never
  // rethrown; a definitive answer is "incomplete" (definitive): -32601, -32004, HTTP 404/405/501, data that does not
  // decode, no batch naming the root.
  const everyRead = async (tx: string, over: (k: number) => Parameters<typeof client>[1], check: (v: R11Verdict, why: string) => void) => {
    const chainId = receipts[tx]!.chainId;
    const seen: string[] = [];
    resetR11();
    expect(await run(tx, client(chainId, { seen }))).toEqual({ pass: true });
    expect(seen.length).toBeGreaterThan(3);
    for (let k = 1; k <= seen.length; k++) {
      resetR11();
      check(await run(tx, client(chainId, over(k))), `${tx.slice(0, 10)} read ${k}: ${seen[k - 1]}`);
    }
  };

  it("a transport failure on any read (after the transport's retries): could not be completed, not rethrown", async () => {
    for (const tx of [LISTED_TX, PROXY_TX, TWO_IN_ONE])
      await everyRead(tx, (k) => ({ failAt: k }), (v, why) => {
        expect(v, why).toMatchObject({ pass: false, reason: "incomplete", failure: "transport" });
        expect((v as { read?: string }).read, why).toMatch(/^(getCode|getStorageAt|eth_|debug_)/);
        expect((v as { detail: string }).detail, why).not.toMatch(/injected|http|:\/\//);
      });
  });

  it("a method the RPC does not support on any read (-32601, -32004): could not be completed, definitive", async () => {
    for (const failCode of [-32601, -32004])
      for (const tx of [LISTED_TX, PROXY_TX, TWO_IN_ONE])
        await everyRead(tx, (k) => ({ failAt: k, failCode }), (v, why) => expect(v, `${failCode} ${why}`).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive" }));
  });

  it("HTTP 404, 405 and 501 under a wrapping error are definitive; 429, 500, 503 are the transport's", async () => {
    for (const [failStatus, failure] of [[404, "definitive"], [405, "definitive"], [501, "definitive"], [429, "transport"], [500, "transport"], [503, "transport"]] as const) {
      resetR11();
      expect(await run(LISTED_TX, client(42161, { failAt: 1, failStatus }))).toMatchObject({ pass: false, reason: "incomplete", failure });
    }
  });

  it("other JSON-RPC codes (429, -32005 limit, -32603 internal) are the transport's: could not be completed", async () => {
    for (const code of [429, -32005, -32603]) {
      resetR11();
      expect(await run(LISTED_TX, client(42161, { failAt: 1, failCode: code }))).toMatchObject({ pass: false, reason: "incomplete", failure: "transport" });
    }
  });

  it("a null block or a null trace is the transport's: could not be completed", async () => {
    expect(await run(LISTED_TX, client(42161, { request: (a) => (a.method === "eth_getBlockByNumber" ? null : undefined) }))).toMatchObject({ reason: "incomplete", failure: "transport", read: "eth_getBlockByNumber" });
    resetR11();
    expect(await run(TWO_IN_ONE, client(42161, { request: (a) => (a.method === "debug_traceTransaction" ? null : undefined) }))).toMatchObject({ reason: "incomplete", failure: "transport", read: "debug_traceTransaction" });
  });

  // S254 relay 3: a fault in the rule's own code is "internal", distinct from a read's failure, and never reported.
  it("a fault in the rule's own code (not a read): incomplete with failure 'internal', never 'transport', never sent to Sentry", async () => {
    const broken = [{ address: rootOf(LISTED_TX), topics: undefined, data: "0x", logIndex: 1 }] as unknown as ReceiptLogLike[];
    const v = await run(LISTED_TX, client(42161), broken);
    expect(v).toMatchObject({ pass: false, reason: "incomplete", failure: "internal", read: "none" });
    const posts: unknown[] = [];
    resetR11Reports();
    const sent = await reportR11Incomplete({ id: "x", chainId: 42161, blockNumber: 1n, txHash: "0x1", root: "0x2", read: "none", failure: "internal", detail: "" }, { SENTRY_DSN: "https://k@o1.example.invalid/1" }, (async (...a: unknown[]) => (posts.push(a), new Response("{}"))) as typeof fetch);
    expect(sent).toBe(false);
    expect(posts).toEqual([]);
    // Every failure value an "incomplete" verdict can carry, and only "transport" is ever sent.
    for (const failure of ["definitive", "internal"]) expect(await reportR11Incomplete({ id: failure, chainId: 1, blockNumber: 1n, txHash: "0x1", root: "0x2", read: "r", failure, detail: "" }, { SENTRY_DSN: "https://k@o1.example.invalid/1" }, (async () => new Response("{}")) as typeof fetch)).toBe(false);
    expect(await reportR11Incomplete({ id: "t", chainId: 1, blockNumber: 1n, txHash: "0x1", root: "0x2", read: "r", failure: "transport", detail: "" }, { SENTRY_DSN: "https://k@o1.example.invalid/1" }, (async () => new Response("{}")) as typeof fetch)).toBe(true);
  });

  // S254 relay 4, item 7: failure kinds.
  it("a local TypeError (or RangeError) thrown inside a read, with no RPC code or status: internal, not transport", async () => {
    for (const make of [(m: string) => new TypeError(m), (m: string) => new RangeError(m)])
      await everyRead(LISTED_TX, (k) => ({ failAt: k, failWith: make }), (v, why) => expect(v, why).toMatchObject({ pass: false, reason: "incomplete", failure: "internal" }));
    // A failed fetch is a TypeError that viem wraps in an error with an HTTP context: the transport's.
    resetR11();
    const wrapped = (m: string) => Object.assign(new Error(`HTTP request failed: ${m}`), { status: undefined, cause: new TypeError("fetch failed") });
    expect(await run(LISTED_TX, client(42161, { failAt: 1, failWith: wrapped }))).toMatchObject({ failure: "transport" });
    resetR11();
    const withStatus = (m: string) => Object.assign(new TypeError(m), { status: 503 });
    expect(await run(LISTED_TX, client(42161, { failAt: 1, failWith: withStatus }))).toMatchObject({ failure: "transport" });
  });

  it("a nested RPC error code is read through the cause chain: an inner -32601 or -32004 under an outer -32603 or 429 is definitive", async () => {
    for (const outer of [-32603, 429])
      for (const inner of [-32601, -32004]) {
        resetR11();
        const nested = (m: string) => Object.assign(new Error(m), { code: outer, cause: Object.assign(new Error("inner"), { cause: Object.assign(new Error("innermost"), { code: inner }) }) });
        expect(await run(LISTED_TX, client(42161, { failAt: 1, failWith: nested })), `${outer}/${inner}`).toMatchObject({ reason: "incomplete", failure: "definitive" });
      }
  });

  it("malformed data a read returns is definitive, not internal: a proxy slot that is not hex or is longer than a word, code that is not hex", async () => {
    for (const bad of ["0xzz", "0x" + "00".repeat(33), "12345", "0x1"]) {
      resetR11();
      expect(await run(PROXY_TX, client(8453, { slot: { [at(PROXY_TX)]: bad as Hex } })), bad).toMatchObject({ reason: "incomplete", failure: "definitive", read: "eth_getStorageAt" });
    }
    for (const bad of ["0xnothex", "0xabc"]) {
      resetR11();
      expect(await run(LISTED_TX, client(42161, { code: { [at(LISTED_TX)]: bad as Hex } })), bad).toMatchObject({ reason: "incomplete", failure: "definitive", read: "eth_getCode" });
    }
    resetR11();
    // An empty slot word ("0x") is an empty slot: not on the list, not incomplete.
    expect(reasonOf(await run(PROXY_TX, client(8453, { slot: { [at(PROXY_TX)]: "0x" } })))).toBe("unlisted-code");
  });

  // S254 relay 5, item 6.
  it("ERC-1967 slot evidence that is not empty must be a full 32-byte word: a 20-byte address, one byte, 31 bytes, at N or at N-1, is incomplete (definitive)", async () => {
    const r = receipts[PROXY_TX]!;
    const recordedSlot = (n: bigint) => reads[replayKey("getStorageAt", { chainId: 8453, address: rootOf(PROXY_TX), slot: ERC1967_IMPLEMENTATION_SLOT, blockNumber: n })] as Hex;
    const word = recordedSlot(BigInt(r.blockNumber));
    expect(word).toMatch(/^0x[0-9a-f]{64}$/); // the recorded slot is a full word naming the listed implementation
    const impl = `0x${word.slice(-40)}` as Hex;
    const before = `${rootOf(PROXY_TX).toLowerCase()}:${BigInt(r.blockNumber) - 1n}`;
    for (const [why, bad] of [["the implementation as 20 bytes", impl], ["one byte", "0x01"], ["31 bytes", `0x${word.slice(4)}`]] as const) {
      for (const key of [at(PROXY_TX), before]) {
        resetR11();
        expect(await run(PROXY_TX, client(8453, { slot: { [key]: bad as Hex } })), `${why} at ${key}`).toMatchObject({ pass: false, reason: "incomplete", failure: "definitive", read: "eth_getStorageAt" });
      }
    }
    resetR11();
    expect(await run(PROXY_TX, client(8453))).toEqual({ pass: true }); // the full words, as recorded
  });

  it("a failed read is not cached: the same root at the same block passes once the RPC answers", async () => {
    resetR11();
    expect(await run(LISTED_TX, client(42161, { failAt: 1 }))).toMatchObject({ reason: "incomplete" });
    expect(await run(LISTED_TX, client(42161))).toEqual({ pass: true });
  });

  it("data that does not decode: could not be completed (a block without a transaction list, a type-4 tx without its list, a trace whose call does not decode)", async () => {
    expect(reasonOf(await run(LISTED_TX, client(42161, { request: (a) => (a.method === "eth_getBlockByNumber" ? { transactions: "x" } : undefined) })))).toBe("incomplete");
    resetR11();
    const noList = { transactions: [{ hash: `0x${"22".repeat(32)}`, type: "0x4" }] };
    expect(reasonOf(await run(LISTED_TX, client(42161, { request: (a) => (a.method === "eth_getBlockByNumber" ? noList : undefined) })))).toBe("incomplete");
    resetR11();
    const badTrace = { to: DELEGATION_MANAGER, input: "0xcef6d209deadbeef" };
    expect(reasonOf(await run(TWO_IN_ONE, client(42161, { request: (a) => (a.method === "debug_traceTransaction" ? badTrace : undefined) })))).toBe("incomplete");
  });

  it("an implementation hash mismatch at start-up closes the rule for that chain, and only that chain", async () => {
    const hybrid = "0x48dbe696a4d990079e039489ba2053b36e8ffec4";
    const arb = client(42161, { code: { [`${hybrid}:latest`]: "0x6080" } });
    const v = await run(LISTED_TX, arb);
    expect(reasonOf(v)).toBe("unlisted-code");
    expect(v.pass ? "" : v.detail).toMatch(/closed on this chain/);
    // Cached for the chain: a second root on Arbitrum fails too, with no further implementation read.
    expect(reasonOf(await run(TWO_IN_ONE, arb))).toBe("unlisted-code");
    expect(await run(PROXY_TX, client(8453))).toEqual({ pass: true });
  });

  it("a chain with no list rows, and any other manager, fail as not on the list", async () => {
    const r = receipts[LISTED_TX]!;
    const x = { root: rootOf(LISTED_TX), blockNumber: BigInt(r.blockNumber), blockHash: hashOf(r.blockNumber, r.chainId), tx: { hash: LISTED_TX as Hex, ...txs[LISTED_TX]! }, logs: r.logs };
    expect(reasonOf(await verifyRoot(client(42161), { ...x, chainId: 10, manager: DELEGATION_MANAGER }))).toBe("unlisted-code");
    expect(reasonOf(await verifyRoot(client(42161), { ...x, chainId: 42161, manager: "0x0000000000000000000000000000000000000001" }))).toBe("unlisted-code");
  });

  it("reads are cached by (chain, root, block): a second redemption of the same root and block reads no code again", async () => {
    await run(PROXY_TX, client(8453));
    const calls = { ...R11_STATS.calls };
    await run(PROXY_TX, client(8453));
    expect(R11_STATS.calls).toEqual(calls);
    expect(R11_STATS.hits["root-code"]).toBe(1);
  });
});

// ── Through the handler ─────────────────────────────────────────────

async function index(txHash: string, over: Parameters<typeof client>[1] = {}, store = memoryDb(), logs?: ReceiptLogLike[]) {
  const r = logs ? { ...receipts[txHash]!, logs } : receipts[txHash]!;
  const { db, rows } = store;
  resetR11();
  const ev = tokenEvidence as { txFrom: Record<string, string>; storage: Record<string, string>; code: Record<string, string> };
  const rc = client(r.chainId, over);
  const or = <A,>(f: (a: A) => Promise<unknown>, g: (a: A) => unknown) => async (a: A) => {
    try {
      return await f(a);
    } catch (e) {
      if (!String((e as Error).message).startsWith("not recorded")) throw e;
      return g(a);
    }
  };
  const c = {
    getTransactionReceipt: async () => ({ logs: r.logs }),
    getStorageAt: or(rc.getStorageAt as any, (a: { address: string; slot: string; blockNumber: bigint }) => ev.storage[`${r.chainId}:${a.address.toLowerCase()}:${a.blockNumber}:${a.slot}`]),
    getCode: or(rc.getCode as any, (a: { address: string }) => ev.code[`${r.chainId}:${a.address.toLowerCase()}`]),
    request: or(rc.request as any, () => []),
  };
  const run = handlers.get("DelegationManager:RedeemedDelegation")!;
  for (const l of r.logs.filter((x) => x.topics[0] === REDEEMED_DELEGATION_TOPIC)) {
    await run({
      event: { args: decodeRedeemedDelegation(l), log: l, block: { number: BigInt(r.blockNumber), hash: hashOf(r.blockNumber, r.chainId), timestamp: 1_700_000_000n }, transaction: { hash: txHash as Hex, ...txs[txHash], from: ev.txFrom[txHash] ?? "0x0000000000000000000000000000000000000001" } },
      context: { chain: { id: r.chainId }, client: c, db },
    });
  }
  return { payments: rows(schema.externalPayments), redemptions: rows(schema.externalRedemptions), permissions: rows(schema.externalPermissions), incomplete: rows(schema.r11Incomplete) };
}

describe("R11 through the handler (0x75b167e4…, two redemptions by root 0x5a0a3340, Transfers 2 and 4)", () => {
  beforeEach(async () => {
    await import("../../src/external");
  });

  it("the root passes: both Transfers stay terms, with their permissions; no root_check", async () => {
    const { payments, redemptions } = await index(TWO_IN_ONE);
    expect(payments.map((p) => [p.logIndex, p.assignment, p.rootCheck]).sort()).toEqual([
      [2, "terms", null],
      [4, "terms", null],
    ]);
    expect(redemptions.map((r) => [r.rootCheck, r.shape === "c"])).toEqual([
      [null, false],
      [null, false],
    ]);
  });

  it("the root's code unlisted at N-1 and N: no terms, no pairing, (c), and the reason on every row", async () => {
    const bad = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    const { payments, redemptions, permissions } = await index(TWO_IN_ONE, { code: { [at(TWO_IN_ONE)]: bad, [at(TWO_IN_ONE, 1n)]: bad } });
    expect(payments.map((p) => [p.logIndex, p.assignment, p.permissionId, p.redemptionLogIndex, p.candidateRedemptions, p.rootCheck]).sort()).toEqual([
      [2, "unverified-root", null, null, [5, 6], "unlisted-code"],
      [4, "unverified-root", null, null, [5, 6], "unlisted-code"],
    ]);
    for (const r of redemptions) expect([r.enforcers, r.shape, r.label, r.hadTransfer, r.possiblyMoved, r.rootCheck]).toEqual([[], "c", LABEL.c, false, false, "unlisted-code"]);
    for (const p of permissions) {
      expect([p.shape, p.label]).toEqual(["c", LABEL.c]);
      expect(p.terms).not.toHaveProperty("enforcers");
      expect(p.terms).toMatchObject({ rootCheck: "unlisted-code" });
    }
  });

  it("the read says why, in the relay's words, and names no permission", async () => {
    const bad = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    const { payments, redemptions } = await index(TWO_IN_ONE, { code: { [at(TWO_IN_ONE)]: bad, [at(TWO_IN_ONE, 1n)]: bad } });
    const [f] = paymentFacts([payments[0]!], new Map());
    expect(f!.shape).toBe("c");
    expect(f!.label).toBe(LABEL.c);
    expect(f!.terms).toMatchObject({ assignment: "unverified-root", permissionId: null, permission: unverifiedRootPayment([5, 6], "unlisted-code") });
    expect(unverifiedRootPayment([5, 6], "unlisted-code")).toBe(
      "not determinable: the account that sent this Transfer ran the redemptions at RedeemedDelegation logs 5, 6 in this tx, and did not pass the verified-account check (R11): the account's code is not on the verified list; no redemption and no permission is assigned",
    );
    const [rf] = redemptionFacts([redemptions[0]!]);
    expect(rf!.terms).toMatchObject({ rootCheck: "unlisted-code", reason: unverifiedRedemption("unlisted-code") });
    expect(R11_REASON).toEqual({
      "unlisted-code": "the account's code is not on the verified list",
      "code-changed": "the reader could not establish which account code ran",
      upgraded: "the account was upgraded in that transaction",
      "try-mode": "the call ran in try mode",
      incomplete: "the check could not be completed",
    });
    for (const code of Object.keys(R11_REASON)) expect(bannedHits(unverifiedRedemption(code) + unverifiedRootPayment([1], code))).toEqual([]);
  });

  const DSN = "https://publickey@o1.ingest.example.invalid/42";
  const withSentry = async <T,>(f: () => Promise<T>) => {
    const posts: { url: string; init: RequestInit }[] = [];
    resetR11Reports();
    vi.stubEnv("SENTRY_DSN", DSN);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (posts.push({ url, init }), new Response("{}", { status: 200 })));
    try {
      const out = await f();
      await new Promise((r) => setTimeout(r, 0));
      return { out, posts };
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  };

  it("a transport failure after retries on the root's code read: the handler does not throw, the rows say 'incomplete', the counter has one row, Sentry gets one event", async () => {
    const root = rootOf(TWO_IN_ONE).toLowerCase();
    const { out, posts } = await withSentry(() => index(TWO_IN_ONE, { failIf: (w) => w.startsWith(`getCode ${root}`) }));
    expect(out.payments.map((p) => p.rootCheck)).toEqual(["incomplete", "incomplete"]);
    expect(out.redemptions.map((r) => [r.rootCheck, r.label, r.enforcers])).toEqual([["incomplete", LABEL.c, []], ["incomplete", LABEL.c, []]]);
    expect(out.incomplete).toEqual([
      { id: `42161-${TWO_IN_ONE}-${root}`, chainId: 42161, blockNumber: BigInt(receipts[TWO_IN_ONE]!.blockNumber), txHash: TWO_IN_ONE, root, read: "eth_getCode", failure: "transport", detail: "eth_getCode failed after the transport's retries" },
    ]);
    // Two handlers of the tx, one row, one event; nothing of the transport, the RPC or the DSN's key in its body.
    expect(posts.length).toBe(1);
    expect(posts[0]!.url).toBe("https://o1.ingest.example.invalid/api/42/envelope/");
    const body = String(posts[0]!.init.body);
    expect(body).toContain(`"fingerprint":["r11-incomplete","42161-${TWO_IN_ONE}-${root}"]`);
    expect(body).not.toMatch(/injected|publickey|127\.0\.0\.1|rpc_url|alchemy|quiknode|infura/i);
  });

  // An index build under a spend budget never saves an unfinished check (src/external.ts, scripts/reader-start.sh).
  it.each([
    ["transport", { failIf: (w: string) => w.startsWith(`getCode ${rootOf(TWO_IN_ONE).toLowerCase()}`) }],
    ["definitive", { code: { [`${rootOf(TWO_IN_ONE).toLowerCase()}:532171545`]: "0x1" as Hex } }],
  ] as const)("a build with a budget stops on an unfinished check (%s) and stores no row; without one the row is stored as before", async (failure, over) => {
    const store = memoryDb();
    vi.stubEnv("READER_BUILD_BUDGET_UNITS", "1000");
    try {
      await expect(index(TWO_IN_ONE, over as never, store)).rejects.toThrow(`the build stops: the account check of ${rootOf(TWO_IN_ONE).toLowerCase()}`);
      for (const t of [schema.r11Incomplete, schema.externalPayments, schema.externalRedemptions]) expect(store.rows(t)).toEqual([]);
      // The provider answers again: the next start runs the same check and it passes.
      expect((await index(TWO_IN_ONE)).incomplete).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await index(TWO_IN_ONE, over as never)).incomplete.map((r) => r.failure)).toEqual([failure]);
  });

  it("a restart replays the same row: the counter keeps one row and the process reports it once", async () => {
    const root = rootOf(TWO_IN_ONE).toLowerCase();
    const store = memoryDb();
    const fail = { failIf: (w: string) => w.startsWith(`getCode ${root}`) };
    const { posts } = await withSentry(async () => {
      await index(TWO_IN_ONE, fail, store);
      // Ponder rolls back the payments and redemptions of an uncommitted range; the counter row is kept here to test
      // that a replay never doubles it.
      const again = memoryDb();
      const keep = (t: object) => (t === schema.r11Incomplete ? store : again);
      await index(TWO_IN_ONE, fail, { db: { insert: (t: object) => keep(t).db.insert(t), find: (t: object, k: { id: string }) => keep(t).db.find(t, k), update: (t: object, k: { id: string }) => keep(t).db.update(t, k) } as never, rows: (t: object) => keep(t).rows(t) });
    });
    expect(store.rows(schema.r11Incomplete).length).toBe(1);
    expect(posts.length).toBe(1);
  });

  // S254 relay 5, item 7.
  it("mixed roots in one tx: root A listed, root B unlisted; both handlers get the same verdict map, and each root is judged on its own", async () => {
    const r = receipts[TWO_IN_ONE]!;
    const A = rootOf(TWO_IN_ONE);
    const B = "0x00000000000000000000000000000000000000b2" as Address;
    // Redemption 6's root delegator becomes B; its delegation, and the receipt's other logs, are as recorded.
    const logs = r.logs.map((l) => (l.logIndex === 6 ? { ...l, topics: [l.topics[0]!, pad(B), l.topics[2]!] as Hex[] } : l));
    const ctx = (root: Address) => encodeAbiParameters(DELEGATIONS_ABI, [[{ delegate: root, delegator: root, authority: `0x${"ff".repeat(32)}`, caveats: [], salt: 0n, signature: "0x" }]]);
    const trace = { to: DELEGATION_MANAGER, input: encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [[ctx(A), ctx(B)], [`0x${"00".repeat(32)}`, `0x${"00".repeat(32)}`], ["0x", "0x"]] }) };
    const N = BigInt(r.blockNumber);
    const over = {
      code: { [`${B}:${N}`]: "0x6001600155" as Hex, [`${B}:${N - 1n}`]: "0x6001600155" as Hex }, // B runs code not on the list
      request: (a: { method: string }) => (a.method === "debug_traceTransaction" ? trace : undefined),
    };

    // The rule: one map, A passes, B fails on its own code.
    const args = { chainId: 42161, manager: DELEGATION_MANAGER, blockNumber: N, blockHash: hashOf(N, 42161), tx: { hash: TWO_IN_ONE as Hex, ...txs[TWO_IN_ONE]! }, logs };
    resetR11();
    const c = client(42161, over);
    const first = await verifyRoots(c, args);
    const second = await verifyRoots(c, args);
    expect(second).toBe(first); // the same map, not an equal one
    expect(first.get(A.toLowerCase())).toEqual({ pass: true });
    expect(first.get(B.toLowerCase())).toMatchObject({ pass: false, reason: "unlisted-code" });

    // Through both handlers: the map is computed once and shared; each redemption carries its own root's result.
    const { payments, redemptions, incomplete } = await index(TWO_IN_ONE, over, memoryDb(), logs);
    expect(R11_STATS.misses["tx-verdicts"]).toBe(1);
    expect(R11_STATS.hits["tx-verdicts"]).toBe(1);
    expect(redemptions.map((x) => [x.logIndex, x.rootDelegator.toLowerCase(), x.rootCheck])).toEqual([
      [5, A.toLowerCase(), null],
      [6, B, "unlisted-code"],
    ]);
    expect(redemptions[0]!.enforcers).not.toEqual([]); // A's terms are read
    expect(redemptions[1]!.enforcers).toEqual([]); // B's are not
    // A's chain still names Transfer 2 (terms, permission). Transfer 4 (from A) has only A's chain as a candidate,
    // whose terms name Transfer 2, not it: ambiguous, no permission. B's redemption sets no flag.
    expect(payments.map((p) => [p.logIndex, p.assignment, p.redemptionLogIndex, p.candidateRedemptions, p.permissionId === null]).sort()).toEqual([
      [2, "terms", 5, [5], false],
      [4, "ambiguous", null, [5], true],
    ]);
    expect(redemptions.map((x) => [x.logIndex, x.hadTransfer, x.possiblyMoved])).toEqual([
      [5, true, false],
      [6, false, false],
    ]);
    expect(incomplete).toEqual([]);
  });

  // S254 relay 5, item 5.
  it("an R12 row through the handler: an EIP-3009 AuthorizationUsed by the root pairs Transfer 2, so redemption 5 sets no flag and reads 'do not establish', never 'assigned to another redemption'", async () => {
    const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
    const root = rootOf(TWO_IN_ONE);
    // The recorded logs, with AuthorizationUsed(root, nonce) from USDC at index 2 and every later log moved up by one.
    const logs = [
      ...receipts[TWO_IN_ONE]!.logs.map((l) => (l.logIndex >= 2 ? { ...l, logIndex: l.logIndex + 1 } : l)),
      { address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad(root), pad("0x01")] as Hex[], data: "0x" as Hex, logIndex: 2 },
    ].sort((a, b) => a.logIndex - b.logIndex);
    const { payments, redemptions } = await index(TWO_IN_ONE, {}, memoryDb(), logs);
    expect(payments.map((p) => [p.logIndex, p.assignment, p.redemptionLogIndex, p.unprovenBasis, p.permissionId === null]).sort()).toEqual([
      [3, "possible", 6, "eip3009", true],
      [5, "terms", 7, null, false],
    ]);
    expect(redemptions.map((x) => [x.logIndex, x.hadTransfer, x.possiblyMoved, x.windowTransfers, x.unflaggedTransfers])).toEqual([
      [6, false, false, 2, 1],
      [7, true, false, 2, 0],
    ]);
    const lines = redemptionFacts(redemptions as never).map((f) => (f.terms as { payment: string }).payment);
    expect(lines).toEqual([TRANSFER_NOT_ESTABLISHED, "see the delegation_payment facts in this tx"]);
    expect(lines[0]).toBe("the delegator's ERC-20 Transfers in this redemption's executions do not establish that this redemption moved tokens; see the delegation_payment facts in this tx");
  });

  // S254 relay 5, item 3.
  it.each(["asked", "listed"] as const)("R13 token evidence is read once per tx (upgrade %s): the first upgrade-log read reports a USDC upgrade, a second would report none; both handlers get the first, agree, and nothing throws", async (how) => {
    const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
    let upgradeReads = 0;
    // The upgrade is made up: in the block's log, below what the list covers, or in the list itself.
    const list = UPGRADE_LIST as { tokens: UpgradeList["tokens"] };
    const real = list.tokens;
    const block = Number(receipts[TWO_IN_ONE]!.blockNumber);
    list.tokens = how === "asked" ? [] : [{ chainId: 42161, token: USDC, from: 1, first: USDC, upgrades: [[block, USDC]] }];
    const { payments, redemptions } = await index(TWO_IN_ONE, {
      request: (a) => {
        const f = (a.params as [{ address?: string; topics?: string[] }])[0];
        if (a.method !== "eth_getLogs" || f?.address?.toLowerCase() !== USDC || f.topics?.[0] !== UPGRADED_TOPIC) return undefined;
        return ++upgradeReads === 1 ? [{ address: USDC, topics: [UPGRADED_TOPIC, pad("0x0000000000000000000000000000000000000bad")], data: "0x", logIndex: "0x0" }] : [];
      },
    }).finally(() => (list.tokens = real));
    expect(upgradeReads).toBe(how === "asked" ? 1 : 0);
    // USDC upgraded in the block: off the list for both handlers. Neither redemption's terms rule a Transfer of an
    // unlisted token out, so both Transfers are ambiguous between 5 and 6, each stored once, with no permission.
    expect(payments.map((p) => [p.logIndex, p.assignment, p.permissionId, p.candidateRedemptions]).sort()).toEqual([
      [2, "ambiguous", null, [5, 6]],
      [4, "ambiguous", null, [5, 6]],
    ]);
    expect(redemptions.map((x) => [x.hadTransfer, x.possiblyMoved])).toEqual([
      [false, false],
      [false, false],
    ]);
  });

  // S254 relay 5, item 1.
  it("the recorded 0x75b167e4… receipt with another type-4 tx in its block carrying a malformed authorization: both payments get no terms, one incomplete row (definitive)", async () => {
    const r = receipts[TWO_IN_ONE]!;
    const seen: string[] = [];
    await index(TWO_IN_ONE, { seen });
    expect(seen).toContain("eth_getBlockByNumber"); // its root is an EIP-7702 root: R11 reads the block
    const recorded = (a: { method: string; params: unknown[] }) => reads[replayKey("request", { chainId: r.chainId, ...a })] as { transactions: unknown[] };
    const malformed = { hash: `0x${"99".repeat(32)}`, type: "0x4", authorizationList: [{ chainId: "0xa4b1", address: "0x1234", nonce: "0x0", yParity: "0x0", r: "0x1", s: "0x1" }] };
    const { payments, redemptions, incomplete } = await index(TWO_IN_ONE, {
      request: (a) => (a.method === "eth_getBlockByNumber" ? { ...recorded(a), transactions: [...recorded(a).transactions, malformed] } : undefined),
    });
    expect(payments.map((p) => [p.assignment, p.permissionId, p.rootCheck])).toEqual([
      ["unverified-root", null, "incomplete"],
      ["unverified-root", null, "incomplete"],
    ]);
    expect(redemptions.map((x) => [x.rootCheck, x.enforcers, x.hadTransfer, x.possiblyMoved])).toEqual([
      ["incomplete", [], false, false],
      ["incomplete", [], false, false],
    ]);
    expect(incomplete.map((x) => [x.read, x.failure])).toEqual([["eth_getBlockByNumber", "definitive"]]);
  });

  // S254 relay 6: the table. Evidence that cannot come from a valid included type-4 tx is incomplete; a complete
  // authorization the protocol skips is skipped and counted. One row each, on the recorded receipt, with one extra
  // type-4 tx in its block.
  describe("S254 relay 6, the authorization table, on the recorded 0x75b167e4… receipt with one extra type-4 tx in its block", () => {
    const r = receipts[TWO_IN_ONE]!;
    const recorded = (a: { method: string; params: unknown[] }) => reads[replayKey("request", { chainId: r.chainId, ...a })] as { transactions: unknown[] };
    const signer = privateKeyToAccount(generatePrivateKey());
    const signed = async (over: Record<string, string> = {}, chainId = 42161) => {
      const a = await signer.signAuthorization({ chainId, address: "0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7", nonce: 2 });
      return { chainId: toHex(a.chainId), address: a.address, nonce: toHex(a.nonce), yParity: toHex(a.yParity ?? 0), r: a.r, s: a.s, ...over } as Record<string, string>;
    };
    const withExtra = (list: unknown[]) => index(TWO_IN_ONE, {
      request: (a) => (a.method === "eth_getBlockByNumber" ? { ...recorded(a), transactions: [...recorded(a).transactions, { hash: `0x${"98".repeat(32)}`, type: "0x4", authorizationList: list }] } : undefined),
    });
    const incompleteRows = async (list: unknown[]) => {
      const { payments, redemptions, incomplete } = await withExtra(list);
      expect(payments.map((p) => [p.assignment, p.permissionId, p.rootCheck])).toEqual([
        ["unverified-root", null, "incomplete"],
        ["unverified-root", null, "incomplete"],
      ]);
      expect(redemptions.map((x) => [x.rootCheck, x.enforcers, x.hadTransfer, x.possiblyMoved])).toEqual([
        ["incomplete", [], false, false],
        ["incomplete", [], false, false],
      ]);
      expect(incomplete.map((x) => [x.read, x.failure])).toEqual([["eth_getBlockByNumber", "definitive"]]);
      expect(R11_STATS.skippedAuthorizations).toEqual({});
    };
    const skippedRows = async (list: unknown[], why: string) => {
      const { payments, incomplete } = await withExtra(list);
      expect(payments.map((p) => [p.logIndex, p.assignment, p.rootCheck]).sort()).toEqual([
        [2, "terms", null],
        [4, "terms", null],
      ]);
      expect(incomplete).toEqual([]);
      expect(R11_STATS.skippedAuthorizations).toEqual({ [why]: 1 });
    };

    it("an empty authorization list: incomplete, no terms, one incomplete row", async () => {
      await incompleteRows([]);
    });
    it("nonce 2^64: incomplete, no terms, one incomplete row", async () => {
      await incompleteRows([await signed({ nonce: toHex(2n ** 64n) })]);
    });
    it("nonce exactly 2^64 - 1: skipped and counted, terms stay", async () => {
      await skippedRows([await signed({ nonce: toHex(2n ** 64n - 1n) })], "nonce");
    });
    it("y-parity 256: incomplete, no terms, one incomplete row", async () => {
      await incompleteRows([await signed({ yParity: "0x100" })]);
    });
    it("y-parity 2 (and 255): skipped and counted, terms stay", async () => {
      await skippedRows([await signed({ yParity: "0x2" })], "y-parity");
      await skippedRows([await signed({ yParity: "0xff" })], "y-parity");
    });
    it("a missing or unparseable field: incomplete, no terms, one incomplete row (as in 18e88f3)", async () => {
      await incompleteRows([(({ r: _, ...rest }) => rest)(await signed())]); // no r
      await incompleteRows([await signed({ nonce: "12" })]);
    });
    it("a complete authorization for another chain, or with an invalid signature: skipped and counted, terms stay", async () => {
      await skippedRows([await signed({}, 1)], "chain-id");
      await skippedRows([await signed({ s: `0x${"ff".repeat(32)}` })], "signature");
      await skippedRows([await signed({ r: "0x5" })], "does-not-recover");
    });
  });

  // S254 relay 5, item 2.
  it("a block whose number or hash is not the indexed event's, though it lists the redemption tx: both payments get no terms, one incomplete row (definitive)", async () => {
    const r = receipts[TWO_IN_ONE]!;
    const recorded = (a: { method: string; params: unknown[] }) => reads[replayKey("request", { chainId: r.chainId, ...a })] as { number: Hex; hash: Hex; transactions: { hash: string }[] };
    const real = recorded({ method: "eth_getBlockByNumber", params: [toHex(BigInt(r.blockNumber)), true] });
    expect(real.transactions.map((t) => t.hash.toLowerCase())).toContain(TWO_IN_ONE); // each variant still lists the tx
    const variants: [string, (b: typeof real) => unknown][] = [
      ["another hash", (b) => ({ ...b, hash: `0x${"0e".repeat(32)}` })],
      ["another number", (b) => ({ ...b, number: toHex(BigInt(r.blockNumber) + 1n) })],
      ["no hash", ({ hash: _, ...b }) => b],
      ["no number", ({ number: _, ...b }) => b],
      ["a number that is not hex", (b) => ({ ...b, number: String(r.blockNumber) })],
    ];
    for (const [why, f] of variants) {
      const { payments, redemptions, incomplete } = await index(TWO_IN_ONE, { request: (a) => (a.method === "eth_getBlockByNumber" ? f(recorded(a)) : undefined) });
      expect(payments.map((p) => [p.assignment, p.permissionId, p.rootCheck]), why).toEqual([
        ["unverified-root", null, "incomplete"],
        ["unverified-root", null, "incomplete"],
      ]);
      expect(redemptions.map((x) => [x.rootCheck, x.hadTransfer, x.possiblyMoved]), why).toEqual([
        ["incomplete", false, false],
        ["incomplete", false, false],
      ]);
      expect(incomplete.map((x) => [x.read, x.failure]), why).toEqual([["eth_getBlockByNumber", "definitive"]]);
    }
    // The recorded block itself, with its own number and hash: terms, as before.
    const { payments } = await index(TWO_IN_ONE);
    expect(payments.map((p) => p.assignment)).toEqual(["terms", "terms"]);
  });

  // S254 relay 4, item 3.
  it("one verdict per tx: the first handler's root read fails, a second read would succeed; both handlers get the same 'incomplete', nothing throws", async () => {
    const root = rootOf(TWO_IN_ONE).toLowerCase();
    let failed = 0;
    const failIf = (w: string) => w.startsWith(`getCode ${root}`) && failed++ === 0; // the first read only
    const { out } = await withSentry(() => index(TWO_IN_ONE, { failIf }));
    expect(failed).toBeGreaterThan(0);
    expect(out.redemptions.map((r) => r.rootCheck)).toEqual(["incomplete", "incomplete"]);
    expect(out.payments.map((p) => [p.assignment, p.rootCheck])).toEqual([
      ["unverified-root", "incomplete"],
      ["unverified-root", "incomplete"],
    ]);
    expect(out.incomplete.length).toBe(1);
    // The second handler made no R11 read of its own: the root was read once (the failed read), not again.
    expect(failed).toBe(1);
  });

  it("-32004 (method not supported) on the root's code read: the rows say 'incomplete', the counter row is definitive, no Sentry event", async () => {
    const root = rootOf(TWO_IN_ONE).toLowerCase();
    const { out, posts } = await withSentry(() => index(TWO_IN_ONE, { failIf: (w) => w.startsWith(`getCode ${root}`), failCode: -32004 }));
    expect(out.payments.map((p) => p.rootCheck)).toEqual(["incomplete", "incomplete"]);
    expect(out.redemptions.map((r) => r.rootCheck)).toEqual(["incomplete", "incomplete"]);
    expect(out.incomplete.map((r) => [r.read, r.failure])).toEqual([["eth_getCode", "definitive"]]);
    expect(posts).toEqual([]);
  });

  it("no SENTRY_DSN: the counter row is written and nothing is sent", async () => {
    const root = rootOf(TWO_IN_ONE).toLowerCase();
    vi.stubEnv("SENTRY_DSN", "");
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (...a: unknown[]) => (calls.push(a), new Response("{}")));
    try {
      const { incomplete } = await index(TWO_IN_ONE, { failIf: (w) => w.startsWith(`getCode ${root}`) });
      expect(incomplete.length).toBe(1);
      expect(calls).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("a later run with a working RPC never labels a row above its pre-R11 label", async () => {
    // Pre-R11: these redemptions pass R11, so the passing run's rows are the pre-R11 rows.
    for (const tx of [TWO_IN_ONE, PROXY_TX, LISTED_TX]) {
      const pre = await index(tx);
      const root = rootOf(tx).toLowerCase();
      // First run: the root's code read fails after retries. Its permission rows persist; then a later redemption of
      // the same permissions runs with a working RPC (payments and redemptions in a fresh table, permissions shared).
      const store = memoryDb();
      const failed = await index(tx, { failIf: (w) => w.startsWith(`getCode ${root}`) }, store);
      const later = memoryDb();
      const keep = (t: object) => (t === schema.externalPermissions || t === schema.r11Incomplete ? store : later);
      const after = await index(tx, {}, { db: { insert: (t: object) => keep(t).db.insert(t), find: (t: object, k: { id: string }) => keep(t).db.find(t, k), update: (t: object, k: { id: string }) => keep(t).db.update(t, k) } as never, rows: (t: object) => keep(t).rows(t) });
      // A reindex with a working RPC: fresh tables.
      const reindex = await index(tx);
      for (const run of [failed, after, reindex]) {
        run.redemptions.forEach((x, k) => expect([pre.redemptions[k]!.label, LABEL.c]).toContain(x.label));
        run.payments.forEach((p) => expect(RANK[p.assignment]!).toBeLessThanOrEqual(RANK[pre.payments.find((q) => q.logIndex === p.logIndex)!.assignment]!));
        run.permissions.forEach((p) => expect([pre.permissions.find((q) => q.id === p.id)!.label, LABEL.c]).toContain(p.label));
      }
      expect(after.permissions.map((p) => p.label)).toEqual(pre.permissions.map((p) => p.label));
      expect(reindex.redemptions.map((r) => r.label)).toEqual(pre.redemptions.map((r) => r.label));
    }
  });

  it("the Sentry target is read from the DSN; a DSN that does not parse sends nothing", () => {
    expect(sentryTarget("https://k@o9.ingest.sentry.io/123")).toEqual({ url: "https://o9.ingest.sentry.io/api/123/envelope/", key: "k" });
    for (const bad of [undefined, "", "not a url", "https://o9.ingest.sentry.io/123", "https://k@host/"]) expect(sentryTarget(bad)).toBeNull();
    const e = r11Event({ id: "1-0xa-0xb", chainId: 1, blockNumber: 5n, txHash: "0xa", root: "0xb", read: "getCode", failure: "transport", detail: "getCode failed after the transport's retries" }, "e");
    expect(e.fingerprint).toEqual(["r11-incomplete", "1-0xa-0xb"]);
    expect(bannedHits(JSON.stringify(e))).toEqual([]);
  });

  it("a permission first seen through a failing redemption carries no terms; one seen through a passing one does", async () => {
    const bad = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    const failing = await index(TWO_IN_ONE, { code: { [at(TWO_IN_ONE)]: bad, [at(TWO_IN_ONE, 1n)]: bad } });
    const passing = await index(TWO_IN_ONE);
    expect(failing.permissions.every((p) => p.shape === "c")).toBe(true);
    expect(passing.permissions.every((p) => p.shape !== "c" && "enforcers" in (p.terms as object))).toBe(true);
  });
});

// ── R11 never raises ────────────────────────────────────────────────

/** A seeded generator (mulberry32), so a failure reproduces. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("R11 property: for any input, R11 never gives a higher label than the reader gave before R11", () => {
  const REASONS = ["unlisted-code", "code-changed", "upgraded", "try-mode", "incomplete"] as const;

  it("2,000 random batches from the recorded receipts: per Transfer, assignment and permission never rise", () => {
    const rand = rng(253);
    const pool = Object.entries(receipts).filter(([, r]) => r.logs.some((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC));
    let lowered = 0;
    let checked = 0;
    for (let i = 0; i < 2000; i++) {
      const [, r] = pool[Math.floor(rand() * pool.length)]!;
      // Random log subsets and orders of the receipt's Transfers and redemptions, with random token listing and sender.
      const logs = r.logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC || rand() < 0.8);
      const rds = logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC);
      const target = rds[Math.floor(rand() * rds.length)]!;
      const listed = rand() < 0.7;
      const evidence = { standard: () => listed, txFrom: rand() < 0.1 ? decodeRedeemedDelegation(target).rootDelegator : null };
      const roots = new Map<string, R11Verdict>();
      for (const l of rds) {
        const root = decodeRedeemedDelegation(l).rootDelegator.toLowerCase();
        if (!roots.has(root)) roots.set(root, rand() < 0.5 ? { pass: true } : { pass: false, reason: REASONS[Math.floor(rand() * REASONS.length)]!, detail: "" });
      }
      const before = assignBatchTransfers(logs, target.address, target.logIndex, undefined, undefined, evidence).assignments;
      const after = assignBatchTransfers(logs, target.address, target.logIndex, undefined, undefined, { ...evidence, rootCheck: (a) => roots.get(a.toLowerCase())! }).assignments;
      expect(after.map((a) => a.transfer.logIndex)).toEqual(before.map((a) => a.transfer.logIndex));
      after.forEach((a, k) => {
        const b = before[k]!;
        checked++;
        expect(RANK[a.assignment]!).toBeLessThanOrEqual(RANK[b.assignment]!);
        // A permission (terms) after R11 only where there was one before, on the same redemption.
        if (a.assignment === "terms") expect([b.assignment, b.redemptionLogIndex]).toEqual(["terms", a.redemptionLogIndex]);
        if (RANK[a.assignment]! < RANK[b.assignment]!) lowered++;
        if (a.assignment === "unverified-root") expect(roots.get(a.transfer.from.toLowerCase())!.pass).toBe(false);
      });
    }
    expect(checked).toBeGreaterThan(1000);
    expect(lowered).toBeGreaterThan(0);
  });

  it("through the handler: every row's label after R11 is its label before or (c), and no permission appears", async () => {
    await import("../../src/external");
    const bad = designator("0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7");
    for (const tx of [TWO_IN_ONE, PROXY_TX, LISTED_TX]) {
      const passing = await index(tx);
      const r = receipts[tx]!;
      const root = rootOf(tx).toLowerCase();
      const fails = [(w: string) => w.startsWith(`getCode ${root}`), (w: string) => w.startsWith("getCode") && w.endsWith(":latest"), (w: string) => w === "eth_getBlockByNumber", (w: string) => w === "debug_traceTransaction"];
      for (const over of [{ code: { [at(tx)]: bad, [at(tx, 1n)]: bad } }, ...fails.flatMap((failIf) => [{ failIf }, { failIf, failCode: -32004 }])]) {
        const failing = await index(tx, over);
        expect(failing.redemptions.length).toBe(passing.redemptions.length);
        failing.redemptions.forEach((x, k) => expect([passing.redemptions[k]!.label, LABEL.c]).toContain(x.label));
        failing.payments.forEach((p) => {
          const b = passing.payments.find((q) => q.logIndex === p.logIndex)!;
          expect(RANK[p.assignment]!).toBeLessThanOrEqual(RANK[b.assignment]!);
          if (p.permissionId !== null) expect(p.permissionId).toBe(b.permissionId);
        });
      }
      expect(r).toBeDefined();
    }
  });
});

