// R11 (S253, CTO, on the founder's delegation): the verified-account rule for DelegationManager redemptions.
//
// The DelegationManager runs a redemption's execution by calling executeFromExecutor on the chain's ROOT delegator and
// checks nothing afterwards. A root on unlisted code can return success without making the call, still get its
// RedeemedDelegation event, and leave an unrelated Transfer in the same tx to read as "under that permission" (proved
// on Arbitrum and Base forks by NablaZ's own fork tests at blocks 532,800,000 and 69,700,000). So the reader reads a
// delegation's terms and pairs an action to it ONLY when every check below passes for the redemption's root; any
// check that fails, or cannot be completed, fails closed: no terms, no pairing, the lower label an unpaired action
// takes. Nothing is ever raised by this rule.
//
// The checks, per redemption (root R, redemption block N, its transaction):
// 1. R's code is listed, as the transaction saw it (src/verified-delegators.ts):
//    - EIP-7702: R's code is exactly 0xef0100 ‖ a listed EIP-7702 implementation for the chain;
//    - proxy: keccak256 of R's code is the pinned proxy hash AND R's ERC-1967 slot holds a listed ERC-1967
//      implementation for the chain. The slot alone is not enough.
//    Each listed implementation's own code hash is verified once per chain (verifiedImplementations); one mismatch
//    closes the rule for that chain.
// 2. As-of the redemption, not as-of now. They are end-of-block reads, so a change and a change back inside block N
//    leaves N-1 and N equal; S253 closes that with the block's own evidence. Any failure here reads "the reader could not
//    establish which account code ran" (S254 relay 4, item 9).
//    - Proxy root: code and slot at N-1 equal N, and R emitted no Upgraded anywhere in block N.
//    - EIP-7702 root (S254 ruling 1): no EIP-7702 authorization recovering to R is in any OTHER tx of block N, and
//      either (a) R's code at N-1 equals its code at N, or (b) an authorization recovering to R is in the redemption's
//      own tx. Under (b) the code is set before the tx runs (authorizations apply first) and nothing later in the block
//      changed it, so the code at N, which check 1 found listed, is the code the redemption ran under. (b) needs at
//      least one such authorization in the tx: with none anywhere in the block, code that differs is not explained.
// 3. No upgrade in the transaction: the receipt holds no Upgraded(address) from R.
// 4. Not try mode: every redeemDelegations batch whose root is R ran with exec type 0x00 (default), and the receipt
//    holds no TryExecuteUnsuccessful(uint256,bytes) from R. The modes come from the tx's own calldata when it is one
//    redeemDelegations call that covers every root link in the receipt, else from a debug_traceTransaction callTracer
//    trace (every successful redeemDelegations frame to the manager).
// 5. "The check could not be completed" (incomplete), never a pass (S254 ruling 4 as revised, relay 2). Two kinds:
//    - definitive: the RPC says the method is not supported (-32601, -32004, HTTP 404/405/501), the data does not
//      decode, or no redeemDelegations batch in the tx names the root;
//    - transport: a read that still fails after Ponder's own retries (up to 10 attempts with backoff) and the reader's
//      grounding-RPC fallback (src/rpc.ts): a timeout, rate limit, 5xx, connection error, a null block or trace.
//    Neither is rethrown, so one persistent bad answer never holds the reader down (a handler throw is a process exit
//    and a machine restart in Ponder 0.18.6). The verdict names the read and the kind; src/external.ts stores each in
//    r11_incomplete and reports a transport row to Sentry (src/r11-report.ts). R6 and R13 still rethrow.

import { concatHex, decodeAbiParameters, getAddress, keccak256, numberToHex, parseAbiParameters, recoverAddress, size, slice, stringToHex, toFunctionSelector, toHex, toRlp, type Address, type Hex } from "viem";
import { REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, hopOf, type ReceiptLogLike } from "./delegation.ts";
import { DELEGATION_MANAGER, ERC1967_IMPLEMENTATION_SLOT, PINNED_PROXY, VERIFIED_DELEGATORS, type VerifiedDelegator } from "./verified-delegators.ts";

/** Why a redemption failed R11, one per check (src/api/read.ts R11_REASON words each). */
export type R11Reason = "unlisted-code" | "code-changed" | "upgraded" | "try-mode" | "incomplete" | "not-checked";

/** The first block a chain's redemptions are checked from, where that is later than the source's start: below it no
 *  account and no token is read, and the rows say "not checked before block N" ("not-checked"). Polygon: the last 90
 *  days, counted on 2026-12-26. */
export const NOT_CHECKED_BEFORE: Readonly<Record<number, number>> = { 137: 94_537_903 };
export const notChecked = (chainId: number, blockNumber: bigint) => blockNumber < BigInt(NOT_CHECKED_BEFORE[chainId] ?? 0);
/** On an "incomplete" verdict: which read, and whether the answer was definitive or the transport's. */
/** "internal": a fault in this rule's own code, not a read; counted, never reported as the transport's. */
export type R11Failure = "definitive" | "transport" | "internal";
export type R11Verdict = { pass: true } | { pass: false; reason: R11Reason; detail: string; read?: string; failure?: R11Failure };

