// S261: a permission's exposure after use and after its end (src/api/permission-exposure.ts): used, status and
// remaining, each cited, remaining always with its as-of time. On the live values of NablaZ's own agent account
// (test/fixtures/s257-permission-terms.json: grantOf at the read block; test/fixtures/s261-permission-exposure.json: the
// PAY entry citing each grant), plus a periodic grant mid-period, a revoked grant, and a non-payment permission (a
// count of merges per day) through the same shared function.

import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import fx from "../fixtures/s257-permission-terms.json";
import ux from "../fixtures/s261-permission-exposure.json";
import testRead from "../fixtures/test-account-read.json";
import { REMAINING_ENDED, REMAINING_ONE_TIME, REMAINING_PERIODIC, nablaGrantExposure, permissionExposure, type GrantAtAsOf } from "../../src/api/permission-exposure";
import { exposure } from "../../src/api/read";

const AG = fx.grants.dec4.subject as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
const READ = { block: BigInt(fx.readBlock.number), time: BigInt(fx.readBlock.time) };
const FROM = { contract: fx.mandate as Address, read: "grantOf", block: fx.readBlock.number, reproduce: "cast call …" };

const grantView = (g: any): GrantAtAsOf => ({
  ...g,
  expiry: BigInt(g.expiry),
  allowances: g.allowances.map((a: any) => ({
    allowance: { ...a.allowance, periodAmount: BigInt(a.allowance.periodAmount), startTime: BigInt(a.allowance.startTime), perTx: BigInt(a.allowance.perTx), secondWindow: { periodAmount: BigInt(a.allowance.secondWindow.periodAmount), periodDuration: a.allowance.secondWindow.periodDuration } },
    spent: BigInt(a.spent),
    secondSpent: BigInt(a.secondSpent),
    remaining: BigInt(a.remaining),
  })),
});

/** A record_entries row as the reader reads it. */
const row = (x: { kindName: string; block: string; time: string; tx: string; logIndex: number; writerAuth: string; policyHash: string; asset?: string; amount?: string; subject?: string }) => ({
  chainId: 42161,
  blockNumber: BigInt(x.block),
  blockTimestamp: BigInt(x.time),
  txHash: x.tx,
  logIndex: x.logIndex,
  subject: (x.subject ?? AG).toLowerCase(),
  writer: (x.subject ?? AG).toLowerCase(),
  kindName: x.kindName,
  writerAuth: x.writerAuth,
  policyHash: x.policyHash,
  asset: x.asset ?? "0x0000000000000000000000000000000000000000",
  amount: BigInt(x.amount ?? "0"),
  authorityIgnored: false,
});
const grantSetRow = (k: "dec4" | "dec12") => {
  const g = fx.grants[k];
  return row({ kindName: "GRANT_SET", block: g.block, time: ux.grantSetTimes[k], tx: g.tx, logIndex: g.logIndex, writerAuth: g.grantId, policyHash: g.policyHash });
};
const records = [grantSetRow("dec4"), grantSetRow("dec12"), row(ux.uses.dec4), row(ux.uses.dec12)];
const live = (k: "dec4" | "dec12") =>
  nablaGrantExposure({
    chainId: 42161,
    account: AG,
    grantId: fx.grants[k].grantId as Hex,
    setBy: { chainId: 42161, block: fx.grants[k].block, tx: fx.grants[k].tx as Hex, logIndex: fx.grants[k].logIndex },
    token: USDC,
    grant: grantView(fx.grants[k].atRead),
    from: FROM,
    records,
    asOf: READ,
  });

