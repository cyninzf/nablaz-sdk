// S240: GET /read notes each record source on its own (src/api/record-coverage.ts). Addresses and start blocks are
// the configured ones (src/chains.ts, from nablaz-protocol deployments/arbitrum-one.json); asOf is any block.
import { describe, expect, it } from "vitest";
import { CHAINS, nablaStart, recordV2Start } from "../../src/chains";
import { recordCoverageNotes, recordSources } from "../../src/api/record-coverage";

const arb = CHAINS[42161]!;
const V1 = "0x80E937f9DEf48060308Ee00EC279d8448d4775b0";
const V2 = "0x2618c4e053E9fA8f02Cb26007Fa3c0E4951F9e57";
const asOf = 529899584n;
const env = {} as NodeJS.ProcessEnv;
const sources = recordSources({
  NablaRecord: arb.nabla.NablaRecord!,
  NablaRecordV2: arb.nabla.NablaRecordV2,
  v1From: nablaStart(arb, env),
  v2From: recordV2Start(arb, env),
  to: asOf,
});

describe("record coverage, per source", () => {
  it("configures both record sources on Arbitrum, V2 from its own deploy block", () => {
    expect(sources.map((s) => [s.name, s.address, s.range.from])).toEqual([
      ["NablaRecord", V1, 516635193],
      ["NablaRecordV2", V2, 524296058],
    ]);
  });

  it("a subject with no entries gets one note per source, each over its own range", () => {
    expect(recordCoverageNotes([], sources)).toEqual([
      `NablaRecord ${V1} entries about this address: nothing indexed (blocks 516635193..${asOf})`,
      `NablaRecordV2 ${V2} entries about this address: nothing indexed (blocks 524296058..${asOf})`,
    ]);
  });

  it("entries from V1 only: V2 is still noted (the merged note went silent here)", () => {
    expect(recordCoverageNotes([{ emitter: V1.toLowerCase() }], sources)).toEqual([
      `NablaRecordV2 ${V2} entries about this address: nothing indexed (blocks 524296058..${asOf})`,
    ]);
  });

  it("entries from V2 only: V1 is noted", () => {
    expect(recordCoverageNotes([{ emitter: V2.toLowerCase() }], sources)).toEqual([
      `NablaRecord ${V1} entries about this address: nothing indexed (blocks 516635193..${asOf})`,
    ]);
  });

  it("entries from both: no record note", () => {
    expect(recordCoverageNotes([{ emitter: V1 }, { emitter: V2.toLowerCase() }], sources)).toEqual([]);
  });

  it("a read below V2's start says so instead of a backwards range", () => {
    const early = recordSources({ NablaRecord: V1, NablaRecordV2: V2, v1From: 516635193, v2From: 524296058, to: 520000000n });
    expect(recordCoverageNotes([], early)[1]).toBe(`NablaRecordV2 ${V2} entries about this address: indexed up to 520000000; source starts at 524296058`);
  });

  it("a chain with no V2 gets only the V1 note", () => {
    expect(recordSources({ NablaRecord: V1, NablaRecordV2: null, v1From: 1, v2From: null, to: 2n }).map((s) => s.name)).toEqual(["NablaRecord"]);
  });
});