const PASS: R11Verdict = { pass: true };

/** A definitive answer that leaves a check unfinished: recorded as "incomplete", definitive. */
export class R11Incomplete extends Error {
  readonly read: string;
  constructor(message: string, read: string) {
    super(message);
    this.read = read;
  }
}
/** A read that failed after the transport's own retries: recorded as "incomplete", transport. Its cause is not kept:
 *  an RPC error can carry its endpoint. */
export class R11Transport extends Error {
  readonly read: string;
  constructor(read: string) {
    super(`${read} failed after the transport's retries`);
    this.read = read;
  }
}

/** A fault in this rule's own code, or in local code a read runs (a TypeError and its kin, with no RPC code or HTTP
 *  status anywhere in it): recorded as "incomplete", internal (S254 relay 4, item 7). */
export class R11Internal extends Error {
  readonly read: string;
  constructor(read: string) {
    super(`${read}: a fault in local code, not the RPC's answer`);
    this.read = read;
  }
}

/** JSON-RPC "method not found" and "method not supported" (EIP-1474). */
export const METHOD_NOT_FOUND = -32601;
export const METHOD_NOT_SUPPORTED = -32004;
/** HTTP statuses that say the method is not there: Method Not Allowed, Not Found, Not Implemented. */
export const DEFINITIVE_HTTP = [404, 405, 501] as const;

const causes = (e: unknown) => {
  const out: { code?: unknown; status?: unknown }[] = [];
  for (let x = e as { code?: unknown; status?: unknown; cause?: unknown } | undefined, i = 0; x && typeof x === "object" && i < 10; x = x.cause as typeof x, i++) out.push(x);
  return out;
};
/** The JSON-RPC code of an error, or of any error in its cause chain (viem wraps the transport's error). */
export function rpcCodeOf(e: unknown): number | undefined {
  return causes(e).map((x) => x.code).find((c): c is number => typeof c === "number");
}
/** Whether an RPC error is a definitive "the method is not supported" (relay 2, ruling 4): any code in the cause chain,
 *  not only the outermost (S254 relay 4, item 7: an inner -32601 under an outer -32603 or 429 is definitive). */
export function isDefinitiveRpcError(e: unknown): boolean {
  const chain = causes(e);
  if (chain.some((x) => x.code === METHOD_NOT_FOUND || x.code === METHOD_NOT_SUPPORTED)) return true;
  return chain.some((x) => typeof x.status === "number" && (DEFINITIVE_HTTP as readonly number[]).includes(x.status));
}
/** A local fault: a TypeError, RangeError, ReferenceError or SyntaxError with no RPC code or HTTP status anywhere in its
 *  cause chain. viem wraps a failed fetch (itself a TypeError) in an HttpRequestError, so that stays the transport's. */
export function isLocalFault(e: unknown): boolean {
  const chain = causes(e);
  if (chain.some((x) => typeof x.code === "number" || typeof x.status === "number")) return false;
  return e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || e instanceof SyntaxError;
}

/** A hex answer a read returned: undefined or null stay undefined (no code, an empty slot); anything else must be
 *  whole bytes of hex, or the data does not decode (definitive, S254 relay 4, item 7). */
function hexAnswer(read: string, v: unknown): Hex | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(v)) throw new R11Incomplete(`${read}: the answer does not decode`, read);
  return v as Hex;
}

/** An ERC-1967 slot a read returned (S254 relay 5, item 6): empty (undefined, null, "0x") or a full 32-byte word. A
 *  shorter or longer answer is not a storage word, so the slot evidence is incomplete (definitive). */
function slotWord(v: unknown): Hex | undefined {
  const w = hexAnswer("eth_getStorageAt", v);
  if (w === undefined || w === "0x") return undefined;
  if (w.length !== 66) throw new R11Incomplete("eth_getStorageAt: the slot is not a 32-byte word", "eth_getStorageAt");
  return w;
}

/** Runs a decode; a throw is the data not decoding (definitive). */
function decoded<T>(what: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof R11Incomplete) throw e;
    throw new R11Incomplete(`${what} does not decode`, what);
  }
}
const fail = (reason: R11Reason, detail: string): R11Verdict => ({ pass: false, reason, detail });
const incomplete = (detail: string, read: string, failure: R11Failure): R11Verdict => ({ pass: false, reason: "incomplete", detail, read, failure });

/** Upgraded(address indexed implementation): ERC-1967 (OpenZeppelin ERC1967Utils). */
export const UPGRADED_TOPIC: Hex = keccak256(stringToHex("Upgraded(address)"));
/** ERC-7579 ExecutionHelper's TryExecuteUnsuccessful(uint256 batchExecutionindex, bytes result). */
export const TRY_EXECUTE_UNSUCCESSFUL_TOPIC: Hex = keccak256(stringToHex("TryExecuteUnsuccessful(uint256,bytes)"));
/** DelegationManager.redeemDelegations(bytes[] permissionContexts, ModeCode[] modes, bytes[] executionCallDatas). */
export const REDEEM_DELEGATIONS_SELECTOR: Hex = toFunctionSelector("redeemDelegations(bytes[],bytes32[],bytes[])");
const EIP7702_PREFIX = "0xef0100";
const EXEC_DEFAULT = 0x00;
const EXEC_TRY = 0x01;

