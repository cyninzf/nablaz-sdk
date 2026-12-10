// Record V3 reader rules (nablaz-protocol docs/architecture/record-v3.md §7 R1–R9, at b459c309), against logs the
// contract itself emitted: test/fixtures/record-v3/capture.jsonl, produced by ReaderCapture.t.sol.txt beside it
// (NablaRecordV3 at b459c309 on forge's local EVM, the fork suite's scenarios). Nothing here re-encodes an event: every
// log is decoded from the contract's own bytes.

import { readFileSync } from "node:fs";
import { createECDH } from "node:crypto";
import { concat, decodeEventLog, keccak256, size, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { NablaRecordV2Abi } from "@nablaz/sdk/abis";
import { CHAINS, RECORD_V3_PLACEHOLDER } from "../../src/chains";
import { kindName, KIND } from "../../src/derive";
import { LABEL, type NablaLabel } from "../../src/labels";
import {
  NablaRecordV3Abi,
  P256_WEBAUTHN_KEY_TYPE,
  RECORD_ENTRY_V3_TOPIC,
  genesisId,
  idRef,
  isAddressId,
  parseSubject,
  setHash,
  signerId,
  subjectParam,
  topicOf,
  v3Entry,
  verifierOf,
  webPublicKeyId,
} from "../../src/record-v3";
import { AUTHORITY_IGNORED, CITE_UNCHECKED, EVIDENCE_NOT_CHECKED, NO_EVIDENCE, isV3Row, recordFacts, signersView, type CiteResolution } from "../../src/read";
import { recordCoverageNotes, recordSources } from "../../src/api/record-coverage";

/** The uncompressed P-256 public key 0x04 ‖ qx ‖ qy of a private key (Node's own curve code, no dependency). */
function p256Public(priv: bigint): Hex {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(priv.toString(16).padStart(64, "0"), "hex"));
  return `0x${ecdh.getPublicKey("hex", "uncompressed")}` as Hex;
}

