// S257 P4: a permission's real terms (src/api/permission-terms.ts), on the live values captured Dec 18 2026
// (test/fixtures/s257-permission-terms.json): NablaZ's own agent account's Dec 4 and Dec 12 grants and the TEST account's
// example grant on Arbitrum (grantOf read at each entry's block and at read block 534321107), today's Base spend
// permission, and today's Polygon and Base delegations. Every term carries where it came from; a term the reader cannot
// read is "not read" with the reason, never 0.

import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import fx from "../fixtures/s257-permission-terms.json";
import {
  GRANT_AUTHORITY_IGNORED,
  GRANT_KEY_SUBJECT,
  GRANT_NOT_IN_ANSWER,
  GRANT_NOT_IN_SEARCH,
  GRANT_OTHER_WRITER,
  SPM_NO_PER_PAYMENT,
  delegationTerms,
  grantTerms,
  spmTerms,
  type GrantReads,
  type GrantView,
  type LogSource,
  type PermissionTerms,
  type ReadBlockIn,
} from "../../src/api/permission-terms";
import { permissionEventFacts, permissionFacts, recordFacts } from "../../src/api/read";
import { factOf } from "../../src/api/search";
import { withUtc } from "../../src/api/utc";
import { bannedHits } from "../../lib/wording";

const RB: ReadBlockIn = { number: BigInt(fx.readBlock.number), time: BigInt(fx.readBlock.time) };
const CODE = "0x6005" as Hex;
type G = keyof typeof fx.grants;

/** The chain as it answered on Dec 18: dependencies() names the mandate; grantOf at the entry's block and at the read block. */
function liveReads(which: G, over: Partial<GrantReads> = {}): GrantReads {
  const g = fx.grants[which] as any;
  const mandate = (g.mandate ?? fx.mandate) as Address;
  return {
    mandateOf: async () => mandate,
    codeHash: async () => CODE,
    canonicalMandateHashes: async () => [CODE],
    grantOf: async (_m, _a, _id, block) => (block === RB.number ? (g.atRead ?? g.atEntry) : g.atEntry) as unknown as GrantView,
    ...over,
  };
}
const grantRow = (which: G, x: Record<string, unknown> = {}) => {
  const g = fx.grants[which];
  return {
    id: `42161-${g.tx}-${g.logIndex}`,
    chainId: 42161,
    blockNumber: BigInt(g.block),
    blockTimestamp: 1_797_000_000n,
    txHash: g.tx,
    logIndex: g.logIndex,
    emitter: "0x2618c4e053e9fa8f02cb26007fa3c0e4951f9e57",
    subject: g.subject.toLowerCase(),
    writer: g.subject.toLowerCase(),
    kindName: "GRANT_SET",
    kind: "0xc3614105222c21f89722bcfd686df1b0f5e6e8dc0a5b015244577d91e7a4e897",
    writerAuth: g.grantId,
    counterparty: "0x0000000000000000000000000000000000000000",
    counterpartyAuth: "0x0000000000000000000000000000000000000000000000000000000000000672",
    policyHash: g.policyHash,
    policyVersion: 1n,
    asset: "0x0000000000000000000000000000000000000000",
    amount: 0n,
    obligationRef: `0x${"00".repeat(32)}`,
    seq: BigInt(g.seq),
    authorityIgnored: false,
    reproduce: "cast logs",
    ...x,
  };
};
const values = (t: any) => (t.status === "read" ? t.values : []);
const notZero = (p: PermissionTerms) => {
  // A term is never served as 0 in place of a value: every amount is a read value or a "not read"/"not stated" reason.
  for (const k of ["spendCap", "perPayment"] as const) for (const v of values(p[k])) expect(v.units).not.toBe("0");
};

