// read_subject over the reader's own app (packages/reader/src/api/index.ts, over PGlite with the reader's own test
// harness), not a stub: the label the reader states about an account NablaZ operates (src/api/own-subject.ts there)
// reaches the caller of the tool. A reader that does not serve the label fails this test.

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { READER_READY_PATH, READ_TOOL, readServer } from "../../src/server.ts";

vi.mock("ponder:schema", async () => await import("../../../reader/ponder.schema.ts" as string));
vi.mock("ponder:api", async () => (await import("../../../reader/test/unit/read-route-harness.ts" as string)).ponderApi());

const AGENT = "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0";
const TEST = "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c";
const OTHER = "0x00000000000000000000000000000000000000e7";
const AS_OF = 600_000_000;
const saved = process.env.READER_END_BLOCK;
let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };

beforeAll(async () => {
  process.env.READER_END_BLOCK = String(AS_OF); // a bounded index: no background head reads
  // Typed loosely: the reader's modules are checked by the reader's own typecheck, under Ponder's virtual types.
  const db = await import("../../../reader/test/unit/search-db.ts" as string);
  const h = await import("../../../reader/test/unit/read-route-harness.ts" as string);
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: db.SCHEMA };
  vi.stubGlobal("fetch", h.statusFetch(AS_OF));
  app = (await import("../../../reader/src/api/index.ts" as string)).default;
  await db.insert(h.harness.t, "vault_payments", [
    db.vaultPaymentRow({ chainId: 42161, block: 1000n, ts: 1_780_000_000n, tx: db.hash(1), log: 1 }, { account: AGENT.toLowerCase(), payee: db.addr(6) }),
    db.vaultPaymentRow({ chainId: 42161, block: 1001n, ts: 1_780_000_001n, tx: db.hash(2), log: 1 }, { account: OTHER, payee: TEST.toLowerCase() }),
  ]);
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  if (saved === undefined) delete process.env.READER_END_BLOCK;
  else process.env.READER_END_BLOCK = saved;
});

const readerFetch = (async (url: string | URL | Request, init?: RequestInit) =>
  new URL(String(url)).pathname === READER_READY_PATH ? new Response("") : app.request(String(url), init)) as typeof fetch;

async function read(address: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await readServer({ readerUrl: "http://reader.test", fetch: readerFetch }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const r = await client.callTool({ name: READ_TOOL, arguments: { chainId: 42161, address } });
  expect(r.isError).toBeFalsy();
  const [line, body] = (r.content as { text: string }[]).map((c) => c.text);
  expect(line).toBe(`chain 42161, as of block ${AS_OF}`);
  expect(body).toBe(await (await app.request(`http://reader.test/read/42161/${address}`)).text());
  return JSON.parse(body!) as { subject: string; ownSubject?: { label: string; statedBy: string }; facts: { ownCounterparties?: { field: string; label: string }[] }[] };
}

it("read_subject on an account NablaZ operates returns the reader's ownSubject", async () => {
  const b = await read(AGENT);
  expect(b.facts.length).toBe(1);
  expect(b.ownSubject).toMatchObject({ label: "NablaZ's own agent account", statedBy: "NablaZ" });
});

it("read_subject on another address returns no ownSubject, and the counterparty's label on the fact that names one", async () => {
  const b = await read(OTHER);
  expect(b).not.toHaveProperty("ownSubject");
  expect(b.facts.map((f) => f.ownCounterparties?.map((x) => [x.field, x.label]))).toEqual([[["payee", "NablaZ's test account"]]]);
});