const lc = (a: string) => a.toLowerCase();

// ── Pure parts ──────────────────────────────────────────────────────

/** The listed rows for a chain (none: every root of that chain fails as unlisted). */
export const listedFor = (chainId: number, list: readonly VerifiedDelegator[] = VERIFIED_DELEGATORS) => list.filter((r) => r.chainId === chainId);

/** The implementation an EIP-7702 designator points at: code exactly 0xef0100 ‖ 20 bytes. Else null. */
export function designatorTarget(code: Hex | undefined): Address | null {
  if (!code || size(code) !== 23 || lc(slice(code, 0, 3)) !== EIP7702_PREFIX) return null;
  return getAddress(slice(code, 3));
}

/** The address an ERC-1967 slot word holds; null for an empty slot or a word with high bits set. */
export function slotAddress(word: Hex | undefined): Address | null {
  if (!word || word === "0x") return null;
  const v = BigInt(word);
  if (v === 0n || v >> 160n !== 0n) return null;
  return getAddress(toHex(v, { size: 20 }));
}

const norm = (code: Hex | undefined): Hex => (code && code !== "0x" ? (lc(code) as Hex) : "0x");

/** How a root's code reaches the list, by its code alone: a listed designator, the pinned proxy (slot still to read), or neither. */
export function codeShape(chainId: number, code: Hex | undefined, verified: ReadonlySet<string>, list: readonly VerifiedDelegator[] = VERIFIED_DELEGATORS): "eip7702" | "proxy" | "unlisted" {
  const target = designatorTarget(code);
  if (target) return listedFor(chainId, list).some((r) => r.pointer === "eip7702-designator" && lc(r.implementation) === lc(target) && verified.has(lc(target))) ? "eip7702" : "unlisted";
  const c = norm(code);
  if (c !== "0x" && size(c) === PINNED_PROXY.size && keccak256(c) === PINNED_PROXY.codeHash) return "proxy";
  return "unlisted";
}

/** Whether a proxy root's slot word names a listed ERC-1967 implementation for the chain (verified at start-up). */
export function slotListed(chainId: number, word: Hex | undefined, verified: ReadonlySet<string>, list: readonly VerifiedDelegator[] = VERIFIED_DELEGATORS): boolean {
  const impl = slotAddress(word);
  return impl !== null && verified.has(lc(impl)) && listedFor(chainId, list).some((r) => r.pointer === "erc1967-slot" && lc(r.implementation) === lc(impl));
}

/** Check 3: an Upgraded log emitted by the root in this receipt. */
export const upgradedInReceipt = (logs: readonly ReceiptLogLike[], root: Address) => logs.some((l) => lc(l.address) === lc(root) && l.topics[0] === UPGRADED_TOPIC);
/** Check 4: a TryExecuteUnsuccessful log emitted by the root in this receipt. */
export const tryFailedInReceipt = (logs: readonly ReceiptLogLike[], root: Address) => logs.some((l) => lc(l.address) === lc(root) && l.topics[0] === TRY_EXECUTE_UNSUCCESSFUL_TOPIC);

/** The exec type of an ERC-7579 ModeCode: its second byte. */
export const execTypeOf = (mode: Hex) => Number(BigInt(slice(mode, 1, 2)));

const DELEGATIONS = parseAbiParameters("(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]");

/**
 * One redeemDelegations call's batches: for each non-empty permission context, its root (the last delegation's
 * delegator: contexts are leaf first) and its mode. An empty context is the caller's own unhooked call; it emits no
 * RedeemedDelegation and is left out. Throws on calldata that does not decode.
 */
export function redeemBatches(input: Hex): { root: Address; mode: Hex }[] {
  if (lc(slice(input, 0, 4)) !== REDEEM_DELEGATIONS_SELECTOR) throw new Error("not a redeemDelegations call");
  const [contexts, modes] = decodeAbiParameters(parseAbiParameters("bytes[], bytes32[], bytes[]"), slice(input, 4));
  if (contexts.length !== modes.length) throw new Error("permission contexts and modes differ in length");
  const out: { root: Address; mode: Hex }[] = [];
  contexts.forEach((ctx, i) => {
    if (ctx === "0x" || size(ctx) === 0) return;
    const [ds] = decodeAbiParameters(DELEGATIONS, ctx);
    if (ds.length === 0) return;
    out.push({ root: getAddress(ds[ds.length - 1]!.delegator), mode: modes[i]! });
  });
  return out;
}

type Frame = { to?: string; input?: string; error?: string; calls?: Frame[] };