describe("the Dec 4 grant (tx 0x0ee06553…62c5): one-time, used once, expired", () => {
  const e = live("dec4");
  it("used 11.81, cited to its PAY entry, inside the single window [start, expiry)", () => {
    expect(e.used).toMatchObject({ units: "11810000", amount: "11.81", symbol: "USDC", limit: "allowances[0]" });
    expect(e.used!.uses).toEqual([expect.objectContaining({ amount: "11.81", source: "record entry PAY", cite: { chainId: 42161, block: ux.uses.dec4.block, tx: ux.uses.dec4.tx, logIndex: 31 } })]);
    expect(e.used!.window).toMatchObject({ kind: "whole life (ended)", periodSeconds: "0", from: { utc: "2026-12-04T20:02:15Z" }, to: { utc: "2026-12-11T20:02:15Z" } });
  });
  it("status expired at 2026-12-11T20:02:15Z, from grantOf.expiry", () => {
    expect(e.status).toMatchObject({ state: "expired", at: { time: "1797019335", utc: "2026-12-11T20:02:15Z" }, from: FROM });
  });
  it("remaining 0 as of the read block, never the mandate's 13.19", () => {
    expect(e.remaining).toMatchObject({ units: "0", amount: "0.00", basis: REMAINING_ENDED, asOf: { block: "534321107", time: "1797556245", timeUtc: "2026-12-18T01:10:45Z" } });
    expect(JSON.stringify(e)).not.toContain("13190000");
    expect(JSON.stringify(e)).not.toContain("13.19");
    // The mandate's own used-counter is served beside ours, as a check, and agrees.
    expect(e.limits[0]!.reference).toMatchObject({ field: "allowances[0].spent", used: { units: "11810000" }, agreesWithUsed: true });
  });
  it("in the exposure block: remaining 0 + the vault balance; minRemainingOverWindows is gone", () => {
    const r = exposure(true, [{ grantId: fx.grants.dec4.grantId as Hex, token: USDC, facts: e, vault: null, vaultBalance: null }], READ.block);
    const g = (r.result as any).grants[0];
    expect(g).not.toHaveProperty("minRemainingOverWindows");
    expect(g).toMatchObject({ status: { state: "expired" }, used: { amount: "11.81" }, remaining: { amount: "0.00" }, exposure: "0" });
  });
});

describe("the Dec 12 permission (1.00 USDC to 2027-01-11): still active", () => {
  const e = live("dec12");
  it("used 0.01, active, remaining 0.99 as of the read block (cap − used in its single window)", () => {
    expect(e.status).toMatchObject({ state: "active", asOf: { block: "534321107" } });
    expect(e.used).toMatchObject({ units: "10000", amount: "0.01" });
    expect(e.used!.window).toMatchObject({ kind: "one-time", from: { time: "1797108541" }, to: { utc: "2027-01-11T20:49:01Z" } });
    expect(e.remaining).toMatchObject({ units: "990000", amount: "0.99", basis: REMAINING_ONE_TIME, asOf: { timeUtc: "2026-12-18T01:10:45Z" } });
    expect(e.limits[0]!.reference).toMatchObject({ used: { units: "10000" }, agreesWithUsed: true });
    // The Dec 4 grant's PAY is not this grant's use.
    expect(e.used!.uses.map((u) => u.cite.tx)).toEqual([ux.uses.dec12.tx]);
  });
});

// Synthetic grants on the same account and token: a periodic (daily) cap, and a revoked one.
const DAY = 86_400n;
const S = 1_797_000_000n;
const GID = `0x${"ab".repeat(32)}` as Hex;
const PH = `0x${"cd".repeat(32)}` as Hex;
const synthetic = (o: Partial<GrantAtAsOf> & { periodDuration: number; spent: bigint }): GrantAtAsOf => ({
  expiry: S + 30n * DAY,
  revoked: false,
  killed: false,
  policyHash: PH,
  allowances: [
    {
      allowance: { tokenAddress: USDC, periodAmount: 10_000_000n, periodDuration: o.periodDuration, startTime: S, perTx: 5_000_000n, secondWindow: { periodAmount: 0n, periodDuration: 0 } },
      spent: o.spent,
      secondSpent: 0n,
      remaining: 10_000_000n - o.spent,
    },
  ],
  ...o,
});
const use = (amount: bigint, time: bigint, n: number, kindName = "PAY") =>
  row({ kindName, block: String(600_000_000 + n), time: String(time), tx: `0x${String(n).padStart(64, "0")}`, logIndex: n, writerAuth: GID, policyHash: PH, asset: USDC, amount: String(amount) });
