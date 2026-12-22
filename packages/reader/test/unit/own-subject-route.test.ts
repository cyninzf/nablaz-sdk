// NablaZ's own accounts (src/api/own-subject.ts) on the reader's routes, called through its own app (src/api/index.ts,
// test/unit/read-route-harness.ts) over PGlite: GET /feed, the subject read, the transaction read and GET /search serve
// the label, on the subject and where a fact names one of the accounts as another party, and nothing on any other row.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("ponder:schema", async () => await import("../../ponder.schema.ts"));
vi.mock("ponder:api", async () => (await import("./read-route-harness.ts")).ponderApi());

import * as s from "../../ponder.schema.ts";
import { OWN_COUNTERPARTIES_FIELD, OWN_SUBJECT_FIELD, OWN_SUBJECT_NOTE, PERMISSION_PARTY_FIELD } from "../../src/api/own-subject";
import { SERVE_DATED, SERVE_HEADER } from "../../src/api/dated";
import { SCHEMA, addr, externalPaymentRow, hash, insert, railRow, recordRow, redemptionRow, vaultPaymentRow } from "./search-db";
import { harness, statusFetch } from "./read-route-harness";

const TEST = "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c";
const AGENT = "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0";
const LABEL = { [TEST.toLowerCase()]: "NablaZ's test account", [AGENT.toLowerCase()]: "NablaZ's own agent account" } as Record<string, string>;
const OTHER = addr(0x0e7);
const PAYER = addr(0x9a1);
const KEY = hash(0x5a5a5a5an << 200n); // a 32-byte key subject: its top 96 bits are not zero
const lc = (a: string) => a.toLowerCase();
const own = (a: string) => ({ label: LABEL[lc(a)], statedBy: "NablaZ", note: OWN_SUBJECT_NOTE });

const ARB = 42161;
const BASE = 8453;
const AS_OF = 600_000_000;
const DAY = "2026-07-10";
const T0 = BigInt(Date.parse(`${DAY}T12:00:00Z`) / 1000);
const TX = hash(0x7171);
const ev = (n: number, chainId = ARB, tx = hash(0x7000 + n)) => ({ chainId, block: BigInt(1000 + n), ts: T0 + BigInt(n), tx, log: n });

type Row = Record<string, any>;
let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };
const ENV = { NABLAZ_FEED: "on", NABLAZ_SEARCH: "on", NABLAZ_TX: "on", READER_END_BLOCK: String(AS_OF) };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
const get = async (path: string, dated = false): Promise<Row> => {
  const r = await app.request(`http://localhost${path}`, dated ? { headers: { [SERVE_HEADER]: SERVE_DATED } } : undefined);
  expect(r.status, path).toBe(200);
  return (await r.json()) as Row;
};
const FIELDS = [OWN_SUBJECT_FIELD, OWN_COUNTERPARTIES_FIELD];
const unlabelled = (x: unknown) => {
  for (const f of FIELDS) expect(JSON.stringify(x)).not.toContain(f);
};

