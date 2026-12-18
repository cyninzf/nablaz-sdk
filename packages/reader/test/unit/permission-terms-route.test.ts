// S257 P4: permissionTerms through the reader's own app (src/api/index.ts, test/unit/read-route-harness.ts) on GET /read
// and the tx door, on the live rows of test/fixtures/s257-permission-terms.json. The fake provider answers as Arbitrum
// did on Dec 18: dependencies() names the agent account's mandate (CAM V5's address and code), grantOf at each entry's
// block and at the read block, disabledDelegations false. MCP read_subject relays GET /read's body byte for byte
// (packages/mcp), so it carries the same terms.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import { getAddress, type Hex } from "viem";
import fx from "../fixtures/s257-permission-terms.json";
import * as s from "../../ponder.schema.ts";
import { CHAINS } from "../../src/chains.ts";
import { SCHEMA, recordRow } from "./search-db";
import { harness, provider, statusFetch } from "./read-route-harness";

const READ = Number(fx.readBlock.number);
const READ_TIME = Number(fx.readBlock.time);
const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const AG = fx.grants.dec4.subject;

let app: { request: (url: string) => Response | Promise<Response> };
const saved = { tx: process.env.NABLAZ_TX, end: process.env.READER_END_BLOCK };
const get = async (path: string) => {
  const r = await app.request(`http://localhost${path}`);
  expect(r.status, path).toBe(200);
  return (await r.json()) as { facts: { source: string; label: string; terms: Record<string, any>; cite: { tx: string } }[] };
};
const grantOfAnswer = (args: readonly unknown[] | undefined, block: bigint | undefined) => {
  const g = Object.values(fx.grants).find((x) => x.grantId.toLowerCase() === String(args?.[1]).toLowerCase());
  if (!g) return undefined;
  return block === BigInt(READ) && "atRead" in g ? g.atRead : g.atEntry;
};

