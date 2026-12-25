// NablaZ's own subjects (src/api/own-subject.ts): the label NablaZ states about the accounts it operates, on the
// subject read, the transaction read and /feed rows. The routes themselves are called in own-subject-route.test.ts.

import { describe, expect, it } from "vitest";
import {
  OWN_SUBJECTS,
  OWN_SUBJECT_FIELD,
  OWN_SUBJECT_NOTE,
  ownSubjectField,
  ownSubjectIndex,
  ownSubjectOf,
  subjectKey,
  withOwnSubject,
  withOwnSubjects,
} from "../../src/api/own-subject";
import { readTx, type TxDeps, type TxRows } from "../../src/api/tx";
import { paymentFacts, permissionFacts, recordFacts, vaultPaymentFacts } from "../../src/api/read";
import { withUtc } from "../../src/api/utc";
import { bannedHits } from "../../lib/wording";
import { formOf, genesisId } from "../../src/record-v3";
import { keccak256, type Hex } from "viem";

const TEST = "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c";
const AGENT = "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0";
// A NablaRecordV3 set id: two passkey members, either one signs (threshold 1).
const REHEARSAL = "0xf979fc4ee9063958d3aa72e5a6406164fedeb8060e3f810dd4aaf68671d4f83e";
const REHEARSAL_LABEL = "NablaZ's test account (write rehearsal)";
const MEMBERS: Hex[] = [
  "0x2fdade922a1b4a43069750c82945cfdf1d6e242eb60e45ad496159f4547325b1de6c4cae4522f549d7eb794bc403e713b4ff153026d5b803bfc04eccf667118dc60ff91ba87ce41ed1eac987854c3f505baa68ef",
  "0x2fdade922a1b4a43069750c82945cfdf1d6e242e4d6810905eab4036d9ff6ca5a6147c4dd685a51d9561ac1110a0036a62f2d9b34061faba8fffabb89f3dd53398b84bbaa1ae9c06fc49ac6fa6cedb752dd77996",
];
const OTHER = "0x00000000000000000000000000000000000000aa";
const H = `0x${"ab".repeat(32)}`;
const ser = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));