beforeAll(async () => {
  Object.assign(process.env, ENV); // READER_END_BLOCK: a bounded index, so no background head reads
  (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD = { schema: SCHEMA };
  vi.stubGlobal("fetch", statusFetch(AS_OF));
  app = (await import("../../src/api/index.ts")).default;
  const t = harness.t!;
  await insert(t, "record_entries", [
    recordRow(ev(1), { subject: lc(AGENT), writer: lc(AGENT), kindName: "GRANT_SET" }),
    recordRow(ev(2), { subject: OTHER, writer: OTHER, kindName: "ACCOUNT_OPENED" }),
    // Another subject's entry naming the test account, and one the agent account wrote about another subject.
    recordRow(ev(3), { subject: OTHER, writer: OTHER, counterparty: lc(TEST) }),
    recordRow(ev(4), { subject: OTHER, writer: lc(AGENT) }),
    // A key subject's entry naming the test account.
    recordRow(ev(5), { subject: KEY, writer: OTHER, counterparty: lc(TEST) }),
  ]);
  await insert(t, "vault_payments", [
    vaultPaymentRow(ev(6), { account: lc(TEST), payee: OTHER }),
    vaultPaymentRow(ev(7), { account: OTHER, payee: lc(AGENT) }),
    // One transaction: the test account pays the agent account.
    vaultPaymentRow(ev(8, ARB, TX), { account: lc(TEST), payee: lc(AGENT) }),
    vaultPaymentRow(ev(9, ARB, TX), { account: OTHER, payee: addr(6) }),
  ]);
  await insert(t, "external_payments", [
    externalPaymentRow(ev(10), { payer: PAYER, payee: lc(TEST) }),
    // The same addresses on another chain are not NablaZ's.
    externalPaymentRow(ev(11, BASE), { payer: lc(TEST), payee: lc(AGENT) }),
  ]);
  await insert(t, "external_redemptions", [redemptionRow(ev(12), { rootDelegator: PAYER, delegator: PAYER, delegate: lc(AGENT), redeemer: lc(AGENT) })]);
  await insert(t, "rail_settlements", [railRow(ev(13), { authorizer: PAYER, intake: addr(23), finalReceiver: lc(TEST) })]);
  const p = ev(14);
  await t.db.insert(s.externalPermissions).values({
    id: `${ARB}-spm-${hash(0x9e)}`,
    chainId: ARB, blockNumber: p.block, blockTimestamp: p.ts, txHash: p.tx, logIndex: p.log, reproduce: "x", reproduceGetLogs: "x",
    source: "spm", subject: PAYER, grantee: lc(AGENT), permissionId: hash(0x9e), shape: "a", label: "(a) allowance, per period",
    terms: { account: PAYER, spender: lc(AGENT), token: addr(1), allowance: "1000000", period: 86400, start: Number(T0) - 10, end: Number(T0) + 1_000_000, salt: "0", extraData: "0x" },
    status: "approved", firstSeen: "approval", useCount: 0,
  });
}, 120_000);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

describe("GET /feed", () => {
  for (const dated of [false, true])
    it(`serves the label on each row about a listed account, and on no other${dated ? ", dated too" : ""}`, async () => {
      const b = await get("/feed", dated);
      expect(b.current).toBe(dated ? false : undefined);
      const mine = b.items.filter((i: Row) => i.chainId === ARB && LABEL[i.subject]);
      expect(mine.map((i: Row) => [i.kind, i.subject]).sort()).toEqual([["grant", lc(AGENT)], ["payment", lc(TEST)], ["payment", lc(TEST)]].sort());
      for (const i of mine) expect(i[OWN_SUBJECT_FIELD]).toEqual(own(i.subject));
      const rest = b.items.filter((i: Row) => !mine.includes(i));
      expect(rest.length).toBe(6);
      expect(rest.some((i: Row) => i.chainId === BASE && i.subject === lc(TEST))).toBe(true);
      unlabelled(rest);
    });
});

describe("GET /read/:chainId/:address", () => {
  for (const a of [TEST, AGENT])
    it(`serves ownSubject right after subject for ${a.slice(0, 8)}..., whole, paged, dated and by its 32-byte form`, async () => {
      for (const b of [await get(`/read/${ARB}/${a}`), await get(`/read/${ARB}/${lc(a)}?limit=1`), await get(`/read/${ARB}/0x${"0".repeat(24)}${lc(a).slice(2)}`), await get(`/read/${ARB}/${a}`, true)]) {
        expect(b.subject).toBe(a);
        expect(b.facts.length).toBeGreaterThan(0);
        expect(b[OWN_SUBJECT_FIELD]).toEqual(own(a));
        const keys = Object.keys(b);
        expect(keys[keys.indexOf("subject") + 1]).toBe(OWN_SUBJECT_FIELD);
      }
    });
  it("serves nothing for any other subject whose facts name neither account, nor for the same addresses on another chain", async () => {
    unlabelled(await get(`/read/${ARB}/${addr(6)}`));
    unlabelled(await get(`/read/${ARB}/${addr(23)}`));
    for (const a of [TEST, AGENT]) {
      const b = await get(`/read/${BASE}/${a}`);
      expect(b.facts.length).toBe(1);
      unlabelled(b);
    }
  });
  it("another subject's page: no ownSubject, and ownCounterparties on exactly the facts that name an account, by field", async () => {
    for (const path of [`/read/${ARB}/${OTHER}`, `/read/${ARB}/${OTHER}?limit=50`]) {
      const b = await get(path);
      expect(b).not.toHaveProperty(OWN_SUBJECT_FIELD);
      const at = (n: number) => b.facts.find((f: Row) => f.cite.logIndex === n);
      expect(at(3)[OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "counterparty", address: lc(TEST), ...own(TEST) }]);
      expect(at(4)[OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "writer", address: lc(AGENT), ...own(AGENT) }]);
      expect(at(7)[OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "payee", address: lc(AGENT), ...own(AGENT) }]);
      unlabelled([at(2), at(9)]);
    }
  });
  it("a payer's page: the payee, the permission's grantee and its terms, the delegate and the final receiver", async () => {
    const b = await get(`/read/${ARB}/${PAYER}`);
    const fields = (n: number) => b.facts.find((f: Row) => f.cite.logIndex === n)[OWN_COUNTERPARTIES_FIELD].map((x: Row) => [x.field, lc(x.address), x.label]);
    expect(fields(10)).toEqual([["payee", lc(TEST), own(TEST).label]]);
    expect(fields(12)).toEqual([["delegate", lc(AGENT), own(AGENT).label], ["redeemer", lc(AGENT), own(AGENT).label]]);
    expect(fields(13)).toEqual([["finalReceiver", lc(TEST), own(TEST).label]]);
    expect(fields(14)).toEqual([["grantee", lc(AGENT), own(AGENT).label], [PERMISSION_PARTY_FIELD, lc(AGENT), own(AGENT).label]]);
  });
  it("a listed account's own page labels the other account, never itself again", async () => {
    const b = await get(`/read/${ARB}/${TEST}`);
    expect(b.facts.find((f: Row) => f.cite.tx === TX)[OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "payee", address: lc(AGENT), ...own(AGENT) }]);
    expect(b.facts.flatMap((f: Row) => f[OWN_COUNTERPARTIES_FIELD] ?? []).some((x: Row) => lc(x.address) === lc(TEST))).toBe(false);
  });
  it("a key subject's page: ownCounterparties on the fact that names an account, whole and paged", async () => {
    for (const path of [`/read/${ARB}/${KEY}`, `/read/${ARB}/${KEY}?limit=5`]) {
      const b = await get(path);
      expect(b.subjectForm).toBe("key-or-set");
      expect(b).not.toHaveProperty(OWN_SUBJECT_FIELD);
      expect(b.facts[0][OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "counterparty", address: lc(TEST), ...own(TEST) }]);
    }
  });
});