beforeAll(async () => {
  process.env.NABLAZ_TX = "on";
  process.env.READER_END_BLOCK = String(READ);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(READ, READ_TIME));
  app = (await import("../../src/api/index.ts")).default;
  provider.codes.set(ARB.nabla.ConsumerAIMandateV4!.toLowerCase(), "0x6004");
  provider.codes.set(ARB.nabla.ConsumerAIMandateV5!.toLowerCase(), "0x6005");
  provider.mandate = getAddress(fx.mandate);
  provider.blockTime = BigInt(READ_TIME);
  provider.answer = ({ functionName, args, blockNumber }) =>
    functionName === "grantOf" ? grantOfAnswer(args, blockNumber) : functionName === "disabledDelegations" ? false : undefined;

  const t = harness.t!;
  for (const k of ["dec4", "dec12"] as const) {
    const g = fx.grants[k];
    await t.db.insert(s.recordEntries).values(
      recordRow({ chainId: 42161, block: BigInt(g.block), ts: 1_797_000_000n, tx: g.tx as Hex, log: g.logIndex } as never, {
        subject: AG.toLowerCase(),
        writer: AG.toLowerCase(),
        kindName: "GRANT_SET",
        kind: "0xc3614105222c21f89722bcfd686df1b0f5e6e8dc0a5b015244577d91e7a4e897",
        writerAuth: g.grantId,
        counterparty: "0x0000000000000000000000000000000000000000",
        policyHash: g.policyHash,
        policyVersion: 1n,
        asset: "0x0000000000000000000000000000000000000000",
        amount: 0n,
        seq: BigInt(g.seq),
      }) as never,
    );
  }
  const ev = (p: { chainId: number; block: string; time: string; tx: string; logIndex: number }) => ({ chainId: p.chainId, blockNumber: BigInt(p.block), blockTimestamp: BigInt(p.time), txHash: p.tx, logIndex: p.logIndex, reproduce: "x", reproduceGetLogs: "x" });
  const sp = fx.spm;
  await t.db.insert(s.externalPermissions).values({ id: `8453-spm-${sp.permissionId}`, ...ev(sp), source: "spm", subject: sp.subject, grantee: sp.grantee, permissionId: sp.permissionId, shape: "a", label: "(a) allowance, per period", terms: sp.terms, status: "approved", firstSeen: "approval", useCount: 1 } as never);
  for (const d of [fx.dmPolygon, fx.dmBase])
    await t.db.insert(s.externalPermissions).values({ id: `${d.chainId}-dm-${d.permissionId}`, ...ev(d), source: "delegation_manager", subject: d.subject, grantee: d.grantee, permissionId: d.permissionId, shape: d.shape, label: d.label, terms: d.terms, status: "observed-by-use-only", firstSeen: "redemption", useCount: 1 } as never);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  Object.assign(provider, { answer: null, blockTime: null, mandate: null });
  for (const [k, v] of [["NABLAZ_TX", saved.tx], ["READER_END_BLOCK", saved.end]] as const) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

describe("GET /read and the tx door serve a permission's real terms", () => {
  it("tx 0x0ee06553…62c5 (the Dec 4 permission): a 25 USDC cap, expiry 2026-12-11T20:02:15Z, not in force at the read block", async () => {
    const b = await get(`/read/42161/tx/${fx.grants.dec4.tx}`);
    const f = b.facts.find((x) => x.terms.kindName === "GRANT_SET")!;
    expect(f.terms.amount).toBe("0");
    const p = f.terms.permissionTerms;
    expect(p.spendCap).toMatchObject({ status: "read", values: [{ amount: "25.00", symbol: "USDC" }], from: { contract: getAddress(fx.mandate), block: fx.grants.dec4.block } });
    expect(p.perPayment.values[0].amount).toBe("25.00");
    expect(p.expiry).toMatchObject({ value: "1797019335", utc: "2026-12-11T20:02:15Z", activeAtReadBlock: false, readBlock: { number: String(READ), timeUtc: "2026-12-18T01:10:45Z" } });
  });

  it("GET /read of NablaZ's own agent account: the Dec 4 grant's 25 USDC cap and the Dec 12 grant's own, 1.00 USDC, in force", async () => {
    const b = await get(`/read/42161/${AG}`);
    const byTx = new Map(b.facts.filter((x) => x.terms.kindName === "GRANT_SET").map((x) => [x.cite.tx, x.terms.permissionTerms]));
    expect(byTx.get(fx.grants.dec4.tx).spendCap.values[0].amount).toBe("25.00");
    expect(byTx.get(fx.grants.dec12.tx).spendCap.values[0].amount).toBe("1.00");
    expect(byTx.get(fx.grants.dec12.tx).expiry).toMatchObject({ utc: "2027-01-11T20:49:01Z", activeAtReadBlock: true });
  });

  it("today's Base spend permission, Polygon delegation and Base delegation, each with its terms or the reason they are not read", async () => {
    const spm = (await get(`/read/8453/tx/${fx.spm.tx}`)).facts.find((x) => x.source === "coinbase:spend_permission")!;
    expect(spm.terms.permissionTerms.spendCap.values[0]).toMatchObject({ amount: "29.99", per: "period" });
    expect(spm.terms.permissionTerms.expiry).toMatchObject({ utc: "2026-12-18T02:25:25Z" });
    const poly = (await get(`/read/137/tx/${fx.dmPolygon.tx}`)).facts.find((x) => x.source === "metamask:delegation")!;
    expect(poly.terms.permissionTerms.perPayment.values.map((v: any) => v.units)).toEqual(["31810000", "11646"]);
    expect(poly.terms.permissionTerms.expiry).toMatchObject({ utc: "2026-12-18T01:41:46Z", activeAtReadBlock: true });
    const base = (await get(`/read/8453/tx/${fx.dmBase.tx}`)).facts.find((x) => x.source === "metamask:delegation")!;
    expect(base.label).toBe("(d) no limit on amount or call");
    expect(base.terms.permissionTerms.spendCap).toMatchObject({ status: "not read" });
    expect(base.terms.permissionTerms.spendCap.reason).toContain("pins call bytes");
  });

  it("a chain read that fails leaves the answer whole: the grant's terms are not read, with the reason, never 0", async () => {
    const answer = provider.answer;
    provider.answer = () => undefined;
    try {
      const f = (await get(`/read/42161/tx/${fx.grants.dec4.tx}`)).facts.find((x) => x.terms.kindName === "GRANT_SET")!;
      expect(f.terms.permissionTerms.spendCap.status).toBe("not read");
      expect(f.terms.permissionTerms.spendCap.reason).toContain("grantOf(");
      expect(f.terms.permissionTerms.expiry.activeAtReadBlock).toBeNull();
    } finally {
      provider.answer = answer;
    }
  });
});