describe("the list", () => {
  it("holds exactly the three served rows, and no placeholder", () => {
    expect(OWN_SUBJECTS).toEqual([
      { chainId: 42161, subject: TEST, label: "NablaZ's test account" },
      { chainId: 42161, subject: AGENT, label: "NablaZ's own agent account" },
      { chainId: 42161, subject: REHEARSAL, label: REHEARSAL_LABEL },
    ]);
  });
  it("the 32-byte row is the id its two public members and threshold 1 name, in the record's member order", () => {
    const ascending = [...MEMBERS].sort((a, b) => (keccak256(a) < keccak256(b) ? -1 : 1));
    expect(genesisId(1n, ascending)).toBe(REHEARSAL);
    expect(formOf(REHEARSAL)).toBe("key-or-set");
    expect(OWN_SUBJECTS.filter((r) => r.subject.length === 66).map((r) => r.subject)).toEqual([genesisId(1n, ascending)]);
  });
  it("the 32-byte row matches in any letter case, on its own chain only, and its label passes the wording check", () => {
    for (const v of [REHEARSAL, `0x${REHEARSAL.slice(2).toUpperCase()}`]) expect(ownSubjectOf(42161, v)).toEqual({ label: REHEARSAL_LABEL, statedBy: "NablaZ", note: OWN_SUBJECT_NOTE });
    for (const c of [1, 8453, 137, 10, 59144, 421614]) expect(ownSubjectOf(c, REHEARSAL)).toBeNull();
    expect(bannedHits(ser(ownSubjectOf(42161, REHEARSAL)))).toEqual([]);
  });
  it("both address rows match in any letter case", () => {
    for (const [a, label] of [[TEST, "NablaZ's test account"], [AGENT, "NablaZ's own agent account"]] as const)
      for (const v of [a, a.toLowerCase(), `0x${a.slice(2).toUpperCase()}`]) expect(ownSubjectOf(42161, v)).toEqual({ label, statedBy: "NablaZ", note: OWN_SUBJECT_NOTE });
  });
  it("the same address on another chain gets no label", () => {
    for (const c of [1, 8453, 137, 10, 59144, 421614]) {
      expect(ownSubjectOf(c, TEST)).toBeNull();
      expect(ownSubjectOf(c, AGENT)).toBeNull();
      expect(ownSubjectField(c, TEST)).toEqual({});
    }
  });
  it("an unlisted, malformed or missing subject gets none", () => {
    for (const s of [OTHER, "0x", "nope", `0x${"0".repeat(64)}`, null, undefined]) expect(ownSubjectOf(42161, s)).toBeNull();
  });
  it("a 32-byte key subject works (test fixture only, not served), and an address-form id is the address it pads", () => {
    const KEY = `0x${"5a".repeat(32)}`;
    const idx = ownSubjectIndex([{ chainId: 42161, subject: KEY, label: "a key fixture" }, ...OWN_SUBJECTS]);
    expect(ownSubjectOf(42161, KEY, idx)?.label).toBe("a key fixture");
    expect(ownSubjectOf(42161, KEY.toUpperCase().replace("0X", "0x"), idx)?.label).toBe("a key fixture");
    expect(ownSubjectOf(8453, KEY, idx)).toBeNull();
    expect(ownSubjectOf(42161, KEY)).toBeNull(); // not in the served list
    const padded = `0x${"0".repeat(24)}${TEST.slice(2)}`;
    expect(subjectKey(padded)).toBe(TEST.toLowerCase());
    expect(ownSubjectOf(42161, padded)?.label).toBe("NablaZ's test account");
    const keyBody = { subject: KEY, subjectForm: "key-or-set", chainId: 42161, facts: [] };
    expect(Object.keys(withOwnSubject(42161, keyBody, idx))).toEqual(["subject", OWN_SUBJECT_FIELD, "subjectForm", "chainId", "facts"]);
  });
  it("is a label stated by NablaZ, never 'verified', and passes the wording check", () => {
    const o = ownSubjectOf(42161, AGENT)!;
    expect(o.statedBy).toBe("NablaZ");
    expect(ser(o)).not.toMatch(/verif/i);
    expect(bannedHits(ser(o))).toEqual([]);
  });
});

describe("answers", () => {
  it("an unlisted subject's answer is the same object, so its bytes are main's", () => {
    const body = { subject: OTHER, chainId: 42161, asOfBlock: 5n, facts: [{ subject: OTHER, label: "(a) x" }], notes: [] };
    expect(withOwnSubject(42161, body)).toBe(body);
    const items = [{ chainId: 42161, subject: OTHER }, { chainId: 8453, subject: TEST }];
    const out = withOwnSubjects((i) => i.chainId, items);
    expect(out[0]).toBe(items[0]);
    expect(out[1]).toBe(items[1]);
  });
  it("a listed subject's read gains only the field, right after subject; nothing else moves", () => {
    const body = { subject: AGENT, chainId: 42161, asOfBlock: 5n, facts: [{ label: "(a) x" }], notes: ["n"], totals: { facts: 1 } };
    const out = withOwnSubject(42161, body) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(["subject", OWN_SUBJECT_FIELD, "chainId", "asOfBlock", "facts", "notes", "totals"]);
    const { [OWN_SUBJECT_FIELD]: label, ...rest } = out;
    expect(ser(rest)).toBe(ser(body));
    expect(label).toEqual(ownSubjectOf(42161, AGENT));
  });
  it("/feed rows: a listed subject's row gains the field; order, count and every other field unchanged", () => {
    const items = [
      { chainId: 42161, kind: "payment", subject: TEST.toLowerCase(), block: "3" },
      { chainId: 42161, kind: "record", subject: OTHER, block: "2" },
      { chainId: 8453, kind: "record", subject: AGENT.toLowerCase(), block: "1" },
    ];
    const out = withOwnSubjects((i) => i.chainId, items);
    expect(out.length).toBe(3);
    expect(out.map((i) => i.block)).toEqual(["3", "2", "1"]);
    expect(out[0]).toEqual({ ...items[0], ownSubject: ownSubjectOf(42161, TEST) });
    expect(out[1]).toBe(items[1]);
    expect(out[2]).toBe(items[2]);
  });
});

