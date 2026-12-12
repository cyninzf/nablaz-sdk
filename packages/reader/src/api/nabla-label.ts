// S251 A4: the NablaZ account label, served only (src/api/**, outside Ponder's build id). Indexing keeps the label
// strings and the shapes it stores (src/labels.ts: LABEL, shapeOfDelegation, SPM_LABEL, attestationLabel) and the
// initial-mandate rule its handlers use (initialMandateOf); everything here is computed at read time.

import type { Address, Hex } from "viem";
import { CURRENT_ACCOUNT_IMPL_LINEAGE, LABEL, NABLA_ACCOUNT_BOOTSTRAP, initialMandateOf } from "../labels.ts";

// ── (f) self-statement ─────────────────────────────────────────────

/** Says who wrote the entry (the subject itself), not what the entry claims. */
export function selfStatementLabel(writer: Address): string {
  return LABEL.f(writer);
}

/**
 * The sub-label "within mandate by construction" only when the implementation is in the currentAccountImpl
 * lineage per its Upgraded events and dependencies().mandate's code hash is a canonical CAM's: V4's, or V5's
 * (G1-B; NablaAccountV3_2 pins V5 as its mandate, so every V3_2 account carries it).
 */
export type NablaCanonicalInput = {
  /** Every implementation the account has had, per Upgraded events, oldest first. */
  implementations: readonly Address[];
  /** Implementations ProtocolConfig has published as currentAccountImpl. Default: CURRENT_ACCOUNT_IMPL_LINEAGE. */
  lineage?: readonly Address[];
  /** The factory's bootstrap implementation: allowed only as the first Upgraded of an account. Default: NABLA_ACCOUNT_BOOTSTRAP. */
  bootstrap?: Address;
  /** extcodehash of dependencies().mandate, or null if it could not be read. */
  mandateCodeHash: Hex | null;
  /** extcodehash of each canonical CAM with code at the read block: V4, and V5 from its deployment on. */
  canonicalMandateCodeHashes: readonly Hex[];
};

export type NablaLabel = { shape: "a" | "c"; label: string; canonicalImpl: boolean; reason?: string };

export function canonicalLineage(x: Pick<NablaCanonicalInput, "implementations" | "lineage" | "bootstrap">): { ok: boolean; reason?: string } {
  const lineage = new Set((x.lineage ?? CURRENT_ACCOUNT_IMPL_LINEAGE).map((a) => a.toLowerCase()));
  const bootstrap = (x.bootstrap ?? NABLA_ACCOUNT_BOOTSTRAP).toLowerCase();
  if (x.implementations.length === 0) return { ok: false, reason: "no Upgraded event seen for the account" };
  for (const [i, impl] of x.implementations.entries()) {
    if (i === 0 && impl.toLowerCase() === bootstrap) continue;
    if (!lineage.has(impl.toLowerCase())) return { ok: false, reason: `implementation ${impl} is not in the currentAccountImpl lineage` };
  }
  if (x.implementations.length === 1 && x.implementations[0]!.toLowerCase() === bootstrap)
    return { ok: false, reason: "the account never left its bootstrap implementation" };
  return { ok: true };
}

/** True when the mandate's code hash is one of the canonical CAMs' (V4, V5). */
export function isCanonicalMandate(mandateCodeHash: Hex | null, canonical: readonly Hex[]): boolean {
  return mandateCodeHash !== null && canonical.some((h) => h.toLowerCase() === mandateCodeHash.toLowerCase());
}

export function nablaLabel(x: NablaCanonicalInput): NablaLabel {
  const lin = canonicalLineage(x);
  if (!lin.ok) return { shape: "c", label: LABEL.c, canonicalImpl: false, reason: lin.reason };
  if (x.mandateCodeHash === null)
    return { shape: "c", label: LABEL.c, canonicalImpl: true, reason: "dependencies().mandate could not be read" };
  if (!isCanonicalMandate(x.mandateCodeHash, x.canonicalMandateCodeHashes))
    return { shape: "c", label: LABEL.c, canonicalImpl: true, reason: "dependencies().mandate code hash is neither CAM V4's nor CAM V5's" };
  return { shape: "a", label: LABEL.withinMandate, canonicalImpl: true };
}

// ── S251: the NablaZ label at a fact's own position ────────────────

/** A log's position: block, then log index. */
export type LogPosition = { block: bigint; logIndex: number };
const strictlyBefore = (p: LogPosition, at: LogPosition) => p.block < at.block || (p.block === at.block && p.logIndex < at.logIndex);

/**
 * What the label at any position is computed from, all from the indexed record but the code hashes: the account's
 * Upgraded events and its counted DEPENDENCY_SET (field 0) entries, oldest first; the initial-mandate rule's
 * addresses; each candidate mandate's code hash (read once per address); the canonical CAMs' code hashes.
 */
export type LabelHistory = {
  upgrades: readonly (LogPosition & { implementation: Address })[];
  mandates: readonly (LogPosition & { mandate: Address })[];
  initial: { bootstrap?: Address; accountV3_2: Address; camV4: Address; camV5: Address };
  /** S251 B2: the mandate's runtime code hash at the labelled log's own block, never at the read block. */
  codeHashOf: (mandate: Address, at: LogPosition) => Hex | null;
  canonicalMandateCodeHashes: readonly Hex[];
  lineage?: readonly Address[];
};

/**
 * S251: the account's NablaZ label as it stood at one log, not at the read block: the implementations its Upgraded
 * events named before that log, and the mandate then in force (its latest counted DEPENDENCY_SET before the log, else
 * the one it was initialized with, initialMandateOf). Same rule as nablaLabel, at that position.
 */
export function nablaLabelAt(h: LabelHistory, at: LogPosition): NablaLabel {
  const implementations = h.upgrades.filter((u) => strictlyBefore(u, at)).map((u) => u.implementation);
  const mandate = mandateAt(h, at);
  return nablaLabel({ implementations, lineage: h.lineage, bootstrap: h.initial.bootstrap, mandateCodeHash: h.codeHashOf(mandate, at), canonicalMandateCodeHashes: h.canonicalMandateCodeHashes });
}

/** The mandate in force at a log: the latest counted DEPENDENCY_SET before it, else the initial one (initialMandateOf). */
export function mandateAt(h: Pick<LabelHistory, "upgrades" | "mandates" | "initial">, at: LogPosition): Address {
  const dep = [...h.mandates].reverse().find((m) => strictlyBefore(m, at));
  return dep ? dep.mandate : initialMandateOf(h.upgrades.filter((u) => strictlyBefore(u, at)).map((u) => u.implementation), h.initial);
}
