// The 32-byte form of the subject read (src/api/index.ts, a key or set subject) serves ownSubject for a listed id: the
// one on the served list, and one more row the module is given here, a fixture; everything else is the real route.

import { afterAll, beforeAll, expect, it, vi } from "vitest";

const KEY = `0x${"5a".repeat(32)}`;
const REHEARSAL = "0xf979fc4ee9063958d3aa72e5a6406164fedeb8060e3f810dd4aaf68671d4f83e"; // on the served list
vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());
vi.mock("../../src/api/own-subject", async (original) => {
  const m = await original<typeof import("../../src/api/own-subject")>();
  const index = m.ownSubjectIndex([...m.OWN_SUBJECTS, { chainId: 42161, subject: `0x${"5a".repeat(32)}`, label: "a key fixture" }]);
  return { ...m, withOwnSubject: (chainId: number, body: { subject: string }) => m.withOwnSubject(chainId, body, index) };
});

import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { SCHEMA, addr, insert, hash, recordRow } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";

const AS_OF = 600_000_000;
let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const saved = process.env.READER_END_BLOCK;

beforeAll(async () => {
  process.env.READER_END_BLOCK = String(AS_OF);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  for (const [n, subject] of [[1, KEY], [2, `0x${"6b".repeat(32)}`], [3, REHEARSAL]] as const)
    await insert(harness.t!, "record_entries", [recordRow({ chainId: 42161, block: BigInt(1000 + n), ts: 1_780_000_000n, tx: hash(n), log: n }, { subject, writer: addr(9) })]);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  if (saved === undefined) delete process.env.READER_END_BLOCK;
  else process.env.READER_END_BLOCK = saved;
});

it("a listed key subject's read carries ownSubject right after subject, dated too; another key's does not", async () => {
  for (const init of [undefined, { headers: { [SERVE_HEADER]: SERVE_DATED } }]) {
    const read = async (id: string) => (await (await app.request(`http://localhost/read/42161/${id}`, init)).json()) as Record<string, any>;
    const b = await read(KEY);
    expect(b.facts.length).toBe(1);
    expect(b.ownSubject.label).toBe("a key fixture");
    const keys = Object.keys(b);
    expect(keys[keys.indexOf("subject") + 1]).toBe("ownSubject");
    const other = await read(`0x${"6b".repeat(32)}`);
    expect(other.facts.length).toBe(1);
    expect(other).not.toHaveProperty("ownSubject");
  }
});

it("the served list's 32-byte id: its page carries its label, whole, paged and dated, and its fact is not changed", async () => {
  const read = async (path: string, init?: RequestInit) => (await (await app.request(`http://localhost${path}`, init)).json()) as Record<string, any>;
  for (const b of [await read(`/read/42161/${REHEARSAL}`), await read(`/read/42161/${REHEARSAL}?limit=5`), await read(`/read/42161/${REHEARSAL}`, { headers: { [SERVE_HEADER]: SERVE_DATED } })]) {
    expect(b.subject).toBe(REHEARSAL);
    expect(b.subjectForm).toBe("key-or-set");
    expect(b.ownSubject).toMatchObject({ label: "NablaZ's test account (write rehearsal)", statedBy: "NablaZ" });
    expect(b.facts.length).toBe(1);
    expect(JSON.stringify(b.facts)).not.toMatch(/ownSubject|ownCounterparties/);
  }
});