type CapLog = { step: number; name: string; logIndex: number; timestamp: number; address: Hex; topics: Hex[]; data: Hex };
const lines = readFileSync(new URL("../fixtures/record-v3/capture.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const meta = lines.find((l) => l.meta).meta as Record<string, Hex>;
const logs = lines.filter((l) => !l.meta) as CapLog[];
const at = (name: string) => logs.filter((l) => l.name === name);
const V3 = meta.v3!.toLowerCase() as Hex;
const V2 = meta.v2!.toLowerCase() as Hex;

const decodeV3 = (l: CapLog) => decodeEventLog({ abi: NablaRecordV3Abi, topics: l.topics as [Hex, ...Hex[]], data: l.data, strict: true });
const decodeV2 = (l: CapLog) => decodeEventLog({ abi: NablaRecordV2Abi, topics: l.topics as [Hex, ...Hex[]], data: l.data, strict: true });

/** The captured record's local-EVM address stands for the configured V3 address (the placeholder) in stored rows. */
const CONFIGURED_V3 = RECORD_V3_PLACEHOLDER.address.toLowerCase() as Hex;
const asConfigured = (a: Hex | null) => (a !== null && a.toLowerCase() === V3 ? CONFIGURED_V3 : a);

/** One stored row, as the handlers in src/index.ts build it: v3Entry for V3, the raw args plus null V3 fields for V2. */
function rowOf(l: CapLog): Record<string, any> {
  const base = { id: `42161-${l.step}-${l.logIndex}`, chainId: 42161, blockNumber: BigInt(1000 + l.step), logIndex: l.logIndex, txHash: `0x${"ab".repeat(32)}` as Hex, emitter: asConfigured(l.address.toLowerCase() as Hex), authorityIgnored: false };
  if (l.address.toLowerCase() === V3) {
    const d = decodeV3(l);
    if (d.eventName !== "RecordEntryV3") throw new Error(d.eventName);
    const e = v3Entry(d.args);
    return { ...base, ...e, citesRecord: asConfigured(e.citesRecord), kindName: kindName(e.kind, { v3: true }) };
  }
  const d = decodeV2(l);
  if (d.eventName !== "RecordEntry") throw new Error(d.eventName);
  const a = d.args as Record<string, any>;
  return { ...base, ...a, subject: a.subject.toLowerCase(), writer: a.writer.toLowerCase(), counterparty: a.counterparty.toLowerCase(), kindName: kindName(a.kind), occurredAt: null, digestAlg: null, evidenceDigest: null, citesRecord: null, citesSubject: null, citesSeq: null };
}

/** subject_signers rows, as the SubjectGenesis / SignerSetChanged handlers build them. */
function signerRowOf(l: CapLog): Record<string, any> {
  const d = decodeV3(l);
  const base = { chainId: 42161, blockNumber: BigInt(1000 + l.step), logIndex: l.logIndex, txHash: `0x${"ab".repeat(32)}`, emitter: asConfigured(l.address.toLowerCase() as Hex) };
  if (d.eventName === "SubjectGenesis")
    return { ...base, event: "GENESIS", subject: idRef(d.args.subject), seq: null, threshold: d.args.threshold, members: [...d.args.members], setHash: setHash(d.args.threshold, d.args.members), idMatches: genesisId(d.args.threshold, d.args.members).toLowerCase() === d.args.subject.toLowerCase() };
  if (d.eventName === "SignerSetChanged")
    return { ...base, event: "CHANGED", subject: idRef(d.args.subject), seq: d.args.seq, threshold: d.args.threshold, members: [...d.args.members], setHash: setHash(d.args.threshold, d.args.members), idMatches: null };
  throw new Error(d.eventName);
}

const entryLogs = logs.filter((l) => l.topics[0] === RECORD_ENTRY_V3_TOPIC || l.address.toLowerCase() === V2);
const rows = entryLogs.map(rowOf);
const byName = (name: string) => rows.filter((r, i) => entryLogs[i]!.name === name);

describe("R1: a second decoder, one row type", () => {
  it("every captured V3 log decodes under the reader's ABI, strict", () => {
    const v3Logs = logs.filter((l) => l.address.toLowerCase() === V3 && l.topics[0] !== undefined);
    const known = new Set(NablaRecordV3Abi.map((e) => e.name));
    const decoded = v3Logs.filter((l) => ["0x515de6e8", "0x8be0079c", "0x620d702d"].every((p) => !l.topics[0]!.startsWith(p))).map(decodeV3);
    expect(decoded.length).toBeGreaterThan(15);
    for (const d of decoded) expect(known.has(d.eventName)).toBe(true);
  });

  it("RecordEntryV3's topic0 is the contract's, and differs from RecordEntry's (v1, V2)", () => {
    const v3Entries = logs.filter((l) => l.address.toLowerCase() === V3 && l.topics.length === 4 && decodeV3(l).eventName === "RecordEntryV3");
    expect(v3Entries.length).toBe(14);
    expect(new Set(v3Entries.map((l) => l.topics[0]))).toEqual(new Set([RECORD_ENTRY_V3_TOPIC]));
    expect(at("v2.write")[0]!.topics[0]).not.toBe(RECORD_ENTRY_V3_TOPIC);
  });

  it("18 data words; digestAlg decodes signed (-16 = SHA-256, word 11 sign-extended)", () => {
    const l = at("eoa.write.evidence")[0]!;
    expect(size(l.data)).toBe(18 * 32);
    expect(`0x${l.data.slice(2 + 11 * 64, 2 + 12 * 64)}`).toBe(`0x${"f".repeat(62)}f0`);
    const r = rowOf(l);
    expect(r.digestAlg).toBe(-16);
    expect(r.evidenceDigest).toMatch(/^0x[0-9a-f]{64}$/);
    expect(r.kindName).toBe("ACTION_STATEMENT");
  });

  it("V3 fields are null on a V2 row and present on every V3 row", () => {
    const v2 = rowOf(at("v2.write")[0]!);
    for (const k of ["occurredAt", "digestAlg", "evidenceDigest", "citesRecord", "citesSubject", "citesSeq"]) expect(v2[k]).toBeNull();
    expect(isV3Row(v2)).toBe(false);
    for (const r of rows.filter((x) => x.emitter === CONFIGURED_V3)) expect(isV3Row(r)).toBe(true);
    // 0 = not stated: kept as emitted on V3, never turned into null
    const bare = byName("eoa.write.noEvidence")[0]!;
    expect([bare.digestAlg, bare.occurredAt, bare.citesRecord]).toEqual([0, 0n, null]);
  });
});

describe("R2: subjects", () => {
  it("an address subject has one topic1 on V2 and V3, and is stored as its 20-byte address on both", () => {
    const v2 = at("v2.write")[0]!;
    const v3 = at("eoa.write.evidence")[0]!;
    expect(v3.topics[1]).toBe(v2.topics[1]);
    expect(rowOf(v3).subject).toBe(meta.holder!.toLowerCase());
    expect(rowOf(v2).subject).toBe(meta.holder!.toLowerCase());
    expect(topicOf(rowOf(v3).subject)).toBe(v3.topics[1]);
  });

  it("a key or set subject stays 32 bytes; address ids are told apart by their top 96 bits", () => {
    const pk = rowOf(at("passkey.write.next")[0]!);
    expect(pk.subject).toBe(meta.passkeySubject!.toLowerCase());
    expect(size(pk.subject)).toBe(32);
    expect(isAddressId(at("eoa.write.evidence")[0]!.topics[1]!)).toBe(true);
    expect(isAddressId(meta.passkeySubject!)).toBe(false);
  });

  it("/read path values: an address, a padded address (= the address) or a 32-byte id; anything else refused", () => {
    expect(parseSubject(meta.holder!)).toBe(meta.holder!.toLowerCase());
    expect(parseSubject(at("eoa.write.evidence")[0]!.topics[1]!)).toBe(meta.holder!.toLowerCase());
    expect(parseSubject(meta.passkeySubject!)).toBe(meta.passkeySubject!.toLowerCase());
    expect(parseSubject("0x1234")).toBeNull();
    expect(parseSubject("not hex")).toBeNull();
  });
});

describe("ruling 1 (#65): an address subject in its 32-byte padded form reads the same rows", () => {
  it("the padded form, the 20-byte form (any case) and the checksummed form all normalise to the stored row key", () => {
    const padded = at("eoa.write.evidence")[0]!.topics[1]!;
    const v2Row = rowOf(at("v2.write")[0]!);
    const v3Row = rowOf(at("eoa.write.evidence")[0]!);
    expect(v2Row.subject).toBe(v3Row.subject);
    const forms = [padded, padded.toUpperCase().replace("0X", "0x"), meta.holder!, meta.holder!.toLowerCase(), `0x${meta.holder!.slice(2).toUpperCase()}`];
    for (const f of forms) expect(subjectParam(f)).toEqual({ form: "address", address: v2Row.subject });
  });

  it("a key or set id stays an id; a 32-byte value with any of its top 96 bits set is never read as an address", () => {
    expect(subjectParam(meta.passkeySubject!)).toEqual({ form: "key-or-set", id: meta.passkeySubject!.toLowerCase() });
    const padded = at("eoa.write.evidence")[0]!.topics[1]!;
    const notAddress = `0x01${padded.slice(4)}`;
    expect(subjectParam(notAddress)).toEqual({ form: "key-or-set", id: notAddress });
    for (const bad of ["0x", "0x1234", `${padded}00`, "holder", ""]) expect(subjectParam(bad)).toBeNull();
  });
});

describe("R3: order and seq", () => {
  it("seq is per emitter: the address's V2 seq 0 and V3 seq 0 are different entries", () => {
    const v2 = rowOf(at("v2.write")[0]!);
    const v3 = rowOf(at("eoa.write.evidence")[0]!);
    expect([v2.seq, v3.seq]).toEqual([0n, 0n]);
    expect(v2.emitter).not.toBe(v3.emitter);
  });
});

describe("R4 / F11: authority after the hand-off", () => {
  const nabla: NablaLabel = { shape: "a", label: LABEL.withinMandate, canonicalImpl: true };
  it("a V2 authority entry after the hand-off never takes the NablaZ label and says why", () => {
    const r = { ...rowOf(at("v2.write")[0]!), kindName: "GRANT_SET", authorityIgnored: true };
    const [f] = recordFacts([r], nabla);
    expect(f!.shape).toBe("f");
    expect(f!.terms.authority).toBe(AUTHORITY_IGNORED);
    const [before] = recordFacts([{ ...r, authorityIgnored: false }], nabla);
    expect(before!.label).toBe(LABEL.withinMandate);
    expect(before!.terms.authority).toBeUndefined();
  });
});

describe("R5: key and set subjects", () => {
  const genesisRows = logs.filter((l) => l.topics[0] === "0x1368d5fd9f69cf239b4a1585ecd1ceb7d41ae892c47c04747746f5ab02d81611" || l.topics[0] === "0xf83e5d4e27e0a08ed9f47e0f76cf60c538ee995b19bd9cfbe3c39d1191e8a30a").map(signerRowOf);

  it("each genesis preimage recomputes to its subject id (key: keccak256(verifier ‖ key); set: setHash)", () => {
    const g = genesisRows.filter((r) => r.event === "GENESIS");
    expect(g.map((r) => r.subject).sort()).toEqual([meta.passkeySubject!.toLowerCase(), meta.businessSubject!.toLowerCase()].sort());
    for (const r of g) expect(r.idMatches).toBe(true);
    const pk = g.find((r) => r.subject === meta.passkeySubject!.toLowerCase())!;
    expect(pk.members).toHaveLength(1);
    expect(signerId(pk.members[0])).toBe(meta.passkeySubject!.toLowerCase());
  });

  it("the passkey member is the verifier then the P-256 key 0xA11CE's qx ‖ qy (the fork suite's PK1)", () => {
    const pk = genesisRows.find((r) => r.event === "GENESIS" && r.subject === meta.passkeySubject!.toLowerCase())!;
    const pub = p256Public(0xa11cen);
    expect(pk.members[0].toLowerCase()).toBe(concat([meta.verifier!, `0x${pub.slice(4)}`]).toLowerCase());
    expect(verifierOf(pk.members[0])).toBe(meta.verifier!.toLowerCase());
    // the web sign-in's id for the same passkey: keccak256(0x04 ‖ qx ‖ qy), from the member alone
    expect(webPublicKeyId(pk.members[0])).toBe(keccak256(pub));
  });

  it("a tampered preimage does not recompute, and the subject is not displayed", () => {
    const pk = genesisRows.find((r) => r.event === "GENESIS" && r.subject === meta.passkeySubject!.toLowerCase())!;
    const flipped = (`${pk.members[0].slice(0, -2)}${pk.members[0].endsWith("00") ? "01" : "00"}`) as Hex;
    expect(genesisId(1n, [flipped])).not.toBe(pk.subject);
    const v = signersView([{ ...pk, members: [flipped], idMatches: false }], [], (m) => ({ member: m, form: "key" }));
    expect(v.displayable).toBe(false);
  });

  it("business 2-of-3 recovery: the current set is the last SignerSetChanged, and its KEY_SET_CHANGED entry states it", () => {
    const biz = genesisRows.filter((r) => r.subject === meta.businessSubject!.toLowerCase());
    const entries = rows.filter((r) => r.subject === meta.businessSubject!.toLowerCase());
    const v = signersView(biz, entries, (m) => ({ member: m, form: size(m) === 20 ? "address" : "key" }));
    if (!v.displayable) throw new Error(v.reason);
    expect(v.changes).toHaveLength(1);
    expect(v.changes[0]!.entryMatches).toBe(true);
    expect(v.current.setHash).toBe(v.changes[0]!.setHash);
    expect(v.current.setHash).not.toBe(meta.businessSubject!.toLowerCase());
    expect(v.genesis.threshold).toBe("2");
    expect(v.genesis.members).toHaveLength(3);
    const ksc = entries.find((e) => e.kindName === "KEY_SET_CHANGED")!;
    expect(ksc.writer).toBe(meta.businessSubject!.toLowerCase());
    expect(String(ksc.seq)).toBe(v.changes[0]!.seq);
  });

  it("KEY_SET_CHANGED is named only on V3: a V2 entry under that name is an unknown kind", () => {
    const v2 = rowOf(at("v2.write.keySetChangedName")[0]!);
    expect(v2.kind).toBe(KIND.KEY_SET_CHANGED);
    expect(v2.kindName).toBeNull();
    expect(kindName(KIND.KEY_SET_CHANGED, { v3: true })).toBe("KEY_SET_CHANGED");
    expect(kindName(KIND.ACTION_STATEMENT)).toBe("ACTION_STATEMENT");
  });

  it("a SignerSetChanged without its KEY_SET_CHANGED entry is shown, flagged entryMatches false", () => {
    const biz = genesisRows.filter((r) => r.subject === meta.businessSubject!.toLowerCase());
    const v = signersView(biz, [], (m) => ({ member: m, form: "key" }));
    if (!v.displayable) throw new Error(v.reason);
    expect(v.changes[0]!.entryMatches).toBe(false);
  });
});

describe("R6: labels and evidence", () => {
  const nabla: NablaLabel = { shape: "a", label: LABEL.withinMandate, canonicalImpl: true };

  it("a V3 self-write is (f), even for a subject that has a NablaZ label: no grounded label from V3", () => {
    const r = byName("eoa.write.evidence")[0]!;
    const [f] = recordFacts([r], nabla);
    expect([f!.shape, f!.label]).toEqual(["f", LABEL.f(r.writer)]);
  });

  it("a passkey subject's own signed write is (f), written by its 32-byte id", () => {
    const r = byName("passkey.write.first")[0]!;
    const [f] = recordFacts([r], null);
    expect(f!.label).toBe(`(f) self-statement — written by ${meta.passkeySubject!.toLowerCase()} about itself`);
  });

  it("a consented writer's entry is (e), writer named", () => {
    const r = byName("consent.bank.write")[0]!;
    expect(r.writer).toBe(meta.bank!.toLowerCase());
    const [f] = recordFacts([r], null);
    expect([f!.shape, f!.label]).toEqual(["e", `${LABEL.e}: ${meta.bank!.toLowerCase()}`]);
  });

  it("evidence is stated, never verified; presence does not move the label", () => {
    const [withEv] = recordFacts(byName("eoa.write.evidence"), null);
    const [without] = recordFacts(byName("eoa.write.noEvidence"), null);
    expect((withEv!.terms.evidence as any).status).toBe(EVIDENCE_NOT_CHECKED);
    expect((withEv!.terms.evidence as any).digestAlg).toBe(-16);
    expect((without!.terms.evidence as any).status).toBe(NO_EVIDENCE);
    expect(withEv!.label).toBe(without!.label);
    expect(JSON.stringify(withEv!.terms).toLowerCase()).not.toContain("verified");
  });

  it("occurredAt is shown as claimed beside the anchor time, flagged when after it", () => {
    const [past] = recordFacts(byName("eoa.write.evidence"), null);
    const [future] = recordFacts(byName("eoa.write.occurredAfterAnchor"), null);
    const [none] = recordFacts(byName("eoa.write.noEvidence"), null);
    expect((past!.terms.occurredAt as any).afterAnchor).toBe(false);
    expect((future!.terms.occurredAt as any).afterAnchor).toBe(true);
    expect(none!.terms.occurredAt).toBeNull();
  });

  it("v1/V2 facts keep their terms exactly (no V3 keys)", () => {
    const [f] = recordFacts(byName("v2.write"), null);
    expect(Object.keys(f!.terms)).not.toContain("evidence");
    expect(Object.keys(f!.terms)).not.toContain("cites");
  });
});

describe("reproduce: a V3 fact's one-liner reads V3 with its 32-byte topic", () => {
  it("address subject: padded topic; key subject: the id; v1/V2 lines unchanged", () => {
    const [eoa] = recordFacts(byName("eoa.write.evidence"), null);
    const [pk] = recordFacts(byName("passkey.write.next"), null);
    const [v2] = recordFacts(byName("v2.write"), null);
    expect(eoa!.reproduce).toContain(`--address ${RECORD_V3_PLACEHOLDER.address} "RecordEntryV3(bytes32 indexed subject,`);
    expect(eoa!.reproduce).toContain(`--from-block 531718896`);
    expect(eoa!.reproduce.endsWith(` ${at("eoa.write.evidence")[0]!.topics[1]}`)).toBe(true);
    expect(pk!.reproduce.endsWith(` ${meta.passkeySubject!.toLowerCase()}`)).toBe(true);
    expect(v2!.reproduce).toContain('"RecordEntry(address indexed subject,');
    expect(v2!.reproduce).not.toContain("\n");
  });
});

describe("R7: cites", () => {
  const v2Entry = rows.find((r) => r.emitter === V2)!;
  const v3First = byName("eoa.write.evidence")[0]!;

  it("a cite into V2 or V3 was checked at write and resolves to the cited entry", () => {
    const toV2 = byName("eoa.cite.v2")[0]!;
    const toV3 = byName("eoa.cite.v3")[0]!;
    expect([toV2.citesRecord, toV2.citesSubject, toV2.citesSeq]).toEqual([V2, meta.holder!.toLowerCase(), 0n]);
    expect([toV3.citesRecord, toV3.citesSubject, toV3.citesSeq]).toEqual([CONFIGURED_V3, meta.holder!.toLowerCase(), 0n]);
    const cites = new Map<string, CiteResolution>([
      [toV2.id, { checkedAtWrite: true, entry: v2Entry }],
      [toV3.id, { checkedAtWrite: true, entry: v3First }],
    ]);
    const [a, b] = recordFacts([toV2, toV3], null, cites);
    expect((a!.terms.cites as any).checkedAtWrite).toBe(true);
    expect((a!.terms.cites as any).entry.logIndex).toBe(v2Entry.logIndex);
    expect((a!.terms.cites as any).entry.kindName).toBe("PAY");
    expect((b!.terms.cites as any).entry.kindName).toBe("ACTION_STATEMENT");
  });

  it("a cite into any other emitter is an unresolved pointer, not checked", () => {
    const foreign = byName("eoa.cite.foreign")[0]!;
    expect(foreign.citesSeq).toBe(99n);
    const [f] = recordFacts([foreign], null, new Map([[foreign.id, { checkedAtWrite: false, entry: null }]]));
    expect((f!.terms.cites as any).status).toBe(CITE_UNCHECKED);
    expect((f!.terms.cites as any).checkedAtWrite).toBe(false);
  });
});

describe("R8: consents on bytes32 parties", () => {
  it("ConsentRegistered and ConsentRevoked decode with V3's topic0s; the subject is the passkey id, the writer the bank", () => {
    const reg = decodeV3(at("consent.register")[0]!);
    const rev = decodeV3(at("consent.revoke")[0]!);
    if (reg.eventName !== "ConsentRegistered" || rev.eventName !== "ConsentRevoked") throw new Error("decode");
    expect(idRef(reg.args.subject)).toBe(meta.passkeySubject!.toLowerCase());
    expect(idRef(reg.args.writer)).toBe(meta.bank!.toLowerCase());
    expect(rev.args.used).toBe(1n);
    const v2Topics = NablaRecordV2Abi.filter((e) => e.type === "event" && e.name.startsWith("Consent"));
    expect(v2Topics.length).toBe(2);
  });
});

describe("R9: obligations are emitter-scoped", () => {
  it("V3's obligation ref hashes the emitter (record-v3.md §6), so the same (subject, seq) differs from V2's", async () => {
    const { encodeAbiParameters } = await import("viem");
    const subject = topicOf(meta.holder!.toLowerCase() as Hex);
    const v2Ref = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }], [subject, 0n]));
    const v3Ref = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }, { type: "uint64" }], [meta.v3!, subject, 0n]));
    expect(v3Ref).not.toBe(v2Ref);
  });
});

