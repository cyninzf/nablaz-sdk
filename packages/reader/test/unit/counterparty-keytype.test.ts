// Two serving rules, run through the real handlers (src/index.ts) and the served facts (src/api/read.ts):
//  1. A NablaRecordV3 counterparty is a bytes32, served whole. Only a kind whose counterparty is an account by its
//     meaning (src/derive.ts v3CounterpartyIsAddressKind) serves a left-padded one as the 20-byte address. A non-zero
//     high part is never cut.
//  2. A key member (verifier ‖ key) carries its listed verifier's keyType (VerifierAdded); an unlisted verifier reads
//     "unknown verifier", never null.
// Plus the Dec 4 PAY (11.81 USDC, 0xcc88…0243) served exactly as before, and NablaZ's own V3 entry on Arbitrum One
// (test/fixtures/own-v3-entry.json: its raw logs and the answer served before these rules).

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAddress, keccak256, pad, stringToHex, type Address, type Hex } from "viem";
import { handlers, memoryDb, ponder } from "./handler-harness";
import * as schema from "../../ponder.schema";
import { NablaRecordV3Abi, P256_WEBAUTHN_KEY_TYPE, webPublicKeyId } from "../../src/record-v3";
import { UNKNOWN_VERIFIER, railFacts, recordFacts, signerDescriber, signersView } from "../../src/api/read";
import { V3_WHOLE_COUNTERPARTY_KINDS, railSettlement, v3CounterpartyIsAddressKind, type ReceiptLog } from "../../src/derive";
import payTx from "../fixtures/s243-pay-tx-receipt.json" with { type: "json" };
import own from "../fixtures/own-v3-entry.json" with { type: "json" };
import dec4 from "../fixtures/dec4-pay-rail-fact.json" with { type: "json" };

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

beforeAll(async () => {
  await import("../../src/index");
});

const V3 = getAddress("0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8");
const Z32 = pad("0x0", { size: 32 });
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const AGENT = "0x00000000000000000000000000000000005261a1"; // a coding agent's / support agent's account (test address)
const HOT = "0xcc885831ef9b284e7d5f199a6f4f72d290cc0243";
// Off-chain counterparties: a repository's merge, by a hash with a non-zero high part; a support refund's ticket
// number, left-padded (its top 96 bits are zero, yet it is no address).
const MERGE_ID = keccak256(stringToHex("github.com/acme/app pull 4512 merged"));
const TICKET_ID = pad("0x01e240", { size: 32 });

/** One RecordEntryV3, encoded as the record emits it and decoded back, through the real handler. */
async function index(kind: string, counterparty: Hex) {
  const args = {
    subject: pad(AGENT, { size: 32 }), kind: keccak256(stringToHex(kind)), writer: pad(AGENT, { size: 32 }), writerAuth: Z32, counterparty, counterpartyAuth: Z32,
    policyHash: Z32, policyVersion: 0, asset: ZERO, amount: 0n, amountCommitment: Z32, obligationRef: Z32, source: Z32, occurredAt: 0n, digestAlg: 0,
    evidenceDigest: Z32, citesRecord: ZERO, citesSubject: Z32, citesSeq: 0n, time: 1_800_000_000n, seq: 1n,
  } as const;
  const ev = NablaRecordV3Abi.find((x) => x.type === "event" && x.name === "RecordEntryV3")!;
  const topics = encodeEventTopics({ abi: NablaRecordV3Abi, eventName: "RecordEntryV3", args: { subject: args.subject, kind: args.kind, writer: args.writer } }) as Hex[];
  const rest = ev.inputs.filter((i) => !("indexed" in i && i.indexed));
  const data = encodeAbiParameters(rest, rest.map((i) => (args as Record<string, unknown>)[i.name!]) as never);
  const d = decodeEventLog({ abi: NablaRecordV3Abi, topics: topics as [Hex, ...Hex[]], data, strict: true });
  const { db, rows } = memoryDb();
  await handlers.get("NablaRecordV3:RecordEntryV3")!({
    event: { args: d.args, log: { address: V3, topics, logIndex: 0 }, block: { number: 540_000_000n, timestamp: 1_800_000_000n }, transaction: { hash: keccak256(data), from: AGENT } },
    context: { chain: { id: 42161 }, db, client: {} },
  });
  const row = rows(schema.recordEntries)[0]!;
  const [fact] = recordFacts([row as never], null);
  return { row, fact: fact!, counterparties: rows(schema.counterparties) };
}

