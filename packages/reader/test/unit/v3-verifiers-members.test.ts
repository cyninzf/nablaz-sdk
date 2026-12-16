// S251 A2 and A3 (#69 ruling 5): NablaRecordV3's VerifierProposed / VerifierCancelled are indexed, and every signer
// member carries an indexed webPublicKeyId, so a passkey can be looked up in reverse. Runs the real handlers
// (src/index.ts) over the record's own logs (test/fixtures/record-v3/capture.jsonl, ReaderCapture.t.sol).

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { decodeEventLog, encodeEventTopics, type Hex } from "viem";
import { handlers, memoryDb, ponder } from "./handler-harness";
import * as schema from "../../ponder.schema";
import { NablaRecordV3Abi, P256_WEBAUTHN_KEY_TYPE, signerId, webPublicKeyId } from "../../src/record-v3";

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

type CapLog = { step: number; name: string; logIndex: number; address: Hex; topics: Hex[]; data: Hex };
const lines = readFileSync(new URL("../fixtures/record-v3/capture.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const meta = lines.find((l) => l.meta).meta as Record<string, Hex>;
const logs = (lines.filter((l) => !l.meta) as CapLog[]).filter((l) => l.address.toLowerCase() === meta.v3!.toLowerCase());

async function run(selected: CapLog[]) {
  const { db, rows } = memoryDb();
  const context = { chain: { id: 42161 }, db, client: {} };
  for (const l of selected) {
    let d;
    try {
      d = decodeEventLog({ abi: NablaRecordV3Abi, topics: l.topics as [Hex, ...Hex[]], data: l.data, strict: true });
    } catch {
      continue; // governance the reader does not decode (ownership, gate)
    }
    const h = handlers.get(`NablaRecordV3:${d.eventName}`);
    if (!h) continue;
    await h({ event: { args: d.args, log: { address: l.address, topics: l.topics, logIndex: l.logIndex }, block: { number: BigInt(1000 + l.step), timestamp: 1_800_000_000n + BigInt(l.step) }, transaction: { hash: `0x${String(l.step).padStart(64, "0")}` } }, context });
  }
  return rows;
}

beforeAll(async () => {
  await import("../../src/index");
});

describe("S251 A2: verifier proposals and cancellations are indexed", () => {
  it("the record's own VerifierProposed (step 1) is stored with its eta; VerifierAdded still lands in record_verifiers", async () => {
    const rows = await run(logs.filter((l) => l.step === 1));
    const [p] = rows(schema.recordVerifierProposals);
    expect(p).toMatchObject({ event: "PROPOSED", keyType: P256_WEBAUTHN_KEY_TYPE, keyLength: 64, eta: 0x6b4c750cn, logIndex: 0 });
    expect(rows(schema.recordVerifiers)).toHaveLength(1);
  });

  it("a VerifierCancelled is stored as its own row (no keyLength, codehash or eta)", async () => {
    const proposed = logs.find((l) => l.step === 1 && l.logIndex === 0)!;
    const verifier = `0x${proposed.topics[1]!.slice(26)}` as Hex;
    const cancelled: CapLog = {
      ...proposed,
      step: 2,
      logIndex: 0,
      topics: encodeEventTopics({ abi: NablaRecordV3Abi, eventName: "VerifierCancelled", args: { verifier, keyType: P256_WEBAUTHN_KEY_TYPE } }) as Hex[],
      data: "0x",
    };
    const rows = await run([proposed, cancelled]);
    expect(rows(schema.recordVerifierProposals).map((r) => [r.event, r.verifier.toLowerCase(), r.keyLength, r.eta])).toEqual([
      ["PROPOSED", verifier.toLowerCase(), 64, 0x6b4c750cn],
      ["CANCELLED", verifier.toLowerCase(), null, null],
    ]);
  });
});

describe("S251 A3: signer members, with an indexed webPublicKeyId", () => {
  it("one row per member of each genesis and set change; a P-256/WebAuthn key member carries its webPublicKeyId", async () => {
    const rows = await run(logs);
    const members = rows(schema.signerMembers);
    const signerRows = rows(schema.subjectSigners);
    expect(members).toHaveLength(signerRows.reduce((n, r) => n + r.members.length, 0));
    for (const m of members) {
      expect(m.signerId).toBe(signerId(m.member).toLowerCase());
      if (m.verifier === null) expect(m.webPublicKeyId).toBeNull();
      else expect(m.webPublicKeyId).toBe(webPublicKeyId(m.member)!.toLowerCase());
    }
    expect(members.some((m) => m.webPublicKeyId !== null)).toBe(true);
    expect(members.some((m) => m.verifier === null)).toBe(true); // the business set's address member
  });

  it("reverse lookup: a passkey's webPublicKeyId names every subject it signs for (the passkey subject and the business set)", async () => {
    const rows = await run(logs);
    const passkeyGenesis = rows(schema.subjectSigners).find((r) => r.subject === meta.passkeySubject!.toLowerCase() && r.event === "GENESIS")!;
    const key = webPublicKeyId(passkeyGenesis.members[0]!)!.toLowerCase();
    const subjects = [...new Set(rows(schema.signerMembers).filter((m) => m.webPublicKeyId === key).map((m) => m.subject))].sort();
    expect(subjects).toContain(meta.passkeySubject!.toLowerCase());
    expect(subjects.length).toBeGreaterThanOrEqual(2);
  });

  it("a key member whose verifier is not indexed gets no webPublicKeyId", async () => {
    const rows = await run(logs.filter((l) => l.step !== 1)); // no VerifierAdded
    const keyMembers = rows(schema.signerMembers).filter((m) => m.verifier !== null);
    expect(keyMembers.length).toBeGreaterThan(0);
    expect(keyMembers.every((m) => m.webPublicKeyId === null)).toBe(true);
  });

  it("the table is indexed by webPublicKeyId (schema)", () => {
    const src = readFileSync(new URL("../../ponder.schema.ts", import.meta.url), "utf8");
    expect(src).toMatch(/byWebPublicKeyId: index\(\)\.on\(t\.chainId, t\.webPublicKeyId\)/);
  });
});