/** Every redeemDelegations input to the manager in a callTracer trace, skipping reverted frames (their events are gone). */
export function redeemInputsInTrace(trace: Frame, manager: Address): Hex[] {
  const out: Hex[] = [];
  const walk = (f: Frame) => {
    if (f.error) return;
    if (f.to && lc(f.to) === lc(manager) && typeof f.input === "string" && lc(f.input.slice(0, 10)) === REDEEM_DELEGATIONS_SELECTOR) out.push(f.input as Hex);
    for (const c of f.calls ?? []) walk(c);
  };
  walk(trace);
  return out;
}

/** The root-link RedeemedDelegation logs of the manager in a receipt: one per redeemed chain. */
export function rootLinks(logs: readonly ReceiptLogLike[], manager: Address): ReceiptLogLike[] {
  return logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && lc(l.address) === lc(manager) && hopOf(decodeRedeemedDelegation(l).delegation) === "root");
}

/** Whether `batches` cover the receipt's root links as a multiset: each root has at least as many batches as root links,
 *  a repeated root counted each time (S254 relay 4, item 2). */
export function coversRootLinks(batches: readonly { root: Address }[], logs: readonly ReceiptLogLike[], manager: Address): boolean {
  const need = new Map<string, number>();
  for (const l of rootLinks(logs, manager)) {
    const r = lc(decodeRedeemedDelegation(l).rootDelegator);
    need.set(r, (need.get(r) ?? 0) + 1);
  }
  const have = new Map<string, number>();
  for (const b of batches) have.set(lc(b.root), (have.get(lc(b.root)) ?? 0) + 1);
  return [...need].every(([r, n]) => (have.get(r) ?? 0) >= n);
}

/** Check 4 by mode: the exec types the tx ran this root's batches with. None found: the check cannot be completed. */
export function tryModeVerdict(batches: readonly { root: Address; mode: Hex }[], root: Address): R11Verdict {
  const mine = batches.filter((b) => lc(b.root) === lc(root));
  if (mine.length === 0) return incomplete("no redeemDelegations batch in the transaction names this root", "redeemDelegations batches", "definitive");
  if (mine.some((b) => execTypeOf(b.mode) === EXEC_TRY)) return fail("try-mode", "a batch of this root ran with exec type 0x01 (try)");
  if (mine.some((b) => execTypeOf(b.mode) !== EXEC_DEFAULT)) return incomplete("a batch of this root ran with an unknown exec type", "redeemDelegations batches", "definitive");
  return PASS;
}

// ── Reads ───────────────────────────────────────────────────────────

/** The reads R11 makes: viem's PublicClient and Ponder's context.client both have them. Raw requests: eth_getLogs,
 *  eth_getBlockByNumber, debug_traceTransaction. */
export type RootReader = {
  getCode(a: { address: Address; blockNumber?: bigint }): Promise<Hex | undefined>;
  getStorageAt(a: { address: Address; slot: Hex; blockNumber: bigint }): Promise<Hex | undefined>;
  request(a: { method: string; params: unknown[] }): Promise<unknown>;
};

/** Counters for the measurement note: RPC calls R11 made, and cache hits, by kind. */
export const R11_STATS = { calls: {} as Record<string, number>, hits: {} as Record<string, number>, misses: {} as Record<string, number>, skippedAuthorizations: {} as Record<string, number> };
const count = (m: Record<string, number>, k: string) => void (m[k] = (m[k] ?? 0) + 1);

const MEMOS: { clear(): void }[] = [];

/** A bounded memo: a promise per key; a rejected promise is dropped so the next caller reads again. Every memo is
 *  cleared by resetR11. */
export class Memo<T> {
  private m = new Map<string, Promise<T>>();
  private readonly kind: string;
  private readonly max: number;
  constructor(kind: string, max = 20_000) {
    this.kind = kind;
    this.max = max;
    MEMOS.push(this);
  }
  get(key: string, make: () => Promise<T>): Promise<T> {
    const hit = this.m.get(key);
    if (hit) return count(R11_STATS.hits, this.kind), hit;
    count(R11_STATS.misses, this.kind);
    const p = make();
    p.catch(() => this.m.delete(key));
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value!);
    this.m.set(key, p);
    return p;
  }
  clear() { this.m.clear(); }
}

const implMemo = new Memo<ReadonlySet<string> | { closed: string }>("implementations");
const rootMemo = new Memo<RootState>("root-code");
type BlockEvidence = { authorities: ReadonlyMap<string, ReadonlySet<string>>; txs: ReadonlySet<string> };
const blockAuthMemo = new Memo<BlockEvidence>("block-authorizations");
const modesMemo = new Memo<{ root: Address; mode: Hex }[]>("tx-modes");
/** S254 relay 4, item 3: one verdict map per (chain, block, block hash, tx), shared by every handler of the tx,
 *  "incomplete" included, so their assignments always agree. */
const txVerdictMemo = new Memo<ReadonlyMap<string, R11Verdict>>("tx-verdicts");