describe("config: V3 is a placeholder, Arbitrum only", () => {
  it("Arbitrum carries the b459c309 CREATE2 prediction, marked not deployed; no other chain carries V3", () => {
    expect(CHAINS[42161]!.nabla.NablaRecordV3).toBe(RECORD_V3_PLACEHOLDER.address);
    expect(RECORD_V3_PLACEHOLDER.address).toBe("0x67514a061d7727ccF9F10F513E18A5460E45f495");
    expect(RECORD_V3_PLACEHOLDER.deployed).toBe(false);
    expect(CHAINS[42161]!.nabla.recordV3StartBlock).toBe(531_718_896);
    for (const c of Object.values(CHAINS).filter((x) => x.chainId !== 42161)) expect(c.nabla.NablaRecordV3).toBeNull();
  });

  it("/read notes V3 as its own source and says its address is a placeholder", () => {
    const sources = recordSources({ NablaRecord: CHAINS[42161]!.nabla.NablaRecord!, NablaRecordV2: CHAINS[42161]!.nabla.NablaRecordV2, v1From: 1, v2From: 2, to: 600_000_000n, NablaRecordV3: RECORD_V3_PLACEHOLDER.address, v3From: 531_718_896, v3Placeholder: true });
    const notes = recordCoverageNotes([], sources);
    expect(notes).toHaveLength(3);
    expect(notes[2]).toBe(`NablaRecordV3 ${RECORD_V3_PLACEHOLDER.address} (placeholder address, not deployed) entries about this address: nothing indexed (blocks 531718896..600000000)`);
  });
});

