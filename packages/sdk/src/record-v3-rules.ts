// NablaRecordV3 reader rules, from logs alone (nablaz-protocol docs/architecture/record-v3.md §7 R5, R9 and the
// client handoff C6–C8, at #381 head 94ff2c87). Pure: no I/O, no contract reads.
//
// C6, as ruled:
//   - OBLIGATION_OPENED: the record assigns ref = keccak256(abi.encode(emitter, subject, seq)); its writer is the opener.
//   - A linked OBLIGATION_CLOSED (ref ≠ 0) lands only if the ref is OPEN, about the same subject, and its writer is the
//     opener. Exactly one per obligation. writerAuth = OPENER_CLOSE marks "no consent was used", never a path.
//   - REPAY never closes. A linked REPAY is a statement that a repayment happened; the status stays OPEN.
//   - A ref-0 OBLIGATION_CLOSED or REPAY is an unlinked statement by its writer: it moves no state, closes nothing.
// C7: only a linked close by the opener closes. Never infer closure from amounts, time, a consent's revocation or
// expiry, or AuthorityEpochAdvanced. Logs that break an onchain-enforced rule are not this record's: refuse to render.

import { encodeAbiParameters, keccak256, stringToHex, type Address, type Hex } from "viem";

/** keccak256("OPENER_CLOSE"): the writerAuth the record emits on closeObligation / closeObligationSigned (C4, C6). */
export const OPENER_CLOSE: Hex = keccak256(stringToHex("OPENER_CLOSE"));

const K = (n: string): Hex => keccak256(stringToHex(n));
export const KIND_OBLIGATION_OPENED = K("OBLIGATION_OPENED");
export const KIND_REPAY = K("REPAY");
export const KIND_OBLIGATION_CLOSED = K("OBLIGATION_CLOSED");

const lc = (h: Hex) => h.toLowerCase() as Hex;
const isZero = (h: Hex) => /^0x0*$/i.test(h);

/** obligationRefFor(subject, seq) on the V3 emitter: keccak256(abi.encode(emitter, subject, seq)) (C6). */
export function obligationRefFor(emitter: Address, subject: Hex, seq: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }, { type: "uint64" }], [emitter, subject, seq]));
}

/** The RecordEntryV3 fields the obligation rules read: topic1 subject, topic2 kind, topic3 writer, word 8 ref, word 17 seq. */
export type V3EntryLog = {
  blockNumber: bigint;
  logIndex: number;
  subject: Hex;
  kind: Hex;
  writer: Hex;
  writerAuth: Hex;
  obligationRef: Hex;
  amount: bigint;
  seq: bigint;
};

export type EntryPointer = { blockNumber: bigint; logIndex: number; seq: bigint; writer: Hex };

export type Obligation = {
  ref: Hex;
  subject: Hex;
  opener: Hex;
  opened: EntryPointer & { amount: bigint };
  status: "OPEN" | "CLOSED";
  /** The one linked close, by the opener. */
  closed: (EntryPointer & { openerCloseMarker: boolean }) | null;
  /** Linked REPAY statements, in log order. They never change the status. */
  repayments: (EntryPointer & { amount: bigint })[];
};

/** A ref-0 REPAY or OBLIGATION_CLOSED: a statement on the subject's timeline, attached to no obligation. */
export type UnlinkedStatement = EntryPointer & { subject: Hex; kind: "REPAY" | "OBLIGATION_CLOSED"; amount: bigint };

export type ObligationsResult =
  | { ok: true; obligations: Map<Hex, Obligation>; unlinked: UnlinkedStatement[] }
  | { ok: false; refused: string; at: { blockNumber: bigint; logIndex: number } };

/**
 * C7: obligation status from one V3 emitter's RecordEntryV3 logs. Orders by (block, logIndex) itself. With `emitter`,
 * each OPENED ref is also recomputed from (emitter, subject, seq) as the integrity check C7.2 allows.
 * Any log that breaks a rule the record enforces onchain (a close not by the opener, a second close, a link to an
 * unknown, closed or other-subject obligation) refuses the whole set rather than choosing (C7.3).
 */