/** Tests: forget every cached read and every counter. */
export function resetR11() {
  for (const m of MEMOS) m.clear();
  for (const k of ["calls", "hits", "misses", "skippedAuthorizations"] as const) R11_STATS[k] = {};
}

async function call<T>(kind: string, f: () => Promise<T>): Promise<T> {
  count(R11_STATS.calls, kind);
  try {
    return await f();
  } catch (e) {
    // Relay 2, ruling 4: "method not supported" is an answer; a local fault is internal (relay 4, item 7); anything else
    // is the transport's, after its retries.
    if (isDefinitiveRpcError(e)) throw new R11Incomplete(`${kind} is not supported by this RPC`, kind);
    if (isLocalFault(e)) throw new R11Internal(kind);
    throw new R11Transport(kind);
  }
}

/**
 * Check 1's start-up half: the chain's listed implementations whose code hash matches the list, once per chain per
 * process. One mismatch, or a listed implementation with no code, closes the rule for the chain. A read error rejects
 * (not cached), and the caller records "incomplete".
 */
export function verifiedImplementations(client: RootReader, chainId: number, list: readonly VerifiedDelegator[] = VERIFIED_DELEGATORS) {
  return implMemo.get(String(chainId), async () => {
    const out = new Set<string>();
    for (const r of listedFor(chainId, list)) {
      const code = hexAnswer("eth_getCode", await call("eth_getCode", () => client.getCode({ address: r.implementation })));
      if (!code || code === "0x" || keccak256(code) !== r.codeHash) return { closed: `${r.name} at ${r.implementation} does not have the listed code hash` };
      out.add(lc(r.implementation));
    }
    return out;
  });
}

/** What the reads at N-1 and N say about a root, before any per-transaction check. */
type RootState =
  | { verdict: R11Verdict }
  | { kind: "eip7702"; verdict: null; sameAsBefore: boolean }
  | { kind: "proxy"; verdict: null; upgradeTxs: string[] };

/** S254 relay 4, item 4: every per-block cache key carries the block's hash, so a reorged block at the same number
 *  (Ponder re-runs its events with the new hash) never reuses a read made for the other branch. */
export const blockKey = (chainId: number, block: bigint, blockHash: Hex) => `${chainId}:${block}:${lc(blockHash)}`;

function rootState(client: RootReader, chainId: number, root: Address, block: bigint, blockHash: Hex, verified: ReadonlySet<string>): Promise<RootState> {
  return rootMemo.get(`${blockKey(chainId, block, blockHash)}:${lc(root)}`, async () => {
    // Check 1, as the transaction saw it: the end-of-block code at N (check 2 then pins it to N-1).
    const codeAt = hexAnswer("eth_getCode", await call("eth_getCode", () => client.getCode({ address: root, blockNumber: block })));
    const shape = codeShape(chainId, codeAt, verified);
    if (shape === "unlisted") return { verdict: fail("unlisted-code", "the root's code at the redemption block is not on the list") };
    let slotAt: Hex | undefined;
    if (shape === "proxy") {
      slotAt = slotWord(await call("eth_getStorageAt", () => client.getStorageAt({ address: root, slot: ERC1967_IMPLEMENTATION_SLOT, blockNumber: block })));
      if (!slotListed(chainId, slotAt, verified)) return { verdict: fail("unlisted-code", "the pinned proxy's ERC-1967 slot does not hold a listed implementation") };
    }
    // Check 2: the same code (and slot) at N-1; for an EIP-7702 root, a difference is judged per tx (verifyRoot).
    const codeBefore = hexAnswer("eth_getCode", await call("eth_getCode", () => client.getCode({ address: root, blockNumber: block - 1n })));
    const sameAsBefore = norm(codeBefore) === norm(codeAt);
    if (shape === "proxy") {
      if (!sameAsBefore) return { verdict: fail("code-changed", "the proxy root's code at N-1 differs from its code at N") };
      const slotBefore = slotWord(await call("eth_getStorageAt", () => client.getStorageAt({ address: root, slot: ERC1967_IMPLEMENTATION_SLOT, blockNumber: block - 1n })));
      if (slotAddress(slotBefore) === null || lc(slotAddress(slotBefore)!) !== lc(slotAddress(slotAt)!)) return { verdict: fail("code-changed", "the proxy's implementation at N-1 differs from N") };
      // A change and a change back inside block N leaves N-1 and N equal; the first change emits Upgraded (listed code
      // upgrades through ERC1967Utils). Kept per tx: check 3 names an Upgraded in the redemption's own tx.
      const b = toHex(block);
      const logs = await call("eth_getLogs", () => client.request({ method: "eth_getLogs", params: [{ address: root, fromBlock: b, toBlock: b, topics: [UPGRADED_TOPIC] }] }));
      if (logs === null || logs === undefined) throw new R11Transport("eth_getLogs");
      if (!Array.isArray(logs)) throw new R11Incomplete("eth_getLogs: the answer is not a list", "eth_getLogs");
      return { kind: "proxy", verdict: null, upgradeTxs: logs.map((l: { transactionHash?: string }) => lc(String(l.transactionHash))) };
    }
    return { kind: "eip7702", verdict: null, sameAsBefore };
  });
}

