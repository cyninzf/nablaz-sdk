// S261: the exposure block on GET /read through the reader's own app (src/api/index.ts, test/unit/read-route-harness.ts),
// for NablaZ's own agent account on the live rows (test/fixtures/s257-permission-terms.json: grantOf at the read block;
// test/fixtures/s261-permission-exposure.json: the PAY citing each grant). MCP read_subject relays GET /read's body
// byte for byte (packages/mcp), so it serves the same block.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import { getAddress, type Hex } from "viem";
import fx from "../fixtures/s257-permission-terms.json";
import ux from "../fixtures/s261-permission-exposure.json";
import * as s from "../../ponder.schema.ts";
import { CHAINS } from "../../src/chains.ts";
import { SCHEMA, recordRow } from "./search-db";
import { harness, provider, statusFetch } from "./read-route-harness";

const READ = Number(fx.readBlock.number);
const READ_TIME = Number(fx.readBlock.time);
const ARB = Object.values(CHAINS).find((c) => c.chainId === 42161)!;
const AG = fx.grants.dec4.subject;
const GRANT_SET = "0xc3614105222c21f89722bcfd686df1b0f5e6e8dc0a5b015244577d91e7a4e897";
const PAY = "0x8b21758feaef617b6cd3aee4f30364f0287b0431b340f76fb21150ccbd700c66";

let app: { request: (url: string) => Response | Promise<Response> };
const saved = { end: process.env.READER_END_BLOCK };
const grantOfAnswer = (args: readonly unknown[] | undefined, block: bigint | undefined) => {
  const g = Object.values(fx.grants).find((x) => x.grantId.toLowerCase() === String(args?.[1]).toLowerCase());
  if (!g) return undefined;
  return block === BigInt(READ) && "atRead" in g ? g.atRead : g.atEntry;
};

beforeAll(async () => {
  process.env.READER_END_BLOCK = String(READ);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(READ, READ_TIME));
  app = (await import("../../src/api/index.ts")).default;
  provider.codes.set(ARB.nabla.ConsumerAIMandateV4!.toLowerCase(), "0x6004");
  provider.codes.set(ARB.nabla.ConsumerAIMandateV5!.toLowerCase(), "0x6005");
  provider.mandate = getAddress(fx.mandate);
  provider.blockTime = BigInt(READ_TIME);
  provider.answer = ({ functionName, args, blockNumber }) => (functionName === "grantOf" ? grantOfAnswer(args, blockNumber) : undefined);

  const t = harness.t!;
  const ag = AG.toLowerCase();
  const ev = (block: string, ts: string, tx: string, log: number) => ({ chainId: 42161, block: BigInt(block), ts: BigInt(ts), tx: tx as Hex, log });
  await t.db.insert(s.accounts).values({ id: `42161-${ag}`, chainId: 42161, blockNumber: 1n, blockTimestamp: 1n, txHash: `0x${"00".repeat(32)}`, logIndex: 0, reproduce: "x", reproduceGetLogs: "x", account: ag, accountId: `0x${"00".repeat(32)}`, owner: ag, viaFactory: true, viaRegistry: false } as never);
  for (const k of ["dec4", "dec12"] as const) {
    const g = fx.grants[k];
    const e = ev(g.block, ux.grantSetTimes[k], g.tx, g.logIndex);
    await t.db.insert(s.recordEntries).values(
      recordRow(e as never, { subject: ag, writer: ag, kindName: "GRANT_SET", kind: GRANT_SET, writerAuth: g.grantId, counterparty: "0x0000000000000000000000000000000000000000", policyHash: g.policyHash, policyVersion: 1n, asset: "0x0000000000000000000000000000000000000000", amount: 0n, seq: BigInt(g.seq) }) as never,
    );
    await t.db.insert(s.grants).values({ id: `42161-${ag}-${g.grantId.toLowerCase()}`, chainId: 42161, blockNumber: BigInt(g.block), blockTimestamp: BigInt(ux.grantSetTimes[k]), txHash: g.tx, logIndex: g.logIndex, reproduce: "x", reproduceGetLogs: "x", subject: ag, grantId: g.grantId, grantee: "0x0000000000000000000000000000000000000000", agentId: 1650n, granteeKey: g.atEntry.granteeKey, policyHash: g.policyHash, policyVersion: 1n } as never);
    const u = ux.uses[k];
    await t.db.insert(s.recordEntries).values(
      recordRow(ev(u.block, u.time, u.tx, u.logIndex) as never, { subject: ag, writer: ag, kindName: "PAY", kind: PAY, writerAuth: u.writerAuth, counterparty: u.counterparty, policyHash: u.policyHash, policyVersion: 1n, asset: u.asset, amount: BigInt(u.amount), seq: BigInt(u.seq) }) as never,
    );
  }
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  Object.assign(provider, { answer: null, blockTime: null, mandate: null });
  if (saved.end === undefined) delete process.env.READER_END_BLOCK;
  else process.env.READER_END_BLOCK = saved.end;
});

describe("GET /read: the exposure block states used, status and remaining per grant", () => {
  it("the Dec 4 grant: used 11.81, expired 2026-12-11T20:02:15Z, remaining 0 as of the read block; the Dec 12 grant active, 0.99 remaining", async () => {
    const r = await app.request(`http://localhost/read/42161/${AG}`);
    const body = (await r.json()) as any;
    expect(r.status, JSON.stringify(body).slice(0, 2000)).toBe(200);
    expect(body.exposure, JSON.stringify(body.notes)).toMatchObject({ computable: true, asOfBlock: String(READ) });
    const by = new Map(body.exposure.grants.map((g: any) => [g.grantId.toLowerCase(), g]));
    const d4 = by.get(fx.grants.dec4.grantId.toLowerCase()) as any;
    expect(Object.keys(d4)).toEqual(["grantId", "token", "permission", "status", "used", "remaining", "limits", "vault", "vaultBalance", "exposure"]);
    expect(d4.permission).toEqual({ kind: "nablaz-grant", id: fx.grants.dec4.grantId, setBy: { chainId: 42161, block: fx.grants.dec4.block, tx: fx.grants.dec4.tx, logIndex: fx.grants.dec4.logIndex } });
    expect(d4.used).toMatchObject({ amount: "11.81", uses: [{ cite: { tx: ux.uses.dec4.tx, logIndex: ux.uses.dec4.logIndex } }] });
    expect(d4.status).toMatchObject({ state: "expired", at: { utc: "2026-12-11T20:02:15Z" }, from: { contract: getAddress(fx.mandate), block: String(READ) } });
    expect(d4.status.from.reproduce).toContain(`--block ${READ}`);
    expect(d4.remaining).toMatchObject({ units: "0", amount: "0.00", asOf: { block: String(READ), timeUtc: "2026-12-18T01:10:45Z" } });
    expect(d4.exposure).toBe("0");
    expect(JSON.stringify(body.exposure)).not.toContain("13.19");
    const d12 = by.get(fx.grants.dec12.grantId.toLowerCase()) as any;
    expect(d12.status).toMatchObject({ state: "active" });
    expect(d12.used).toMatchObject({ amount: "0.01" });
    expect(d12.remaining).toMatchObject({ units: "990000", amount: "0.99", asOf: { block: String(READ) } });
  });
});