describe("GET /read/:chainId/tx/:txHash", () => {
  it("labels the fact's subject and its counterparty, whole and paged, and leaves the transaction's other fact alone", async () => {
    for (const path of [`/read/${ARB}/tx/${TX}`, `/read/${ARB}/tx/${TX}?limit=5`]) {
      const { facts } = await get(path);
      expect(facts.length).toBe(2);
      const mine = facts.find((f: Row) => f.subject === lc(TEST));
      expect(mine[OWN_SUBJECT_FIELD]).toEqual(own(TEST));
      expect(mine[OWN_COUNTERPARTIES_FIELD]).toEqual([{ field: "payee", address: lc(AGENT), ...own(AGENT) }]);
      unlabelled(facts.filter((f: Row) => f !== mine));
    }
  });
});

describe("GET /search", () => {
  const search = async (chain: number) => (await get(`/search?chain=${chain}&from=${DAY}&to=${DAY}`)).facts as Row[];
  it("a row about a listed account carries ownSubject, a row naming one as another party ownCounterparties, any other neither", async () => {
    const facts = await search(ARB);
    expect(facts.length).toBe(12);
    const at = (n: number) => facts.find((f) => f.cite.logIndex === n)!;
    for (const [n, a] of [[1, AGENT], [6, TEST], [8, TEST]] as const) expect(at(n)[OWN_SUBJECT_FIELD]).toEqual(own(a));
    const named = Object.fromEntries(facts.filter((f) => f[OWN_COUNTERPARTIES_FIELD]).map((f) => [f.cite.logIndex, f[OWN_COUNTERPARTIES_FIELD].map((x: Row) => [x.field, x.label])]));
    expect(named).toEqual({
      3: [["counterparty", own(TEST).label]],
      4: [["writer", own(AGENT).label]],
      5: [["counterparty", own(TEST).label]],
      7: [["payee", own(AGENT).label]],
      8: [["payee", own(AGENT).label]],
      10: [["payee", own(TEST).label]],
      12: [["delegate", own(AGENT).label], ["redeemer", own(AGENT).label]],
      13: [["finalReceiver", own(TEST).label]],
    });
    unlabelled([at(2), at(9)]);
  });
  it("the same addresses on another chain carry neither", async () => {
    const facts = await search(BASE);
    expect(facts.length).toBe(1);
    unlabelled(facts);
  });
  it("each labelled row is GET /read's fact for the same entry, labels included", async () => {
    const read = (await get(`/read/${ARB}/${OTHER}`)).facts as Row[];
    for (const n of [3, 4, 7]) {
      const { subject: _s, subjectField: _f, subjectForm: _m, ...rest } = (await search(ARB)).find((f) => f.cite.logIndex === n)!;
      expect(rest).toEqual(read.find((f) => f.cite.logIndex === n));
    }
  });
});