const synth = (grant: GrantAtAsOf, rows: ReturnType<typeof row>[], asOf: { block: bigint; time: bigint }) =>
  nablaGrantExposure({ chainId: 42161, account: AG, grantId: GID, setBy: null, token: USDC, grant, from: FROM, records: rows, asOf });

describe("a periodic grant mid-period", () => {
  // Day 0: 5.00 used. Day 3: 2.00 and 1.50 (one by PAY_AUTHORIZED, a vault funding). Read on day 3 at 12:00.
  const rows = [use(5_000_000n, S + 3600n, 1), use(2_000_000n, S + 3n * DAY + 600n, 2), use(1_500_000n, S + 3n * DAY + 7200n, 3, "PAY_AUTHORIZED")];
  const asOf = { block: 700_000_000n, time: S + 3n * DAY + DAY / 2n };
  const e = synth(synthetic({ periodDuration: 86400, spent: 3_500_000n }), rows, asOf);
  it("used 3.50 in the current period only, remaining 6.50 = cap − used in the current period", () => {
    expect(e.status).toMatchObject({ state: "active" });
    expect(e.used).toMatchObject({ amount: "3.50" });
    expect(e.used!.window).toMatchObject({ kind: "periodic", periodSeconds: "86400", from: { time: String(S + 3n * DAY) }, to: { time: String(S + 4n * DAY) } });
    expect(e.used!.uses.map((u) => u.source)).toEqual(["record entry PAY", "record entry PAY_AUTHORIZED"]);
    expect(e.remaining).toMatchObject({ amount: "6.50", basis: REMAINING_PERIODIC, asOf: { time: String(asOf.time) } });
    expect(e.limits[0]!.reference).toMatchObject({ agreesWithUsed: true });
  });
  it("a use after the as-of block is not counted", () => {
    const later = synth(synthetic({ periodDuration: 86400, spent: 3_500_000n }), [...rows, { ...use(1_000_000n, S + 3n * DAY + 9000n, 4), blockNumber: 800_000_000n }], asOf);
    expect(later.used).toMatchObject({ amount: "3.50" });
  });
});

describe("one payment recorded twice: PAY_AUTHORIZED when it is set aside, PAY when it is made", () => {
  const RECORD = "0xf62849f9a0b5bf2913b396098f7c7019b51a820a";
  const asOf = { block: 700_000_000n, time: S + DAY };
  const entry = (kindName: string, amount: bigint, n: number, cites: number | null = null) => ({
    ...use(amount, S + BigInt(n) * 60n, n, kindName),
    emitter: RECORD,
    seq: BigInt(n),
    citesRecord: cites === null ? null : RECORD,
    citesSubject: cites === null ? null : AG.toLowerCase(),
    citesSeq: cites === null ? null : BigInt(cites),
  });
  const of = (spent: bigint, ...rows: ReturnType<typeof entry>[]) => synth(synthetic({ periodDuration: 0, spent }), rows, asOf);

  it("counts once when the PAY cites its PAY_AUTHORIZED, and both entries are named", () => {
    const e = of(2_000_000n, entry("PAY", 2_000_000n, 2, 1), entry("PAY_AUTHORIZED", 2_000_000n, 1));
    expect(e.used).toMatchObject({ amount: "2.00" });
    expect(e.remaining).toMatchObject({ amount: "8.00" });
    expect(e.used!.uses).toHaveLength(1);
    expect(e.used!.uses[0]).toMatchObject({ source: "record entry PAY_AUTHORIZED", cite: { logIndex: 1 }, alsoRecordedAs: [{ source: "record entry PAY", cite: { logIndex: 2 } }] });
    expect(e.limits[0]!.reference).toMatchObject({ agreesWithUsed: true });
  });
  it("several payments out of one amount set aside count once, up to that amount; one that does not fit counts in full", () => {
    const e = of(5_000_000n, entry("PAY_AUTHORIZED", 2_000_000n, 1), entry("PAY", 500_000n, 2, 1), entry("PAY", 1_500_000n, 3, 1), entry("PAY", 3_000_000n, 4, 1));
    expect(e.used).toMatchObject({ amount: "5.00" });
    expect(e.used!.uses.map((u) => u.cite.logIndex)).toEqual([1, 4]);
  });
  it("two payments with no citation between them both count, however alike: used is never too low, and the issuer's counter shows a difference", () => {
    const e = of(2_000_000n, entry("PAY_AUTHORIZED", 2_000_000n, 1), entry("PAY", 2_000_000n, 2));
    expect(e.used).toMatchObject({ amount: "4.00" });
    expect(e.limits[0]!.reference).toMatchObject({ agreesWithUsed: false });
  });
  it("a PAY citing an entry that is not a counted PAY_AUTHORIZED before it counts in full", () => {
    expect(of(4_000_000n, entry("PAY", 2_000_000n, 1), entry("PAY", 2_000_000n, 2, 1)).used).toMatchObject({ amount: "4.00" });
    expect(of(4_000_000n, entry("PAY", 2_000_000n, 1, 2), entry("PAY_AUTHORIZED", 2_000_000n, 2)).used).toMatchObject({ amount: "4.00" });
  });
});