describe("GRANT_SET: grantOf at the entry's block (NablaZ's own agent account, Arbitrum)", () => {
  it("the Dec 4 permission (tx 0x0ee06553…62c5): a 25 USDC cap, 25.00 per payment, its counterparty, expiry 2026-12-11T20:02:15Z, not in force at the read block", async () => {
    const t = await grantTerms(grantRow("dec4"), liveReads("dec4"), RB);
    expect(t.spendCap).toMatchObject({ status: "read", values: [{ token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", units: "25000000", amount: "25.00", decimals: 6, symbol: "USDC", field: "allowances[0].periodAmount" }] });
    expect(t.perPayment).toMatchObject({ status: "read", values: [{ units: "25000000", amount: "25.00", field: "allowances[0].perTx" }] });
    expect(t.counterparty).toMatchObject({ status: "read", values: [{ address: "0xCc885831ef9B284E7D5F199A6f4f72D290CC0243" }] });
    expect(t.expiry).toMatchObject({ status: "read", value: "1797019335", utc: "2026-12-11T20:02:15Z", activeAtReadBlock: false, readBlock: { number: "534321107", time: "1797556245", timeUtc: "2026-12-18T01:10:45Z" } });
    expect((t.expiry as any).activeReason).toContain("is not after the read block's time");
    expect(t.window).toMatchObject({ status: "read", values: [{ periodDuration: "0", startTime: "1796414535", note: "periodDuration 0: no period length is set for this allowance" }] });
    // Where it came from: the mandate, the read, the entry's block, and the line that repeats it.
    expect((t.spendCap as any).from).toEqual({
      contract: "0x6aFD79571c641B8c5293C8A9613CA851F6Dc5EBd",
      read: `grantOf(0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0, ${fx.grants.dec4.grantId})`,
      block: "530209052",
      reproduce: `cast call --rpc-url "$ARB_ONE_RPC_URL" --block 530209052 0x6aFD79571c641B8c5293C8A9613CA851F6Dc5EBd "grantOf(address,bytes32)" 0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0 ${fx.grants.dec4.grantId}`,
    });
    notZero(t);
  });

  it("the Dec 12 permission (tx 0x876c5126…630a): its own cap, 1.00 USDC, in force at the read block", async () => {
    const t = await grantTerms(grantRow("dec12"), liveReads("dec12"), RB);
    expect(t.spendCap).toMatchObject({ status: "read", values: [{ units: "1000000", amount: "1.00", symbol: "USDC" }] });
    expect(t.perPayment).toMatchObject({ status: "read", values: [{ amount: "1.00" }] });
    expect(t.expiry).toMatchObject({ status: "read", value: "1799700541", utc: "2027-01-11T20:49:01Z", activeAtReadBlock: true });
    expect((t.expiry as any).activeReason).toBeUndefined();
  });

  it("the TEST account's example grant: 2.00 USDC and 1.00 per payment (P4's original close)", async () => {
    const t = await grantTerms(grantRow("test"), liveReads("test"), RB);
    expect(t.spendCap).toMatchObject({ status: "read", values: [{ units: "2000000", amount: "2.00", symbol: "USDC" }] });
    expect(t.perPayment).toMatchObject({ status: "read", values: [{ units: "1000000", amount: "1.00" }] });
    expect(t.counterparty).toMatchObject({ status: "read", values: [{ address: "0x1633647e98534880807A4ea19862b9bb47a00645" }] });
    expect(t.expiry).toMatchObject({ value: "1793491200", utc: "2026-11-01T00:00:00Z", activeAtReadBlock: false });
    expect((t.spendCap as any).from.contract).toBe("0x02D9bEfE43A9E375d5a8D2111a593A0c3d664DB2");
  });

  it("in force: a revoked or killed grant, a changed grant and a changed mandate at the read block are not", async () => {
    const at = (x: Record<string, unknown>) => liveReads("dec12", { grantOf: async (_m, _a, _id, b) => ({ ...(fx.grants.dec12.atEntry as any), ...(b === RB.number ? x : {}) }) });
    for (const [x, reason] of [[{ revoked: true }, "revoked"], [{ killed: true }, "killed"], [{ policyHash: `0x${"11".repeat(32)}` }, "changed after this entry"]] as const) {
      const t = await grantTerms(grantRow("dec12"), at(x), RB);
      expect(t.expiry).toMatchObject({ activeAtReadBlock: false });
      expect((t.expiry as any).activeReason).toContain(reason);
    }
    const moved = await grantTerms(grantRow("dec12"), liveReads("dec12", { mandateOf: async (_a, b) => (b === RB.number ? ("0x000000000000000000000000000000000000beef" as Address) : (fx.mandate as Address)) }), RB);
    expect(moved.expiry).toMatchObject({ activeAtReadBlock: false });
    // The read block's time unknown: never "expired" against the clock, but not read.
    const noTime = await grantTerms(grantRow("dec4"), liveReads("dec4"), { number: RB.number, time: null });
    expect(noTime.expiry).toMatchObject({ status: "read", utc: "2026-12-11T20:02:15Z", activeAtReadBlock: null });
  });

  it("not read, with the reason, never 0: another grant's policyHash, a non-canonical mandate, a failed read, a key subject, another writer, an ignored authority entry", async () => {
    const cases: [Record<string, unknown>, GrantReads, string][] = [
      [{}, liveReads("dec4", { grantOf: async () => ({ ...(fx.grants.dec4.atEntry as any), policyHash: `0x${"22".repeat(32)}` }) }), "not the one this entry set"],
      [{}, liveReads("dec4", { codeHash: async () => "0x60aa" as Hex }), "neither CAM V4 nor CAM V5 by code hash"],
      [{}, liveReads("dec4", { grantOf: async () => { throw new Error("upstream 503"); } }), "could not be read (upstream 503)"],
      [{}, liveReads("dec4", { mandateOf: async () => { throw new Error("execution reverted"); } }), "dependencies() of"],
      [{ subject: `0x${"5a".repeat(12)}${"0".repeat(38)}c1`, writer: `0x${"5a".repeat(12)}${"0".repeat(38)}c1` }, liveReads("dec4"), GRANT_KEY_SUBJECT],
      [{ writer: "0x00000000000000000000000000000000000000bb" }, liveReads("dec4"), GRANT_OTHER_WRITER],
      [{ authorityIgnored: true }, liveReads("dec4"), GRANT_AUTHORITY_IGNORED],
    ];
    for (const [x, reads, reason] of cases) {
      const t = await grantTerms(grantRow("dec4", x), reads, RB);
      for (const k of ["spendCap", "perPayment", "counterparty", "expiry", "window"] as const) {
        expect(t[k].status).toBe("not read");
        expect((t[k] as any).reason).toContain(reason);
      }
      expect(t.expiry.activeAtReadBlock).toBeNull();
      expect(JSON.stringify(t)).not.toMatch(/"units":"0"/);
    }
  });
});

const src = (p: { chainId: number; block: string; tx: string; logIndex: number }, event: string, field: string): LogSource => ({ log: { chainId: p.chainId, block: p.block, tx: p.tx as Hex, logIndex: p.logIndex }, event, field });

describe("Coinbase spend permission (today's Base permission, tx 0x22b585f8…6e)", () => {
  const s = fx.spm;
  it("29.99 USDC per 86400 s period, no per-payment term, the spender, its end; in force at a read block inside [start, end)", () => {
    const t = spmTerms(8453, s.terms, src(s, "SpendPermissionApproved", "spendPermission"), s.grantee, "approved", { number: 71_829_500n, time: 1_797_556_268n });
    expect(t.spendCap).toMatchObject({ status: "read", values: [{ token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", units: "29990000", amount: "29.99", symbol: "USDC", per: "period" }], from: { event: "SpendPermissionApproved", log: { tx: s.tx, logIndex: 5 } } });
    expect(t.perPayment).toMatchObject({ status: "not stated", reason: SPM_NO_PER_PAYMENT });
    expect(t.counterparty).toMatchObject({ status: "read", values: [{ address: "0xbD867306c3edd1ceb92eAA0Fb67DA1a9BA69f9d4", role: "spender" }] });
    expect(t.expiry).toMatchObject({ status: "read", value: "1797560725", utc: "2026-12-18T02:25:25Z", activeAtReadBlock: true });
    expect(t.window).toMatchObject({ status: "read", values: [{ periodSeconds: "86400", startTime: "1797555325" }] });
  });
  it("not in force when revoked, or at a read block at or past its end; never against the clock", () => {
    const at = (status: string, time: bigint) => spmTerms(8453, s.terms, src(s, "SpendPermissionApproved", "spendPermission"), s.grantee, status, { number: 1n, time }).expiry;
    expect(at("revoked", 1_797_556_268n)).toMatchObject({ activeAtReadBlock: false, activeReason: "revoked by the read block" });
    expect(at("approved", 1_797_560_725n)).toMatchObject({ activeAtReadBlock: false });
    expect(at("approved", 1_797_555_324n)).toMatchObject({ activeAtReadBlock: false });
  });
  it("a permission first seen at use (approval before the indexed range): every term not read, with the reason", () => {
    const t = spmTerms(8453, { token: s.terms.token, allowance: null, period: null, note: "SpendPermissionApproved not in the indexed range" }, src(s, "SpendPermissionUsed", "spendPermission"), s.grantee, "observed-by-use-only", RB);
    for (const k of ["spendCap", "perPayment", "counterparty", "expiry", "window"] as const) expect((t[k] as any).reason).toMatch(/^SpendPermissionApproved not in the indexed range; /);
  });
});

describe("MetaMask delegation (today's Polygon and Base delegations)", () => {
  it("Polygon (tx 0xcb878f9e…a6): each exact payment and payee, its end time 2026-12-18T01:41:46Z; no cap caveat, said so; in force when not disabled", () => {
    const d = fx.dmPolygon;
    const t = delegationTerms(137, d.terms, src(d, "RedeemedDelegation", "caveats"), false, { number: 99_233_858n, time: 1_797_556_309n });
    expect(t.perPayment).toMatchObject({
      status: "read",
      values: [
        { token: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", units: "31810000", amount: "31.81", decimals: 6, symbol: "USDT0", exact: true, field: "enforcers[3].executions[0].erc20Transfer.amount" },
        { units: "11646", exact: true },
      ],
    });
    expect(t.counterparty).toMatchObject({ status: "read", values: [{ address: "0xaB8fC91c91DC8bB4eb6044cC0ECd134cC5d66f95" }, { address: "0xe3478b0BB1A5084567C319096437924948Be1964" }] });
    expect(t.spendCap).toMatchObject({ status: "not stated" });
    expect((t.spendCap as any).reason).toContain("an exact-execution caveat fixes each payment");
    expect(t.expiry).toMatchObject({ status: "read", value: "1797558106", utc: "2026-12-18T01:41:46Z", activeAtReadBlock: true });
    // Disabled at the read block, or the read failed: false, or not read.
    expect(delegationTerms(137, d.terms, src(d, "RedeemedDelegation", "caveats"), true, { number: 1n, time: 1_797_556_309n }).expiry.activeAtReadBlock).toBe(false);
    expect(delegationTerms(137, d.terms, src(d, "RedeemedDelegation", "caveats"), new Error("rpc down"), { number: 1n, time: 1_797_556_309n }).expiry).toMatchObject({ activeAtReadBlock: null });
  });

  it("Base (tx 0xa82e0add…10a88): the cap, payment and payee are pinned call bytes: not read, with that reason; its end time is read", () => {
    const d = fx.dmBase;
    const t = delegationTerms(8453, d.terms, src(d, "RedeemedDelegation", "caveats"), false, { number: 71_829_466n, time: 1_797_556_268n });
    for (const k of ["spendCap", "perPayment", "counterparty"] as const) {
      expect(t[k]).toMatchObject({ status: "not read" });
      expect((t[k] as any).reason).toContain("a caveat pins call bytes (enforcers[3] (AllowedCalldataEnforcer, dataStart 0); enforcers[4] (AllowedCalldataEnforcer, dataStart 4)); the reader does not read pinned bytes as an amount or a payee");
    }
    expect(t.expiry).toMatchObject({ status: "read", value: "1797558065", utc: "2026-12-18T01:41:05Z", activeAtReadBlock: true });
    // The label stays as indexed (follow-up, not this change).
    expect(d.label).toBe("(d) no limit on amount or call");
  });

  it("a delegation whose root failed the verified-account rule (R11): every term not read; an unknown enforcer or caveat groups: not read", () => {
    const d = fx.dmPolygon;
    const r11 = delegationTerms(137, { rootCheck: "unlisted-code" }, src(d, "RedeemedDelegation", "caveats"), false, RB, "R11 reason");
    for (const k of ["spendCap", "perPayment", "counterparty", "expiry", "window"] as const) expect(r11[k]).toMatchObject({ status: "not read", reason: "R11 reason" });
    const unknown = delegationTerms(137, { enforcers: [{ enforcer: "0x01", name: null, class: null, mode: null, terms: null }] }, src(d, "RedeemedDelegation", "caveats"), false, RB);
    expect(unknown.spendCap).toMatchObject({ status: "not read" });
    expect(unknown.expiry).toMatchObject({ status: "not read", activeAtReadBlock: null });
    const none = delegationTerms(137, { enforcers: [] }, src(d, "RedeemedDelegation", "caveats"), false, RB);
    expect(none.spendCap).toMatchObject({ status: "not stated", reason: "no caveat of this delegation states a spend cap" });
  });
});

describe("the fact builders: permissionTerms beside the existing fields, last, nothing removed or renamed", () => {
  it("a GRANT_SET entry: its terms when read, and every term not read when the answer did not read them (never amount 0 as the cap)", async () => {
    const row = grantRow("dec4");
    const ctx = { readBlock: RB, grantTerms: new Map([[row.id, await grantTerms(row, liveReads("dec4"), RB)]]), disabled: new Map() };
    const [f] = recordFacts([row], null, new Map(), ctx);
    const keys = Object.keys(f!.terms);
    expect(keys.at(-1)).toBe("permissionTerms");
    expect(keys.slice(0, -1)).toEqual(Object.keys(recordFacts([row], null)[0]!.terms).slice(0, -1));
    expect(f!.terms.amount).toBe("0"); // the entry's own field, unchanged
    expect((f!.terms.permissionTerms as PermissionTerms).spendCap).toMatchObject({ values: [{ amount: "25.00" }] });
    const [bare] = recordFacts([row], null);
    expect((bare!.terms.permissionTerms as PermissionTerms).spendCap).toEqual({ status: "not read", reason: GRANT_NOT_IN_ANSWER });
    // GET /search builds the same fact from the same context (its chain's).
    const hit = factOf("record_entries", row, { labels: new Map(), cites: new Map(), paymentPermissions: new Map(), terms: new Map([[42161, ctx]]) });
    expect(hit.terms.permissionTerms).toEqual(f!.terms.permissionTerms);
    // GET /search's own context carries no terms (its provider calls are for labels, S255): not read, with that reason.
    const searched = factOf("record_entries", row, { labels: new Map(), cites: new Map(), paymentPermissions: new Map() });
    expect((searched.terms.permissionTerms as PermissionTerms).spendCap).toEqual({ status: "not read", reason: GRANT_NOT_IN_SEARCH });
    // Other kinds carry no permissionTerms.
    expect(recordFacts([{ ...row, kindName: "PAY" }], null)[0]!.terms).not.toHaveProperty("permissionTerms");
  });

  it("a spend permission, its approval event and a delegation: permissionTerms last; withUtc dates the window's start", () => {
    const s = fx.spm;
    const spmRow = { id: `8453-spm-${s.permissionId}`, chainId: 8453, blockNumber: BigInt(s.block), blockTimestamp: BigInt(s.time), txHash: s.tx, logIndex: s.logIndex, source: "spm", subject: s.subject, grantee: s.grantee, permissionId: s.permissionId, shape: "a", label: "(a) allowance, per period", terms: s.terms, status: "approved", firstSeen: "approval", useCount: 1, reproduce: "x" };
    const ctx = { readBlock: { number: 71_829_500n, time: 1_797_556_268n }, grantTerms: new Map(), disabled: new Map() };
    const [f] = withUtc(permissionFacts([spmRow], ctx));
    expect(Object.keys(f!.terms).at(-1)).toBe("permissionTerms");
    expect(f!.terms.allowance).toBe("29990000"); // the indexed field, unchanged
    expect((f!.terms.permissionTerms as any).window.values[0].startTimeUtc).toBe("2026-12-18T00:55:25Z");
    expect((f!.terms.permissionTerms as any).expiry).toMatchObject({ utc: "2026-12-18T02:25:25Z", activeAtReadBlock: true });
    const ev = { ...spmRow, id: "e1", permissionRowId: spmRow.id, event: "revoked", logIndex: 9 };
    const [e] = permissionEventFacts([ev], new Map([[spmRow.id, { ...spmRow, status: "revoked" }]]), ctx);
    expect((e!.terms.permissionTerms as any).expiry).toMatchObject({ activeAtReadBlock: false, from: { event: "SpendPermissionRevoked" } });

    const d = fx.dmBase;
    const dmRow = { id: `8453-dm-${d.permissionId}`, chainId: 8453, blockNumber: BigInt(d.block), blockTimestamp: BigInt(d.time), txHash: d.tx, logIndex: d.logIndex, source: "delegation_manager", subject: d.subject, grantee: d.grantee, permissionId: d.permissionId, shape: d.shape, label: d.label, terms: d.terms, status: "observed-by-use-only", firstSeen: "redemption", useCount: 1, reproduce: "x" };
    const [g] = permissionFacts([dmRow], { ...ctx, disabled: new Map([[dmRow.id, false]]) });
    expect(g!.label).toBe("(d) no limit on amount or call");
    expect((g!.terms.permissionTerms as any).spendCap.status).toBe("not read");
    expect((g!.terms.permissionTerms as any).expiry).toMatchObject({ from: { event: "RedeemedDelegation", field: "caveats" }, activeAtReadBlock: true });
  });

  it("no banned word in any term's wording", async () => {
    const all = [
      await grantTerms(grantRow("dec4"), liveReads("dec4"), RB),
      await grantTerms(grantRow("dec4", { authorityIgnored: true }), liveReads("dec4"), RB),
      delegationTerms(8453, fx.dmBase.terms, src(fx.dmBase, "RedeemedDelegation", "caveats"), false, RB),
      spmTerms(8453, fx.spm.terms, src(fx.spm, "SpendPermissionApproved", "spendPermission"), fx.spm.grantee, "approved", RB),
    ];
    expect(bannedHits(JSON.stringify(all))).toEqual([]);
  });
});
