// Saved reads: the end of a permission (src/api/saved-read.ts endedBy). Beside the facts that set a permission, a saved copy
// carries the ones that ended it: a withdrawal that names it, or a stop of the whole account that still holds.

import { describe, expect, it } from "vitest";
import testRead from "../fixtures/test-account-read.json";
import type { Fact } from "../../src/api/read.ts";
import { AUTHORITY_IGNORED } from "../../src/api/read.ts";
import { ENDED_AFTER_PERIOD, ENDED_BEFORE_PERIOD, ENDED_NONE, ENDED_NOT_HELD, ENDED_SETTING_NOT_HELD, buildSavedRead, epochOfUtc, parseSavedReadRequest } from "../../src/api/saved-read.ts";

const sec = (utc: string) => epochOfUtc(utc)!;
const START = sec("2026-10-26T00:00:00Z");
const facts = testRead.facts.map((f, i) => ({ ...f, cite: { ...f.cite, time: String(START + BigInt(i * 60)) } })) as unknown as Fact[];
const kind = (f: Fact) => (f.terms as any).kindName as string;
const set = facts.find((f) => kind(f) === "GRANT_SET")!;
const paid = facts.find((f) => kind(f) === "PAY_AUTHORIZED")!;
const GRANT = String((set.terms as any).writerAuth).toLowerCase();
const id = (f: Fact) => `a:${f.cite.chainId}:${f.cite.tx.toLowerCase()}:${f.cite.logIndex}:${f.source}`;
const hex = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

/** An entry of the same account, `minutes` after its first fact (before it, when negative). */
let made = 0;
const entry = (kindName: string, minutes: number, terms: Record<string, unknown> = {}): Fact =>
  ({
    ...set,
    terms: { ...set.terms, permissionTerms: undefined, kindName, writerAuth: hex(0), policyHash: hex(0), ...terms },
    cite: { ...set.cite, tx: hex(0xe0000 + ++made), logIndex: 0, block: String(BigInt(set.cite.block) + BigInt(minutes * 10)), time: String(START + BigInt(minutes * 60)) },
  }) as Fact;
const stopped = (minutes: number, terms = {}) => entry("KILL_SWITCH", minutes, { counterpartyAuth: hex(1), ...terms });
const lifted = (minutes: number) => entry("KILL_SWITCH", minutes, { counterpartyAuth: hex(0) });
const endsOf = async (fs: Fact[]) => (await save(fs)).groups[0].endedBy.map((e: any) => e.actionId);
const save = async (fs: Fact[], ask: Record<string, unknown> = { kind: "entry", entry: id(paid) }, subject: string = testRead.subject) => {
  const r = await buildSavedRead({
    request: parseSavedReadRequest({ subject, ...ask }) as never,
    now: sec("2026-12-27T00:00:00Z"),
    networks: [{ chainId: 42161, name: "arbitrum", ok: true, checkpoint: { block: "1", time: String(sec("2026-12-27T00:00:00Z")) }, body: { facts: fs } }] as never,
    writerLast: async () => null,
  });
  if ("error" in r) throw new Error(r.error);
  return r.doc as any;
};