describe("a V3 counterparty is served whole", () => {
  it("ACTION_STATEMENT, an off-chain coding-agent merge (non-zero 32-byte counterparty): stored and served whole", async () => {
    const { row, fact } = await index("ACTION_STATEMENT", MERGE_ID);
    expect(row.counterparty).toBe(MERGE_ID.toLowerCase());
    expect(fact.terms.counterparty).toBe(MERGE_ID.toLowerCase());
    expect(fact.terms.counterpartyForm).toBe("bytes32");
  });

  it("ACTION_STATEMENT, a support refund's ticket id with a zero high part: whole, not read as an address", async () => {
    const { row, fact, counterparties } = await index("ACTION_STATEMENT", TICKET_ID);
    expect(row.counterparty).toBe(TICKET_ID); // before: 0x0000…0001e240, cut to 20 bytes
    expect(fact.terms.counterparty).toBe(TICKET_ID);
    expect(String(fact.terms.counterparty)).toHaveLength(66);
    expect(fact.terms.counterpartyForm).toBe("bytes32");
    expect(counterparties).toEqual([]);
  });

  it("a PAY counterparty that is left-padded is the 20-byte address, and still a counterparty of the account", async () => {
    const { row, fact, counterparties } = await index("PAY", pad(HOT, { size: 32 }));
    expect(row.counterparty).toBe(HOT);
    expect(fact.terms.counterparty).toBe(HOT);
    expect(fact.terms.counterpartyForm).toBe("address");
    expect(counterparties.map((c) => c.counterparty)).toEqual([HOT]);
  });

  it("a PAY counterparty with a non-zero high part is never cut to 20 bytes, and names no address counterparty", async () => {
    const { row, fact, counterparties } = await index("PAY", MERGE_ID);
    expect(row.counterparty).toBe(MERGE_ID.toLowerCase());
    expect(fact.terms.counterparty).toBe(MERGE_ID.toLowerCase());
    expect(fact.terms.counterpartyForm).toBe("bytes32");
    expect(counterparties).toEqual([]);
  });

  it("the rule: statement and record-managed kinds and unknown kinds keep it whole; account kinds read an address", () => {
    expect([...V3_WHOLE_COUNTERPARTY_KINDS].sort()).toEqual(["ACTION_STATEMENT", "COUNTERPARTY_CONFIRMATION", "KEY_SET_CHANGED", "PROOF_ACCEPTED", "REFUSED"]);
    for (const k of ["PAY", "PAY_AUTHORIZED", "GRANT_SET", "IMPLEMENTATION_CHANGED", "CONTROLLER_ROTATED", "DEPENDENCY_SET", "DEPOSIT", "WITHDRAW", "UNPRICEABLE"] as const)
      expect(v3CounterpartyIsAddressKind(k)).toBe(true);
    expect(v3CounterpartyIsAddressKind(null)).toBe(false);
  });
});