export type RawAuth = { chainId: Hex; address: Address; nonce: Hex; yParity?: Hex; v?: Hex; r: Hex; s: Hex };

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N / 2n;
/** EIP-7702: an authorization whose nonce is 2^64 - 1 is invalid (the authority's nonce could not be bumped); 2^64 or
 *  more is outside the encoding and incomplete (parsedAuthorization, S254 relay 6). */
const NONCE_LIMIT = 2n ** 64n - 1n;

/** The authority an EIP-7702 authorization recovers to: keccak256(0x05 || rlp([chain_id, address, nonce])), with chain
 *  id and nonce kept as bigint end to end (S254 relay 4, item 8: a Number() would round a nonce above 2^53 and recover
 *  another address). The encoding is viem's hashAuthorization, which takes them as numbers. */
export function authorityOf(a: RawAuth): Promise<Address> {
  const chainId = BigInt(a.chainId);
  const nonce = BigInt(a.nonce);
  const hash = keccak256(concatHex(["0x05", toRlp([chainId ? numberToHex(chainId) : "0x", getAddress(a.address), nonce ? numberToHex(nonce) : "0x"])]));
  return recoverAddress({ hash, signature: { r: toHex(BigInt(a.r), { size: 32 }), s: toHex(BigInt(a.s), { size: 32 }), yParity: Number(BigInt(a.yParity ?? a.v!)) } });
}

const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** S254 relay 5, item 1: an authorization entry with every field present and parseable, or a throw (definitive): an
 *  entry missing a field, or one that does not parse, is not an invalid authorization. The reader cannot tell what it
 *  was, so the block's evidence is incomplete. chainId, nonce, yParity (or v), r, s: hex quantities of at most 32
 *  bytes; address: 20 bytes. */
export function parsedAuthorization(a: unknown): RawAuth {
  const x = a as Record<string, unknown> | null;
  const y = x?.yParity ?? x?.v;
  const ok =
    x !== null &&
    typeof x === "object" &&
    [x.chainId, x.nonce, x.r, x.s, y].every((v) => typeof v === "string" && QUANTITY.test(v)) &&
    typeof x.address === "string" &&
    ADDRESS.test(x.address);
  if (!ok) throw new R11Incomplete("eth_getBlockByNumber: an EIP-7702 authorization is missing a field or does not parse", "eth_getBlockByNumber");
  // S254 relay 6: a value outside the encoding (nonce: uint64; y-parity: uint8) cannot come from a valid included
  // type-4 transaction, so the reader cannot tell what the block held: incomplete, never skipped. Inside the encoding,
  // nonce 2^64 - 1 and y-parity 2-255 are invalid authorizations the protocol skips (authorizationSkip).
  if (BigInt(x.nonce as string) >= 2n ** 64n) throw new R11Incomplete("eth_getBlockByNumber: an EIP-7702 authorization nonce is 2^64 or more, outside its encoding", "eth_getBlockByNumber");
  if (BigInt(y as string) >= 256n) throw new R11Incomplete("eth_getBlockByNumber: an EIP-7702 authorization y-parity is 256 or more, outside its encoding", "eth_getBlockByNumber");
  return { chainId: x.chainId as Hex, address: x.address as Address, nonce: x.nonce as Hex, yParity: y as Hex, r: x.r as Hex, s: x.s as Hex };
}

/** Why the protocol skips a complete authorization (EIP-7702: it is invalid and changes no code), or null if it may
 *  apply: a chain id neither 0 nor this chain's, a nonce of 2^64 - 1 or more, a y-parity other than 0 or 1, r or s
 *  zero or not below secp256k1n, or s above secp256k1n / 2. One that does not recover is skipped by the caller.
 *  Only what can be read from the block: the authority's nonce at that point is not checked, so an authorization
 *  the protocol skipped for its nonce still counts here (the rule stays closed for it). */
export function authorizationSkip(a: RawAuth, chainId: number): string | null {
  const c = BigInt(a.chainId);
  if (c !== 0n && c !== BigInt(chainId)) return "chain-id";
  if (BigInt(a.nonce) >= NONCE_LIMIT) return "nonce";
  const y = BigInt(a.yParity ?? a.v!);
  if (y !== 0n && y !== 1n) return "y-parity";
  const r = BigInt(a.r);
  const s = BigInt(a.s);
  if (r === 0n || s === 0n || r >= SECP256K1_N || s > SECP256K1_HALF_N) return "signature";
  return null;
}

/** Every EIP-7702 authority in a block's type-4 transactions, with the hashes of the txs that carry an authorization
 *  for it (lowercased), and the hashes of every tx in the block. S254 relay 4, item 1: the block must list full
 *  transaction objects, each with a hash and a type; a hash in place of an object, or an entry without a hash or a
 *  type, does not decode (definitive), never a pass. The caller checks the redemption's own tx is among them. An entry missing a field or not parsing is incomplete
 *  (definitive, S254 relay 5, item 1). A complete authorization the protocol skips (one that does not recover, or for
 *  another chain) is skipped here too and counted in R11_STATS.skippedAuthorizations; it is never "incomplete". */