describe("alignment: web sign-in publicKeyId vs the V3 key subject id (test key 0xA11CE)", () => {
  // Both hash the same (qx, qy) under different prefixes: no function maps one hash to the other, but each is
  // computable from the key, and the V3 genesis log carries the key.
  const pub = p256Public(0xa11cen);
  const qx = `0x${pub.slice(4, 68)}` as Hex;
  const qy = `0x${pub.slice(68)}` as Hex;
  it("the numbers in the S248 report", () => {
    expect(qx).toBe("0x7268876e19db7d7a651d55d5f3cd08b0f14f0f2d99ac383d56e705cc58b2de09");
    expect(qy).toBe("0x272f3460d10844d9d8a77c0f6f5754c8e1c7fa3a58c6671f9199d8710af43878");
    expect(keccak256(concat(["0x04", qx, qy]))).toBe("0x86875f853c4c290866a591949f44a8a2690797f87d1310e0b6d95c1ee93849ad");
    // the verifier at its b459c309 CREATE2 prediction (record-v3.md §9 §R3-2)
    const member = concat(["0x2fdadE922a1b4A43069750c82945cFdf1d6e242E", qx, qy]);
    expect(signerId(member)).toBe("0xc1e98742f59ba72b7d44d7c97970963073af24d4839fa2c868dd908ee652445e");
    expect(webPublicKeyId(member)).toBe("0x86875f853c4c290866a591949f44a8a2690797f87d1310e0b6d95c1ee93849ad");
    expect(P256_WEBAUTHN_KEY_TYPE).toBe(keccak256(new TextEncoder().encode("P-256/WebAuthn")));
  });
});
