// GET /read/:chainId/tx/:txHash on the reader's own app (src/api/index.ts) over PGlite: a record entry whose subject is a
// NablaRecordV3 key or set id (32 bytes) names it, so the fact links to the page GET /read serves; a listed one carries
// ownSubject; a fact about an address is as before, with no subjectForm. No 32-byte subject is on the served list, so
// the own-subject module is given one more row here, a fixture; everything else is the real route.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());
vi.mock("../../src/api/own-subject", async (original) => {
  const m = await original<typeof import("../../src/api/own-subject")>();
  const index = m.ownSubjectIndex([...m.OWN_SUBJECTS, { chainId: 42161, subject: `0x${"5a".repeat(32)}`, label: "a set fixture" }]);
  return {
    ...m,
    withOwnParties: (chainId: number, facts: { terms: Record<string, unknown>; subject?: string | null }[], page?: string) => m.withOwnParties(chainId, facts, page, index),
  };
});

import { OWN_SUBJECT_NOTE } from "../../src/api/own-subject";
import { SCHEMA, addr, hash, insert, recordRow, vaultPaymentRow } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";

const ARB = 42161;
const AS_OF = 600_000_000;
const SET = `0x${"5a".repeat(32)}`; // listed, by the fixture above
const OTHER_SET = `0x${"6b".repeat(32)}`;
const ACCOUNT = addr(0x0e7);
const TX = hash(0x7171);
type Row = Record<string, any>;

let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const ENV = { NABLAZ_TX: "on", READER_END_BLOCK: String(AS_OF) };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
const get = async (path: string): Promise<Row> => {
  const r = await app.request(`http://localhost${path}`);
  expect(r.status, path).toBe(200);
  return (await r.json()) as Row;
};
/** The door's answer whole and paged: the same facts either way. */
const PATHS = [`/read/${ARB}/tx/${TX}`, `/read/${ARB}/tx/${TX}?limit=10`];
const at = (b: Row, logIndex: number): Row => b.facts.find((f: Row) => f.cite.logIndex === logIndex);

beforeAll(async () => {
  Object.assign(process.env, ENV);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  const ev = (log: number) => ({ chainId: ARB, block: 1000n, ts: 1_780_000_000n, tx: TX, log });
  await insert(harness.t!, "record_entries", [
    recordRow(ev(1), { subject: SET, writer: addr(9) }),
    recordRow(ev(2), { subject: OTHER_SET, writer: addr(9) }),
    recordRow(ev(3), { subject: ACCOUNT, writer: addr(9) }),
  ]);
  await insert(harness.t!, "vault_payments", [vaultPaymentRow(ev(4), { account: ACCOUNT })]);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

describe("GET /read/:chainId/tx/:txHash, a key or set subject", () => {
  it("names the subject, its column and its form, whole and paged, and links to the page GET /read serves", async () => {
    for (const path of PATHS) {
      const b = await get(path);
      expect(b.facts.length).toBe(4);
      for (const [n, id] of [[1, SET], [2, OTHER_SET]] as const) {
        const { subject, subjectField, subjectForm } = at(b, n);
        expect({ subject, subjectField, subjectForm }).toEqual({ subject: id, subjectField: "subject", subjectForm: "key-or-set" });
        expect(at(b, n)).not.toHaveProperty("subjectReason");
        const page = await get(`/read/${ARB}/${subject}`);
        expect([page.subject, page.subjectForm]).toEqual([id, "key-or-set"]);
        expect(page.facts.map((f: Row) => f.cite)).toEqual([at(b, n).cite]);
      }
    }
  });

  it("a listed one carries ownSubject; another does not", async () => {
    for (const path of PATHS) {
      const b = await get(path);
      expect(at(b, 1).ownSubject).toEqual({ label: "a set fixture", statedBy: "NablaZ", note: OWN_SUBJECT_NOTE });
      for (const n of [2, 3, 4]) expect(at(b, n)).not.toHaveProperty("ownSubject");
    }
  });

  it("a fact about an address is GET /read's fact, then subject and subjectField, and nothing else", async () => {
    const page = await get(`/read/${ARB}/${ACCOUNT}`);
    for (const path of PATHS) {
      const b = await get(path);
      for (const [n, field] of [[3, "subject"], [4, "account"]] as const) {
        const { timestampUtc, ...fact } = at(page, n);
        expect(JSON.stringify(at(b, n))).toBe(JSON.stringify({ ...fact, subject: ACCOUNT, subjectField: field, timestampUtc }));
      }
    }
  });
});
