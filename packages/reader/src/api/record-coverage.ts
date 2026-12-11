// S240: per-source coverage notes for the two record sources (NablaRecord, NablaRecordV2). Both have been indexed
// since the G1 schema bundle (R-S221-4: one RecordEntry handler, rows told apart by `emitter`), but GET /read said
// one merged "NablaRecord entries" note, ranged from the NablaZ start block: it never named NablaRecordV2, and it went
// silent about V2 whenever V1 had entries. Here each record source gets its own R-S190-5 note, over its own indexed
// range. API layer only (src/api/** is outside Ponder's build id): the rows are the ones /read already selects for
// the subject, split by emitter in memory, so no new query path.

import { getAddress, type Address } from "viem";
import { rangeNote, type IndexedRange } from "../read";
import { deploymentQualifier, type RecordV3Deployment } from "./record-v3-deployment";

export type RecordSource = { name: "NablaRecord" | "NablaRecordV2" | "NablaRecordV3"; address: Address; range: IndexedRange; deployment?: RecordV3Deployment };

/**
 * The record sources configured on a NablaZ chain, in deploy order; V2 and V3 only where the chain has one. V3 (S248)
 * is a second emitter beside V2, noted on its own like the others; `v3Deployment` is what the chain shows at the read's
 * block (src/api/record-v3-deployment.ts), and the note says so unless the record is deployed there.
 */
export function recordSources(x: {
  NablaRecord: Address;
  NablaRecordV2: Address | null;
  v1From: number | null;
  v2From: number | null;
  to: bigint;
  NablaRecordV3?: Address | null;
  v3From?: number | null;
  v3Deployment?: RecordV3Deployment;
}): RecordSource[] {
  const out: RecordSource[] = [{ name: "NablaRecord", address: getAddress(x.NablaRecord), range: { from: x.v1From, to: x.to } }];
  if (x.NablaRecordV2) out.push({ name: "NablaRecordV2", address: getAddress(x.NablaRecordV2), range: { from: x.v2From, to: x.to } });
  if (x.NablaRecordV3)
    out.push({ name: "NablaRecordV3", address: getAddress(x.NablaRecordV3), range: { from: x.v3From ?? null, to: x.to }, ...(x.v3Deployment ? { deployment: x.v3Deployment } : {}) });
  return out;
}

/** One note per record source with no entry about the subject (R-S189-6: never omitted); none for a source that has one. */
export function recordCoverageNotes(rows: { emitter: string }[], sources: RecordSource[]): string[] {
  const seen = new Set(rows.map((r) => r.emitter.toLowerCase()));
  return sources
    .filter((s) => !seen.has(s.address.toLowerCase()))
    .map((s) => rangeNote(`${s.name} ${s.address}${deploymentQualifier(s.deployment)} entries about this address`, s.range));
}