describe("money that went back to the account: NablaZ's test account, 2.00 set aside, 0.01 paid, 1.99 returned", () => {
  // The account's own entries (test/fixtures/test-account-read.json) and grantOf read on Arbitrum One: allowances[0].spent
  // is 2000000 at block 521815868 and 10000 at 521815869, the block of the VAULT_SWEPT entry, after the grant's expiry.
  const TEST = testRead.subject.toLowerCase();
  const TIMES: Record<string, bigint> = { "518233895": 1_792_958_311n, "521815869": 1_793_975_410n };
  const rows = testRead.facts.filter((f) => f.source === "nablaz:record" && f.cite.block in TIMES).map((f) => {
    const t = f.terms as unknown as Record<string, string>;
    return { chainId: 42161, blockNumber: BigInt(f.cite.block), blockTimestamp: TIMES[f.cite.block]!, txHash: f.cite.tx, logIndex: f.cite.logIndex, subject: TEST, writer: t.writer, kindName: t.kindName, writerAuth: t.writerAuth, counterparty: t.counterparty, counterpartyAuth: t.counterpartyAuth, policyHash: t.policyHash, asset: t.asset, amount: BigInt(t.amount!), authorityIgnored: false };
  });
  const at = (block: bigint, spent: bigint, records = rows) =>
    nablaGrantExposure({
      chainId: 42161,
      account: TEST as Address,
      grantId: rows[0]!.writerAuth as Hex,
      setBy: null,
      token: USDC,
      grant: { expiry: 1_793_491_200n, revoked: false, killed: false, policyHash: rows[0]!.policyHash as Hex, allowances: [{ allowance: { tokenAddress: USDC, periodAmount: 2_000_000n, periodDuration: 0, startTime: 1_792_800_000n, perTx: 1_000_000n, secondWindow: { periodAmount: 0n, periodDuration: 0 } }, spent, secondSpent: spent, remaining: 2_000_000n - spent }] },
      from: FROM,
      records,
      asOf: { block, time: 1_793_975_410n },
    });

  it("before the return: used 2.00, as the contract counts it", () => {
    const e = at(521_815_868n, 2_000_000n);
    expect(e.used).toMatchObject({ amount: "2.00" });
    expect(e.used).not.toHaveProperty("returned");
    expect(e.limits[0]!.reference).toMatchObject({ agreesWithUsed: true });
  });
  it("after it: used 0.01, as the contract counts it, though the money went back after the grant's end; both entries are cited", () => {
    const e = at(521_815_869n, 10_000n);
    expect(e.used).toMatchObject({ units: "10000", amount: "0.01", uses: [{ amount: "2.00", cite: { block: "518233895" } }], returned: [{ amount: "1.99", source: "record entry VAULT_SWEPT", cite: { block: "521815869", logIndex: 30 } }] });
    expect(e.limits[0]!.reference).toMatchObject({ used: { units: "10000" }, agreesWithUsed: true });
    expect(e.remaining).toMatchObject({ units: "0", basis: REMAINING_ENDED });
  });
  it("the entry that returns the money names no permission, or another: used can't be determined, with the reason and no figure", () => {
    for (const writerAuth of [`0x${"00".repeat(32)}`, GID]) {
      const e = at(521_815_869n, 10_000n, rows.map((r) => (r.kindName === "VAULT_SWEPT" ? { ...r, writerAuth } : r)));
      expect(e.used).toMatchObject({ status: "not determinable", reason: expect.stringMatching(/does not name this permission/) });
      expect(e.used).not.toHaveProperty("amount");
      expect(e.used).not.toHaveProperty("units");
    }
  });
  it("our sum and the contract's count still differ after the return: used can't be determined, never a figure the contract contradicts", () => {
    const e = at(521_815_869n, 500_000n);
    expect(e.used).toMatchObject({ status: "not determinable", reason: expect.stringMatching(/contract's own count/) });
    expect(e.used).not.toHaveProperty("amount");
  });
});

describe("money that went back, on grants still active", () => {
  const VAULT = `0x${"7a".repeat(20)}`;
  const aside = (amount: bigint, time: bigint, n: number, o = {}) => ({ ...use(amount, time, n, "PAY_AUTHORIZED"), counterpartyAuth: `0x${"00".repeat(12)}${VAULT.slice(2)}`, ...o });
  const back = (amount: bigint, time: bigint, n: number, o = {}) => ({ ...use(amount, time, n, "VAULT_SWEPT"), policyHash: `0x${"00".repeat(32)}`, counterparty: VAULT, ...o });
  const asOf = { block: 700_000_000n, time: S + 3n * DAY + DAY / 2n };
  const daily = (spent: bigint, ...rows: ReturnType<typeof use>[]) => synth(synthetic({ periodDuration: 86400, spent }), rows, asOf);

  it("one window: what came back can be used again", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 500_000n }), [aside(2_000_000n, S + 60n, 1), back(1_500_000n, S + 120n, 2)], asOf);
    expect(e.used).toMatchObject({ amount: "0.50" });
    expect(e.remaining).toMatchObject({ amount: "9.50" });
  });
  it("each return empties the vault, so it is taken from what was set aside since the one before", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 3_000_000n }), [aside(2_000_000n, S + 60n, 1), back(1_000_000n, S + 120n, 2), aside(4_000_000n, S + 180n, 3), back(2_000_000n, S + 240n, 4)], asOf);
    expect(e.used).toMatchObject({ amount: "3.00" });
    expect((e.used as any).returned).toHaveLength(2);
  });
  it("a daily limit: a return of today's money counts today; of another day's, not", () => {
    const today = S + 3n * DAY;
    expect(daily(500_000n, aside(2_000_000n, today + 60n, 1), back(1_500_000n, today + 120n, 2)).used).toMatchObject({ amount: "0.50" });
    const old = daily(1_000_000n, aside(2_000_000n, S + 60n, 1), back(1_500_000n, S + 120n, 2), use(1_000_000n, today + 60n, 3));
    expect(old.used).toMatchObject({ amount: "1.00" });
    expect(old.used).not.toHaveProperty("returned");
  });
  it("a return that may be of today's money or an earlier day's: used and remaining can't be determined", () => {
    const e = daily(1_000_000n, aside(2_000_000n, S + 60n, 1), aside(2_000_000n, S + 3n * DAY + 60n, 2), back(1_000_000n, S + 3n * DAY + 120n, 3));
    expect(e.used).toMatchObject({ status: "not determinable" });
    expect(e.remaining).toMatchObject({ status: "not determinable", reason: expect.any(String) });
    expect(e.remaining).not.toHaveProperty("units");
    const g = (exposure(true, [{ grantId: GID, token: USDC, facts: e, vault: null, vaultBalance: 5n }], asOf.block).result as any).grants[0];
    expect(g.exposure).toBeNull();
  });
  it("more came back than was set aside: used can't be determined", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 0n }), [aside(2_000_000n, S + 60n, 1), back(3_000_000n, S + 120n, 2)], asOf);
    expect(e.used).toMatchObject({ status: "not determinable" });
  });
  it("another token's or another account's return changes nothing", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 2_000_000n }), [aside(2_000_000n, S + 60n, 1), back(1_000_000n, S + 120n, 2, { asset: VAULT }), back(1_000_000n, S + 180n, 3, { writer: VAULT })], asOf);
    expect(e.used).toMatchObject({ amount: "2.00" });
  });
});