// The record's own logs (test/fixtures/record-v3/capture.jsonl, ReaderCapture.t.sol): a passkey subject and a business
// set whose members are the passkey (verifier ‖ 64-byte P-256 key) and an address (a hardware-key EOA).
type CapLog = { step: number; name: string; logIndex: number; address: Hex; topics: Hex[]; data: Hex };
const lines = readFileSync(new URL("../fixtures/record-v3/capture.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const meta = lines.find((l) => l.meta).meta as Record<string, Hex>;
const logs = (lines.filter((l) => !l.meta) as CapLog[]).filter((l) => l.address.toLowerCase() === meta.v3!.toLowerCase());

async function signersOf(selected: CapLog[], subject: Hex) {
  const { db, rows } = memoryDb();
  for (const l of selected) {
    let d;
    try {
      d = decodeEventLog({ abi: NablaRecordV3Abi, topics: l.topics as [Hex, ...Hex[]], data: l.data, strict: true });
    } catch {
      continue;
    }
    const h = handlers.get(`NablaRecordV3:${d.eventName}`);
    if (h) await h({ event: { args: d.args, log: { address: l.address, topics: l.topics, logIndex: l.logIndex }, block: { number: BigInt(1000 + l.step), timestamp: 1_800_000_000n + BigInt(l.step) }, transaction: { hash: `0x${String(l.step).padStart(64, "0")}` } }, context: { chain: { id: 42161 }, db, client: {} } });
  }
  const signerRows = rows(schema.subjectSigners).filter((r) => r.subject === subject.toLowerCase());
  const view = signersView(signerRows as never, rows(schema.recordEntries) as never, signerDescriber(rows(schema.recordVerifiers) as never));
  if (!view.displayable) throw new Error(view.reason);
  return view;
}

describe("a passkey member is served with its key type", () => {
  it("the business set: the passkey member carries the listed verifier's keyType (P-256/WebAuthn); the hardware-key address is an address", async () => {
    const view = await signersOf(logs, meta.businessSubject!);
    const key = view.genesis.members.find((m) => m.form === "key")!;
    const addr = view.genesis.members.find((m) => m.form === "address")!;
    expect(key.keyType).toBe(P256_WEBAUTHN_KEY_TYPE.toLowerCase());
    expect(key.keyTypeName).toBe("P-256/WebAuthn");
    expect(key.webPublicKeyId).toBe(webPublicKeyId(key.member));
    expect(addr).toEqual({ member: addr.member, form: "address" });
    for (const m of [...view.genesis.members, ...view.current.members]) expect(m.keyType ?? "address").not.toBeNull();
  });

  it("the passkey subject's own member: keyType, not null", async () => {
    const view = await signersOf(logs, meta.passkeySubject!);
    expect(view.genesis.members).toHaveLength(1);
    expect(view.genesis.members[0]!.keyType).toBe(P256_WEBAUTHN_KEY_TYPE.toLowerCase());
  });

  it("an unlisted verifier (no VerifierAdded indexed) reads \"unknown verifier\", never null, with no key type name or passkey id", async () => {
    const view = await signersOf(logs.filter((l) => l.step !== 1), meta.businessSubject!);
    const key = view.genesis.members.find((m) => m.form === "key")!;
    expect(key.keyType).toBe(UNKNOWN_VERIFIER);
    expect(key.keyType).toBe("unknown verifier");
    expect(key.keyTypeName).toBeUndefined();
    expect(key.webPublicKeyId).toBeUndefined();
  });
});

describe("the Dec 4 PAY (11.81 USDC, 0xcc88…0243) is served exactly as before", () => {
  it("railFacts on PAY_TX's receipt equals the fact served before, byte for byte", () => {
    const l = payTx.logs as ReceiptLog[];
    const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    const s = railSettlement(l, USDC, getAddress(HOT), 147, payTx.from as Address);
    const row = { id: `8453-${payTx.txHash}-147`, chainId: 8453, blockNumber: 66_159_019n, blockTimestamp: 1n, txHash: payTx.txHash, logIndex: 147, token: USDC.toLowerCase(), authorizer: HOT, nonce: l.find((x) => x.logIndex === 147)!.topics[2], ...s };
    const [f] = railFacts([row as never]);
    expect(JSON.parse(JSON.stringify(f, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))).toEqual(dec4.fact);
    expect(dec4.fact.terms.amount).toBe("11810000");
    expect(dec4.fact.terms.authorizer).toBe(HOT);
  });
});

describe("NablaZ's own V3 entry on Arbitrum One, before and after", () => {
  it("reads the same but for the counterparty (whole, with its form) and the members' key type name", async () => {
    const { db, rows } = memoryDb();
    for (const l of own.logs) {
      const d = decodeEventLog({ abi: NablaRecordV3Abi, topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex, strict: true });
      await handlers.get(`NablaRecordV3:${d.eventName}`)!({
        event: { args: d.args, log: { address: l.address, topics: l.topics, logIndex: l.logIndex }, block: { number: BigInt(l.block), timestamp: BigInt(own.blockTime) }, transaction: { hash: l.tx, from: own.from } },
        context: { chain: { id: 42161 }, db, client: {} },
      });
    }
    const entries = rows(schema.recordEntries);
    expect(entries).toHaveLength(1);
    const json = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    const fact = json(recordFacts(entries as never, null)[0]);
    // The route adds timestampUtc; everything else of the served fact is recordFacts'.
    const { timestampUtc: _t, ...before } = own.served.fact as Record<string, any>;
    expect(before.terms.counterparty).toBe(ZERO);
    expect(fact).toEqual({ ...before, terms: { ...before.terms, counterparty: Z32, counterpartyForm: "bytes32" } });
    const view = signersView(rows(schema.subjectSigners) as never, entries as never, signerDescriber(rows(schema.recordVerifiers) as never));
    const named = (m: object) => ({ ...m, keyTypeName: "P-256/WebAuthn" });
    const s = own.served.signers;
    expect(json(view)).toEqual({ ...s, genesis: { ...s.genesis, members: s.genesis.members.map(named) }, current: { ...s.current, members: s.current.members.map(named) } });
  });
});