describe("the transaction read", () => {
  const ev = (l: number) => ({ chainId: 42161, blockNumber: 100n, blockTimestamp: 1_700_000_000n, txHash: H, logIndex: l, reproduce: "cast", reproduceGetLogs: "{}" });
  const record = (l: number, subject: string) => ({ id: `r-${l}`, ...ev(l), kindName: "PAY", subject, writer: subject, kind: "0x01", writerAuth: "0x", counterparty: "0x", counterpartyAuth: "0x", policyHash: "0x", policyVersion: 1n, asset: "0x", amount: 7n, obligationRef: "0x", seq: 1n });
  const vpay = (l: number, account: string) => ({ id: `v-${l}`, ...ev(l), account, vault: "0x01", payee: "0x02", value: 9n, token: "0x03", nonce: "0x", submitter: "0x04", transferLogIndex: l + 1, fundingEntryId: null, settlements: 1, settlementOrdinalInTx: 0, settlementsInTx: 1, calls: null, callsStatus: "x", envelopeExpiry: 1_800_000_000n });
  const perm = (l: number, subject: string) => ({ id: "42161-spm-0xp1", ...ev(l), source: "spm", subject, grantee: "0x05", permissionId: "0xp1", shape: "a", label: "(a) allowance, per period", terms: { start: 1_700_000_000, end: 1_800_000_000 }, status: "approved", useCount: 3 });
  const xpay = (l: number, payer: string) => ({ id: `x-${l}`, ...ev(l), source: "spm", payer, payee: "0x06", token: "0x07", amount: 11n, permissionId: "0xp1", redemptionTx: null, redemptionLogIndex: null });
  const NONE: TxRows = { records: [], vaultPayments: [], permissions: [], payments: [], redemptions: [], creditLines: [], paymentPermissions: new Map(), permissionEvents: [], eventPermissions: new Map() };
  const rowsFor = (s: string): TxRows => {
    const p = perm(1, s.toLowerCase());
    return { ...NONE, records: [record(4, s.toLowerCase())], vaultPayments: [vpay(3, s.toLowerCase())], permissions: [p], payments: [xpay(2, s.toLowerCase())], paymentPermissions: new Map([[p.id, p]]) };
  };
  const read = async (rows: TxRows, chainId = "42161") => {
    const deps: TxDeps = { asOfBlock: async () => 1_000n, rows: async () => rows, labelOf: async () => null, txBlock: async () => null };
    return (await readTx({ chainId, txHash: H }, { enabled: true, chainIds: [42161, 8453], deps: () => deps })).body as { facts: Record<string, unknown>[] };
  };
  const strip = ({ subject: _s, subjectField: _f, ownSubject: _o, ...rest }: Record<string, unknown>) => rest;

  for (const s of [TEST, AGENT]) {
    it(`evidence labels, permission links, order and count unchanged for a listed subject (${s.slice(0, 8)}...)`, async () => {
      const rows = rowsFor(s);
      const body = await read(rows);
      const expected = withUtc([...permissionFacts(rows.permissions), ...paymentFacts(rows.payments, rows.paymentPermissions), ...vaultPaymentFacts(rows.vaultPayments, null), ...recordFacts(rows.records, null)]);
      expect(body.facts.length).toBe(4);
      expect(JSON.parse(ser(body.facts.map(strip)))).toEqual(JSON.parse(ser(expected)));
      for (const f of body.facts) expect(f[OWN_SUBJECT_FIELD]).toEqual(ownSubjectOf(42161, s));
    });
  }
  it("an unlisted subject's facts carry no field, and the same address read on another chain neither", async () => {
    for (const body of [await read(rowsFor(OTHER)), await read(rowsFor(TEST), "8453")]) {
      expect(body.facts.length).toBe(4);
      expect(ser(body)).not.toContain(OWN_SUBJECT_FIELD);
    }
  });
});