describe("a revoked grant", () => {
  const T = S + 2n * DAY;
  const rows = [use(4_000_000n, S + 3600n, 1), row({ kindName: "GRANT_REVOKED", block: "600000009", time: String(T), tx: `0x${"09".padStart(64, "0")}`, logIndex: 9, writerAuth: GID, policyHash: PH })];
  const asOf = { block: 700_000_000n, time: S + 5n * DAY };
  it("status revoked at its GRANT_REVOKED entry's time, cited; remaining 0; used in its life up to the revocation", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 4_000_000n, revoked: true }), rows, asOf);
    expect(e.status).toMatchObject({ state: "revoked", at: { time: String(T) }, how: "revoked (GRANT_REVOKED)", from: { block: "600000009", logIndex: 9 } });
    expect(e.used).toMatchObject({ amount: "4.00", window: { kind: "whole life (ended)", to: { time: String(T) } } });
    expect(e.remaining).toMatchObject({ units: "0", basis: REMAINING_ENDED, asOf: { block: "700000000" } });
  });
  it("revoked with no GRANT_REVOKED indexed: the time is not read, and says why", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 4_000_000n, revoked: true }), rows.slice(0, 1), asOf);
    expect(e.status).toMatchObject({ state: "revoked", at: { time: null, utc: null }, atReason: expect.stringContaining("not read") });
    expect(e.remaining).toMatchObject({ units: "0" });
  });
  it("expired before it was revoked: expired at its expiry", () => {
    const e = synth(synthetic({ periodDuration: 0, spent: 4_000_000n, revoked: true, expiry: S + DAY }), rows, asOf);
    expect(e.status).toMatchObject({ state: "expired", at: { time: String(S + DAY) } });
  });
});