function blockAuthorities(client: RootReader, chainId: number, block: bigint, blockHash: Hex): Promise<BlockEvidence> {
  return blockAuthMemo.get(blockKey(chainId, block, blockHash), async () => {
    const b = (await call("eth_getBlockByNumber", () => client.request({ method: "eth_getBlockByNumber", params: [toHex(block), true] }))) as { number?: unknown; hash?: unknown; transactions?: unknown[] } | null;
    if (!b) throw new R11Transport("eth_getBlockByNumber"); // a null block is the transport's
    // S254 relay 5, item 2: the block's identity before any of its evidence. Its number and hash must be the indexed
    // event's; another block (a reorg on the RPC's side, or a wrong answer) is not the evidence for this redemption.
    if (typeof b.number !== "string" || !QUANTITY.test(b.number) || BigInt(b.number) !== block) throw new R11Incomplete("eth_getBlockByNumber: the block returned is not the redemption's block number", "eth_getBlockByNumber");
    if (typeof b.hash !== "string" || lc(b.hash) !== lc(blockHash)) throw new R11Incomplete("eth_getBlockByNumber: the block returned is not the redemption's block hash", "eth_getBlockByNumber");
    if (!Array.isArray(b.transactions)) throw new R11Incomplete("eth_getBlockByNumber: the block's transactions do not decode", "eth_getBlockByNumber");
    const out = new Map<string, Set<string>>();
    const txs = new Set<string>();
    for (const tx of b.transactions as { hash?: string; type?: string; authorizationList?: RawAuth[] }[]) {
      if (tx === null || typeof tx !== "object") throw new R11Incomplete("eth_getBlockByNumber: the block lists a transaction hash, not the transaction", "eth_getBlockByNumber");
      if (typeof tx.hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(tx.hash)) throw new R11Incomplete("eth_getBlockByNumber: a transaction without a hash", "eth_getBlockByNumber");
      if (typeof tx.type !== "string" || !/^0x[0-9a-fA-F]+$/.test(tx.type)) throw new R11Incomplete("eth_getBlockByNumber: a transaction without a type", "eth_getBlockByNumber");
      txs.add(lc(tx.hash));
      if (BigInt(tx.type) !== 4n) continue;
      if (!Array.isArray(tx.authorizationList)) throw new R11Incomplete("a type-4 transaction without an authorization list", "eth_getBlockByNumber");
      // S254 relay 6: EIP-7702 makes a type-4 transaction with an empty authorization list invalid; one in the block
      // is not evidence from a valid included transaction.
      if (tx.authorizationList.length === 0) throw new R11Incomplete("eth_getBlockByNumber: a type-4 transaction with an empty authorization list", "eth_getBlockByNumber");
      for (const entry of tx.authorizationList) {
        const a = parsedAuthorization(entry);
        const skip = authorizationSkip(a, chainId);
        if (skip) {
          count(R11_STATS.skippedAuthorizations, skip);
          continue;
        }
        let who: Address;
        try {
          who = await authorityOf(a);
        } catch {
          count(R11_STATS.skippedAuthorizations, "does-not-recover");
          continue;
        }
        out.set(lc(who), new Set([...(out.get(lc(who)) ?? []), lc(tx.hash)]));
      }
    }
    return { authorities: out, txs };
  });
}

export type RedemptionTx = { hash: Hex; to?: Address | null; input?: Hex | null };

/** Check 4's batches for a transaction: its own calldata when that is enough, else a callTracer trace. */
function txBatches(client: RootReader, chainId: number, block: bigint, blockHash: Hex, manager: Address, tx: RedemptionTx, logs: readonly ReceiptLogLike[]) {
  return modesMemo.get(`${blockKey(chainId, block, blockHash)}:${lc(tx.hash)}`, async () => {
    if (tx.to && lc(tx.to) === lc(manager) && tx.input && lc(tx.input.slice(0, 10)) === REDEEM_DELEGATIONS_SELECTOR) {
      const direct = decoded("the transaction's redeemDelegations calldata", () => redeemBatches(tx.input!));
      // One call that covers every root link in the receipt (as a multiset of roots): no nested call to read.
      if (coversRootLinks(direct, logs, manager)) return direct;
    }
    const trace = await call("debug_traceTransaction", () => client.request({ method: "debug_traceTransaction", params: [tx.hash, { tracer: "callTracer" }] }));
    if (trace === null || trace === undefined) throw new R11Transport("debug_traceTransaction"); // the transport's
    if (typeof trace !== "object") throw new R11Incomplete("debug_traceTransaction: the trace does not decode", "debug_traceTransaction");
    const traced = decoded("a traced redeemDelegations call", () => redeemInputsInTrace(trace as Frame, manager).flatMap(redeemBatches));
    // Relay 4, item 2: the trace must account for every root link in the receipt, repeated roots counted; a trace that
    // misses one is not the evidence for the modes of this tx.
    if (!coversRootLinks(traced, logs, manager)) throw new R11Incomplete("the traced redeemDelegations calls do not cover every redemption in the receipt", "debug_traceTransaction");
    return traced;
  });
}