describe("a grant that ended", () => {
  it("a later withdrawal is carried in the same form as what set it", async () => {
    const revoked = entry("GRANT_REVOKED", 5000, { writerAuth: GRANT });
    const [g] = (await save([...facts, revoked])).groups;
    expect(g.endedBy).toEqual([{ actionId: id(revoked), inActions: false, eventTime: expect.objectContaining({ time: revoked.cite.time }), fact: JSON.parse(JSON.stringify(revoked)) }]);
    expect(Object.keys(g.endedBy[0]).sort()).toEqual(Object.keys(g.setBy[0]).sort());
    expect(g).not.toHaveProperty("endedByNote");
    expect(g.actions).toEqual([id(paid)]);
  });

  it("none is an empty list, and says up to when", async () => {
    const [g] = (await save(facts)).groups;
    expect(g.endedBy).toEqual([]);
    expect(g.endedByNote).toBe(ENDED_NONE);
  });

  it("a stop of the account is carried while it holds; one that was lifted ended nothing", async () => {
    const [first, again] = [stopped(6000), stopped(7000)];
    expect(await endsOf([again, first, ...facts])).toEqual([id(first)]);
    expect(await endsOf([lifted(6500), first, ...facts])).toEqual([]);
    // Stopped, lifted, stopped: the second stop is the one that holds.
    expect(await endsOf([lifted(6500), again, first, ...facts])).toEqual([id(again)]);
  });

  it("a stop from before the period says so in words of an end, not of a setting", async () => {
    const early = stopped(-5);
    const doc = await save([early, ...facts], { kind: "statement", from: "2026-10-26T00:00:00Z", to: "2026-10-27T00:00:00Z" });
    const g = doc.groups.find((x: any) => x.permission.id === GRANT);
    expect(g.endedBy).toEqual([expect.objectContaining({ actionId: id(early), inActions: false, beforePeriod: true, note: ENDED_BEFORE_PERIOD })]);
    expect(ENDED_BEFORE_PERIOD).toMatch(/^ended before the period/);
  });

  it("a stop from before the grant blocks it too, unless the account has changed its mandate in between", async () => {
    const [early, moved] = [stopped(-5), entry("DEPENDENCY_SET", -3)];
    expect(await endsOf([early, ...facts])).toEqual([id(early)]);
    expect(await endsOf([early, moved, ...facts])).toEqual([]);
    // Another setting of the account is no change of its mandate.
    expect(await endsOf([early, entry("DEPENDENCY_SET", -3, { writerAuth: hex(2) }), ...facts])).toEqual([id(early)]);
    // After it, the grant stays with the old mandate: a lift or a stop at the new one is not about it.
    const [stop, change] = [stopped(6000), entry("DEPENDENCY_SET", 6100)];
    expect(await endsOf([...facts, stop, change, lifted(6200)])).toEqual([id(stop)]);
    expect(await endsOf([...facts, change, stopped(6200)])).toEqual([]);
  });

  it("a withdrawal and a stop are both listed, in the order of their time", async () => {
    const stop = stopped(6000);
    const revoked = entry("GRANT_REVOKED", 5000, { writerAuth: GRANT.toUpperCase().replace("0X", "0x") });
    expect((await save([stop, revoked, ...facts])).groups[0].endedBy.map((e: any) => e.actionId)).toEqual([id(revoked), id(stop)]);
  });

  it("another grant's withdrawal, another writer's word, and an entry that is not the account's authority any more end nothing", async () => {
    const others = [
      entry("GRANT_REVOKED", 5000, { writerAuth: hex(0xbad) }),
      entry("GRANT_REVOKED", 5001, { writerAuth: GRANT, writer: "0x00000000000000000000000000000000000000aa" }),
      entry("GRANT_REVOKED", 5002, { writerAuth: GRANT, authority: AUTHORITY_IGNORED }),
      stopped(5003, { writer: "0x00000000000000000000000000000000000000aa" }),
      stopped(5004, { authority: AUTHORITY_IGNORED }),
    ];
    expect((await save([...facts, ...others])).groups[0].endedBy).toEqual([]);
  });

  it("in a statement, one after the period is kept and says so; one inside is among the actions too", async () => {
    const revoked = entry("GRANT_REVOKED", 60 * 24 * 10, { writerAuth: GRANT }); // Nov 5
    const during = { kind: "statement", from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z" };
    const [g] = (await save([...facts, revoked], during)).groups;
    expect(g.endedBy).toEqual([expect.objectContaining({ inActions: false, afterPeriod: true, note: ENDED_AFTER_PERIOD })]);
    const [h] = (await save([...facts, revoked], { ...during, to: "2026-12-01T00:00:00Z" })).groups;
    expect(h.endedBy).toEqual([expect.objectContaining({ actionId: id(revoked), inActions: true })]);
    expect(h.endedBy[0]).not.toHaveProperty("afterPeriod");
  });

  it("without the setting in the read: a withdrawal by name and a stop still count, and an empty list promises nothing", async () => {
    const without = facts.filter((f) => f !== set);
    expect((await save(without)).groups[0]).toMatchObject({ setBy: [], endedBy: [], endedByNote: ENDED_SETTING_NOT_HELD });
    const stop = stopped(6000);
    expect(await endsOf([...without, stop])).toEqual([id(stop)]);
  });
});

describe("other permissions", () => {
  const P = hex(0x5e);
  const spm = (source: string, minutes: number, terms: Record<string, unknown>) => ({ ...entry("x", minutes), source, terms: { subject: testRead.subject, permissionId: P, ...terms } }) as Fact;
  const use = spm("coinbase:spend_permission_payment", 20, {});
  const ask = { kind: "entry", entry: id(use) };

  it("a spend permission's revocation, also when it is the first log that named the permission", async () => {
    const approved = spm("coinbase:spend_permission", 10, { status: "approved", currentStatus: "revoked" });
    const revoked = spm("coinbase:spend_permission_revocation", 30, { event: "revoked" });
    const [g] = (await save([approved, use, revoked], ask)).groups;
    expect([g.setBy.length, g.endedBy.map((e: any) => e.actionId)]).toEqual([1, [id(revoked)]]);
    const first = spm("coinbase:spend_permission", 30, { status: "revoked", currentStatus: "revoked" });
    expect((await save([use, first], ask)).groups[0].endedBy.map((e: any) => e.actionId)).toEqual([id(first)]);
    // A stop of a NablaZ account says nothing about a spend permission.
    expect((await save([approved, use, stopped(40)], ask)).groups[0].endedBy).toEqual([]);
  });

  it("an off-chain writer's policy and a delegation: the reader holds no fact that ends one, so the empty list says it cannot tell", async () => {
    const closed = { ...entry("ACTION_STATEMENT", 5, { policyHash: hex(0x77), policyVersion: "1", occurredAt: null }) } as Fact;
    // The same writer's later entry that calls itself a withdrawal is not one: the record keeps those kinds for accounts.
    const claims = entry("GRANT_REVOKED", 9, { policyHash: hex(0x77), policyVersion: "1", occurredAt: null });
    expect((await save([closed, claims], { kind: "entry", entry: id(closed) })).groups[0]).toMatchObject({ permission: { kind: "policy" }, endedBy: [], endedByNote: ENDED_NOT_HELD });
    const redeemed = { ...spm("metamask:delegation_payment", 5, {}) } as Fact;
    expect((await save([redeemed], { kind: "entry", entry: id(redeemed) })).groups[0]).toMatchObject({ permission: { kind: "metamask-delegation" }, endedBy: [], endedByNote: ENDED_NOT_HELD });
  });
});
