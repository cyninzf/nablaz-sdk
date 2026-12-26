// The counted match through the API: whole transactions indexed by the real handler (counted-match-harness.ts), stored
// in PGlite, and read back by GET /read/:chainId/tx/:txHash and GET /read/:chainId/:account on the reader's own app.
// For each payment row: its log index, the permission it names, its assignment; for each redemption: its flags.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:registry", async () => ({ ponder: (await import("./handler-harness")).ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import { delegationHash } from "../../src/delegation";
import { SCHEMA, insert } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";
import { A, C, ROUTER, SWAP, USDC, X, delegation, exactExecutionBatchCalls, rd, transfer, transferCall } from "./dm-builders";
import { ARB, BLOCK, TX, redeem, runTx, type Call } from "./counted-match-harness";

type Row = Record<string, any>;
const swap: Call = { target: ROUTER, callData: SWAP };
const fee: Call = { target: USDC, callData: transferCall(X, 5n) };
const AS_OF = Number(BLOCK) + 100;
const ENV = { NABLAZ_TX: "on", READER_END_BLOCK: String(AS_OF) };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
let app: { request: (url: string) => Response | Promise<Response> };
const get = async (path: string): Promise<Row> => {
  const r = await app.request(`http://localhost${path}`);
  expect(r.status, path).toBe(200);
  return (await r.json()) as Row;
};

/** Two transactions: a swap and its one fee; a swap, its one listed fee and a second log like it after the call. */
const NAMED = TX;
const DOUBLED = `0x${"c1".repeat(32)}`;
const p = delegation(A, C, [exactExecutionBatchCalls([swap, fee])]);
const q = delegation(A, C, [exactExecutionBatchCalls([swap, fee])]);

beforeAll(async () => {
  Object.assign(process.env, ENV);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  await import("../../src/external");
  app = (await import("../../src/api/index.ts")).default;
  const rows = [
    await runTx({ logs: [transfer(0, USDC, A, ROUTER, 1_000n), transfer(1, USDC, A, X, 5n), rd(2, A, C, p)], input: redeem([{ context: [p], calls: [swap, fee] }]) }),
    await runTx({ logs: [transfer(0, USDC, A, ROUTER, 1_000n), transfer(1, USDC, A, X, 5n), rd(2, A, C, q), transfer(3, USDC, A, X, 5n)], input: redeem([{ context: [q], calls: [swap, fee] }]) }),
  ];
  // The second transaction's rows under its own hash and block.
  const moved = (r: Row) => ({ ...r, id: r.id.replace(TX, DOUBLED), txHash: DOUBLED, blockNumber: BLOCK + 1n, ...(r.redemptionTx ? { redemptionTx: DOUBLED } : {}) });
  for (const [i, r] of rows.entries()) {
    const own = (x: Row) => (i === 0 ? x : moved(x));
    await insert(harness.t!, "external_payments", r.payments.map(own));
    await insert(harness.t!, "external_redemptions", r.redemptions.map(own));
    await insert(harness.t!, "external_permissions", r.permissions.map((x) => (i === 0 ? x : { ...x, txHash: DOUBLED, blockNumber: BLOCK + 1n })));
  }
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

const payments = (b: Row) =>
  b.facts
    .filter((f: Row) => f.source === "metamask:delegation_payment")
    .map((f: Row) => [f.cite.logIndex, f.terms.permissionId, f.terms.redemptionLogIndex, f.terms.assignment])
    .sort((x: number[], y: number[]) => x[0]! - y[0]!);
const flags = (b: Row) => b.facts.filter((f: Row) => f.source === "metamask:redemption").map((f: Row) => [f.cite.logIndex, f.terms.hadTransfer, f.terms.possiblyMoved]);

describe("the counted match through the API", () => {
  it("[swap, fee]: the fee's own row names the permission, at its own log; the swap's row names none; the redemption moved tokens", async () => {
    const b = await get(`/read/${ARB}/tx/${NAMED}`);
    expect(payments(b)).toEqual([
      [0, null, null, "ambiguous"],
      [1, delegationHash(p), 2, "terms"],
    ]);
    expect(flags(b)).toEqual([[2, true, false]]);
    // The permission is on the row, never on the transaction.
    expect(Object.entries(b).filter(([k]) => k !== "facts" && /permission/i.test(k))).toEqual([]);
  });

  it("a second log like the fee after the call: no row names a permission and the redemption claims nothing", async () => {
    const b = await get(`/read/${ARB}/tx/${DOUBLED}`);
    expect(payments(b)).toEqual([
      [0, null, null, "ambiguous"],
      [1, null, null, "ambiguous"],
    ]);
    expect(flags(b)).toEqual([[2, false, false]]);
  });

  it("the account's page gives the same rows", async () => {
    const b = await get(`/read/${ARB}/${A}`);
    const rows = b.facts.filter((f: Row) => f.source === "metamask:delegation_payment").map((f: Row) => [f.cite.tx, f.cite.logIndex, f.terms.permissionId]);
    expect(rows.filter((r: unknown[]) => r[2] !== null)).toEqual([[NAMED, 1, delegationHash(p)]]);
    expect(rows.length).toBe(4);
  });
});