/**
 * R11 for one redemption root: checks 1-5 in order; the first that does not pass decides. `manager` is the emitter of
 * the RedeemedDelegation; only DELEGATION_MANAGER is covered, so any other fails as unlisted.
 */
export async function verifyRoot(
  client: RootReader,
  x: { chainId: number; manager: Address; root: Address; blockNumber: bigint; blockHash: Hex; tx: RedemptionTx; logs: readonly ReceiptLogLike[] },
): Promise<R11Verdict> {
  if (lc(x.manager) !== lc(DELEGATION_MANAGER)) return fail("unlisted-code", "the redemption is not through the covered DelegationManager");
  if (listedFor(x.chainId).length === 0) return fail("unlisted-code", "nothing is listed for this chain");
  try {
    const verified = await verifiedImplementations(client, x.chainId);
    if ("closed" in verified) return fail("unlisted-code", `the rule is closed on this chain: ${verified.closed}`);
    const state = await rootState(client, x.chainId, x.root, x.blockNumber, x.blockHash, verified as ReadonlySet<string>);
    if (state.verdict) return state.verdict;
    // Check 2 for an EIP-7702 root (S254 ruling 1): the block's authorizations for it.
    if (state.kind === "eip7702") {
      const own = lc(x.tx.hash);
      const evidence = await blockAuthorities(client, x.chainId, x.blockNumber, x.blockHash);
      // Relay 4, item 1: the block must hold the redemption's own tx, or it is not the evidence for it.
      if (!evidence.txs.has(own)) return incomplete("the redemption's own transaction is not in the block the RPC returned", "eth_getBlockByNumber", "definitive");
      const txs = evidence.authorities.get(lc(x.root)) ?? new Set<string>();
      if ([...txs].some((h) => h !== own)) return fail("code-changed", "an EIP-7702 authorization for the root is in another transaction of the redemption block");
      if (!state.sameAsBefore && !txs.has(own)) return fail("code-changed", "the root's code at N-1 differs from N, and no authorization for it is in the redemption's own transaction");
    }
    // Check 3: no Upgraded from the root in this tx; for a proxy, one in another tx of block N is a change in the block.
    if (upgradedInReceipt(x.logs, x.root)) return fail("upgraded", "the receipt holds Upgraded from the root");
    if (state.kind === "proxy" && state.upgradeTxs.length > 0) return fail("code-changed", "the root emitted Upgraded in the redemption block");
    // Check 4.
    if (tryFailedInReceipt(x.logs, x.root)) return fail("try-mode", "the receipt holds TryExecuteUnsuccessful from the root");
    return tryModeVerdict(await txBatches(client, x.chainId, x.blockNumber, x.blockHash, x.manager, x.tx, x.logs), x.root);
  } catch (e) {
    // Check 5 (relay 2, ruling 4): fail closed and keep indexing; never rethrown.
    if (e instanceof R11Incomplete) return incomplete(e.message, e.read, "definitive");
    if (e instanceof R11Transport) return incomplete(e.message, e.read, "transport");
    if (e instanceof R11Internal) return incomplete(e.message, e.read, "internal");
    // Not a read: a fault in this code (S254 relay 3). Still closed; its own failure value, never a transport report.
    return incomplete("the rule failed before it could finish", "none", "internal");
  }
}

/** R11 for every root of a receipt's redemptions from `manager`: lowercased root -> verdict. Computed once per
 *  (chain, block, block hash, tx, manager) and shared by every handler of the tx (S254 relay 4, item 3): a transient
 *  failure on the first handler's read gives every handler of the tx the same "incomplete", and a later handler never
 *  reads again and disagrees. verifyRoot never rejects, so the shared map holds every verdict. */
export function verifyRoots(client: RootReader, x: { chainId: number; manager: Address; blockNumber: bigint; blockHash: Hex; tx: RedemptionTx; logs: readonly ReceiptLogLike[] }): Promise<ReadonlyMap<string, R11Verdict>> {
  return txVerdictMemo.get(`${blockKey(x.chainId, x.blockNumber, x.blockHash)}:${lc(x.tx.hash)}:${lc(x.manager)}`, async () => {
    const roots = [...new Set(x.logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && lc(l.address) === lc(x.manager) && l.topics[1]).map((l) => lc(slice(l.topics[1]!, 12))))];
    const out = new Map<string, R11Verdict>();
    if (notChecked(x.chainId, x.blockNumber)) return new Map(roots.map((r) => [r, fail("not-checked", `before block ${NOT_CHECKED_BEFORE[x.chainId]}`)]));
    for (const r of roots) out.set(r, await verifyRoot(client, { ...x, root: getAddress(r) }));
    return out;
  });
}
