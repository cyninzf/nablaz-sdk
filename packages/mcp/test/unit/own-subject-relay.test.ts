// read_subject relays the reader's subject read byte for byte, so the reader's ownSubject label (a label NablaZ states
// about an account it operates; packages/reader/src/api/own-subject.ts) reaches the caller unchanged.

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { READER_READY_PATH, READ_TOOL, readServer } from "../../src/server.ts";

const AGENT = "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0";
const BODY = `{"subject":"${AGENT}","ownSubject":{"label":"NablaZ's own agent account","statedBy":"NablaZ","note":"A label NablaZ states about an account it operates itself. It is not a fact read from the record, and it changes no fact, label, order or count."},"chainId":42161,"asOfBlock":"7","facts":[],"notes":[]}`;

let stub: Server;
let base: string;
beforeAll(async () => {
  stub = createServer((req, res) => {
    if (req.url === READER_READY_PATH) return res.writeHead(200).end("");
    res.writeHead(200, { "content-type": "application/json" }).end(BODY);
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => stub.close(() => r())));

it("read_subject returns the reader's ownSubject field unchanged", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await readServer({ readerUrl: base }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const r = await client.callTool({ name: READ_TOOL, arguments: { chainId: 42161, address: AGENT } });
  expect(r.isError).toBeFalsy();
  expect((r.content as { text: string }[]).map((c) => c.text)).toEqual(["chain 42161, as of block 7", BODY]);
});