export function obligationsFromV3Logs(logs: readonly V3EntryLog[], opts: { emitter?: Address } = {}): ObligationsResult {
  const sorted = [...logs].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  const obligations = new Map<Hex, Obligation>();
  const unlinked: UnlinkedStatement[] = [];
  for (const l of sorted) {
    const kind = lc(l.kind);
    const at = { blockNumber: l.blockNumber, logIndex: l.logIndex };
    const ptr: EntryPointer = { blockNumber: l.blockNumber, logIndex: l.logIndex, seq: l.seq, writer: lc(l.writer) };
    const refuse = (why: string): ObligationsResult => ({ ok: false, refused: why, at });
    if (kind === KIND_OBLIGATION_OPENED) {
      const ref = lc(l.obligationRef);
      if (isZero(ref)) return refuse("OBLIGATION_OPENED with ref 0: the record always assigns a ref");
      if (opts.emitter && lc(obligationRefFor(opts.emitter, l.subject, l.seq)) !== ref) return refuse("OBLIGATION_OPENED ref does not recompute from (emitter, subject, seq)");
      if (obligations.has(ref)) return refuse("a second OBLIGATION_OPENED for one ref");
      obligations.set(ref, { ref, subject: lc(l.subject), opener: lc(l.writer), opened: { ...ptr, amount: l.amount }, status: "OPEN", closed: null, repayments: [] });
      continue;
    }
    if (kind !== KIND_REPAY && kind !== KIND_OBLIGATION_CLOSED) continue;
    const name = kind === KIND_REPAY ? "REPAY" : "OBLIGATION_CLOSED";
    if (isZero(l.obligationRef)) {
      unlinked.push({ ...ptr, subject: lc(l.subject), kind: name, amount: l.amount });
      continue;
    }
    const o = obligations.get(lc(l.obligationRef));
    if (!o) return refuse(`linked ${name} names a ref this emitter never opened`);
    if (o.subject !== lc(l.subject)) return refuse(`linked ${name} is about a different subject than the obligation`);
    if (o.status !== "OPEN") return refuse(`linked ${name} after the obligation closed`);
    if (name === "REPAY") {
      o.repayments.push({ ...ptr, amount: l.amount });
      continue;
    }
    if (lc(l.writer) !== o.opener) return refuse("linked OBLIGATION_CLOSED whose writer is not the opener");
    o.status = "CLOSED";
    o.closed = { ...ptr, openerCloseMarker: lc(l.writerAuth) === OPENER_CLOSE };
  }
  return { ok: true, obligations, unlinked };
}

// ── Authority epoch (R5, C8) ─────────────────────────────────────────

/** The four signature types bound to an authority epoch (C8). SignedEntry and SetChange are nonce-bound and are not. */
export const EPOCH_BOUND_TYPES = ["ConsentV3", "RevokeConsent", "ConsentedEntry", "OpenerClose"] as const;

/**
 * R5: a subject's authority epoch from logs. A key or set subject: the number of its SignerSetChanged events. An
 * address subject: the last AuthorityEpochAdvanced epoch, 0 if none. AuthorityEpochAdvanced never names a key or set.
 */
export function authorityEpochFromLogs(
  s: { form: "address"; epochAdvances: readonly { blockNumber: bigint; logIndex: number; epoch: bigint }[] } | { form: "key-or-set"; signerSetChanges: number },
): bigint {
  if (s.form === "key-or-set") return BigInt(s.signerSetChanges);
  let last: { blockNumber: bigint; logIndex: number; epoch: bigint } | null = null;
  for (const e of s.epochAdvances) {
    if (!last || e.blockNumber > last.blockNumber || (e.blockNumber === last.blockNumber && e.logIndex > last.logIndex)) last = e;
  }
  return last ? last.epoch : 0n;
}

/**
 * C8: what an AuthorityEpochAdvanced means, for display. An authority event, never a revocation, a key change or a
 * record entry: no seq moves, registered consents stay usable within their terms, open obligations stay open, past
 * entries stand, and a pending SignedEntry is not cancelled.
 */
export const AUTHORITY_EPOCH_ADVANCED_MEANING =
  "Signatures this subject gave before this point and never submitted no longer work (consents and revokes it signed as subject, consented entries it signed as writer, opener closes it signed as opener). Nothing on the record changed.";