describe("the same three facts for a non-payment permission (a coding agent's merges per day)", () => {
  it("count measure: used 2 of 5 merges today, remaining 3 as of the time", () => {
    const D = 1_797_000_000n;
    const merge = (t: bigint, n: number) => ({ quantity: 1n, time: t, cite: { chainId: 42161, block: String(n), tx: `0x${String(n).padStart(64, "0")}` as Hex, logIndex: 0 }, source: "record entry ACTION_STATEMENT" });
    const e = permissionExposure({
      permission: { kind: "merge-permission", id: "repo-x/merges", setBy: null },
      measure: { unit: "count", of: "merge" },
      limits: [{ field: "mergesPerDay", cap: 5n, periodSeconds: 86_400n, start: D }],
      end: null,
      status: { state: "active", basis: "not revoked; no end stated" },
      uses: [merge(D + 100n, 1), merge(D + 86_400n + 10n, 2), merge(D + 86_400n + 20n, 3)],
      asOf: { block: 10n, time: D + 86_400n + 3600n },
    });
    expect(e.measure).toEqual({ unit: "count", of: "merge" });
    expect(e.used).toMatchObject({ count: "2", of: "merge" });
    expect(e.remaining).toMatchObject({ count: "3", basis: REMAINING_PERIODIC, asOf: { block: "10" } });
  });
});
