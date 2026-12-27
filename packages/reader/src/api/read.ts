// GET /read assembly: pure functions from indexed rows and state reads to the response. No I/O; the
// queries and state reads are in src/api/index.ts. Rulings: R-D2B-1 (cite + reproduce on every fact),
// R-D2B-4 (authorization chain per payment), R-D2B-6 (batch-aware counts), R-S189-3 AMENDED 2/3 (labels),
// R-S189-4 AMENDED 2 (controller, self-dealing), R-S189-5 (a redemption is not a payment), R-S189-6
// (nothing indexed is reported as such; R-S190-5/6 wording), s3 §6.4a reader note (exposure).

import { getAddress, type Address, type Hex } from "viem";
import { LABEL, SPM_LABEL, attestationLabel } from "../labels.ts";
import { selfStatementLabel, type NablaLabel } from "./nabla-label.ts";
import { AUTHORIZATION_USED_TOPIC, castLogs } from "../derive.ts";
import { RPC_VAR, render } from "../oneliners.ts";
import { NOT_CHECKED_BEFORE } from "../verified-root.ts";
import { AUTHORITY_EPOCH_ADVANCED_MEANING, OPENER_CLOSE_NOTE, P256_WEBAUTHN_KEY_TYPE, authorityEpochFromLogs, isOpenerCloseMarker, verifierOf, webPublicKeyId } from "../record-v3.ts";
import type { PermissionExposure } from "./permission-exposure.ts";
import { GRANT_NOT_IN_ANSWER, allNotRead, delegationTerms, emptyTermsContext, spmTerms, type LogSource, type TermsContext } from "./permission-terms.ts";

/** R-S189-4: the fixed sentence, verbatim (s3 §6.4a). */
export const SELF_DEALING_SENTENCE = "A payee controlled by the same person under another key cannot be detected from chain data.";

/** s3 §6.4a reader note, outstanding authorizations (R-B0-1): a disclosed limit, not a number. */
export const OUTSTANDING_AUTHORIZATIONS =
  "Outstanding authorizations can exist. Each one is bounded by the vault balance and expires at its own validBefore. Unsettled authorizations are not observable onchain.";

export const NOT_DETERMINABLE = "not determinable";

/** R-S190-5: a redemption with no same-transaction Transfer, stated as the fact. */
/** S251 A1: a redemption's own executions are its batch's window, not the whole tx (src/delegation.ts redemptionWindow). */
export const NO_TRANSFER = "no ERC-20 Transfer from the delegator in this redemption's executions, save any to the zero address (tokens destroyed, as when WETH is withdrawn); not a payment (R-S189-5)";
/** S254 relay 5, item 5: Transfers stored against this redemption that set no movement flag (R12: paired with an
 *  EIP-3009 authorization; R14: a self-transfer). They are its, but do not establish that it moved tokens. */
export const TRANSFER_NOT_ESTABLISHED =
  "the delegator's ERC-20 Transfers in this redemption's executions do not establish that this redemption moved tokens; see the delegation_payment facts in this tx";
/** S251 A1: the delegator's Transfers in the batch went to another redemption of the batch, or are ambiguous, or are
 *  of zero amount. Only for those rows (S254 relay 5, item 5). */
export const TRANSFER_NOT_THIS_REDEMPTION =
  "the delegator's ERC-20 Transfers in this redemption's executions are not shown to have moved tokens for it: each is assigned to another redemption of the same batch, is ambiguous, or is of zero amount; see the delegation_payment facts in this tx";
/** R11 (S253): the root failed the verified-account rule, so none of its Transfers in the window is paired. */
export const UNVERIFIED_ROOT_TRANSFERS =
  "the delegator's ERC-20 Transfers in this redemption's executions are paired with no redemption: the account it ran from did not pass the verified-account check (R11); see the delegation_payment facts in this tx";
/** S251 A1: an ambiguous delegation payment names no permission; the read says which redemptions it could be. */
export const ambiguousPayment = (candidates: number[]) =>
  `${NOT_DETERMINABLE}: the evidence does not identify which redemption made this Transfer (RedeemedDelegation log${candidates.length === 1 ? "" : "s"} ${candidates.join(", ")} in this tx); no permission is assigned`;

/** S251 A1 R5: a redemption with a "possible" Transfer stored against it; never says it moved tokens. */
export const POSSIBLY_MOVED =
  "a Transfer in this redemption's executions is stored against it as possible: no other redemption of the batch is left for it, but its attribution to this redemption is unproven, so it is not shown that this redemption moved tokens; the delegation_payment facts in this tx say why";
/** S251 A1 exclusion rules (R3): one redemption is left, but its terms do not name the Transfer: no permission. */
export const possiblePayment = (redemption: number) =>
  `${NOT_DETERMINABLE}: RedeemedDelegation log ${redemption} is the one redemption in this batch whose terms do not rule this Transfer out, but its terms do not name it; no permission is assigned`;
/** R15 (#65 second re-check): why an exact match is not proven attribution (src/delegation.ts UnprovenBasis). */
export const UNPROVEN_BASIS: Record<string, string> = {
  "unverified-token": "the token is not on the verified-standard list at this block, so its Transfer log is not shown to be exactly what the call did",
  "zero-amount": "the amount is zero",
  eip3009: "an EIP-3009 AuthorizationUsed in this tx is paired with this Transfer, so the payer's signed authorization can have moved it",
  "self-transfer": "the payer and the payee are the same address",
};
/** R15: one redemption is left and its terms name the Transfer exactly, but attribution is unproven: no permission. */
export const unprovenPayment = (redemption: number, basis: string) =>
  `${NOT_DETERMINABLE}: RedeemedDelegation log ${redemption} is the one redemption in this batch whose terms do not rule this Transfer out, and its terms match it exactly, but attribution is unproven: ${UNPROVEN_BASIS[basis] ?? basis}; no permission is assigned`;

/** R11 (S253): why a redemption's root account failed the verified-account rule, one sentence per check
 *  (src/verified-root.ts R11Reason). */
export const R11_REASON: Record<string, string> = {
  "unlisted-code": "the account's code is not on the verified list",
  "code-changed": "the reader could not establish which account code ran",
  upgraded: "the account was upgraded in that transaction",
  "try-mode": "the call ran in try mode",
  incomplete: "the check could not be completed",
};
const r11Reason = (code: unknown) => R11_REASON[String(code)] ?? R11_REASON.incomplete!;
/** A redemption below the block its chain is checked from (src/verified-root.ts NOT_CHECKED_BEFORE): not a failed
 *  check. Null for every other reason. */
const notCheckedBefore = (code: unknown, chainId: unknown) => (code === "not-checked" ? `not checked before block ${NOT_CHECKED_BEFORE[Number(chainId)] ?? "?"}` : null);
/** R11: the redemption's own line: its terms are not read. */
export const unverifiedRedemption = (code: unknown, chainId?: unknown) =>
  notCheckedBefore(code, chainId) !== null
    ? `${NOT_DETERMINABLE}: ${notCheckedBefore(code, chainId)}; its delegation's terms are not read and no Transfer is paired with it`
    : `${NOT_DETERMINABLE}: the account this redemption ran from did not pass the verified-account check (R11): ${r11Reason(code)}; its delegation's terms are not read and no Transfer is paired with it`;
/** R11: a Transfer from a root that failed the rule names no permission and no redemption. */
export const unverifiedRootPayment = (candidates: number[], code: unknown, chainId?: unknown) =>
  notCheckedBefore(code, chainId) !== null
    ? `${NOT_DETERMINABLE}: ${notCheckedBefore(code, chainId)}; no redemption and no permission is assigned`
    : `${NOT_DETERMINABLE}: the account that sent this Transfer ran the redemption${candidates.length === 1 ? "" : "s"} at RedeemedDelegation log${candidates.length === 1 ? "" : "s"} ${candidates.join(", ")} in this tx, and did not pass the verified-account check (R11): ${r11Reason(code)}; no redemption and no permission is assigned`;
/** R11: a permission first seen in a redemption that failed the rule. */
export const unverifiedPermission = (code: unknown, chainId?: unknown) =>
  notCheckedBefore(code, chainId) !== null
    ? `${NOT_DETERMINABLE}: first seen in a redemption ${notCheckedBefore(code, chainId)}; its terms are not read`
    : `${NOT_DETERMINABLE}: first seen in a redemption whose account did not pass the verified-account check (R11): ${r11Reason(code)}; its terms are not read`;

/** A source's indexed range: from its start block to the block the read is taken at. */
export type IndexedRange = { from: number | null; to: bigint };

/**
 * R-S190-5 / R-S190-6: "nothing indexed (blocks X..Y)" for a source that returned nothing; while the indexer
 * is still below the source's start block, "indexed up to X; source starts at Y". Never a backwards range.
 */
export function rangeNote(text: string, r: IndexedRange): string {
  if (r.from !== null && BigInt(r.from) > r.to) return `${text}: indexed up to ${r.to}; source starts at ${r.from}`;
  return `${text}: nothing indexed (blocks ${r.from ?? "?"}..${r.to})`;
}

type Row = Record<string, any>;

export type Fact = {
  source: string;
  label: string;
  shape: string;
  terms: Record<string, unknown>;
  cite: Cite;
  reproduce: string;
};

/** A log's citation. `time` (S251): its block's timestamp, epoch seconds, on every row that carries one. */
export type Cite = { chainId: number; block: string; time?: string; tx: Hex; logIndex: number };

const cite = (r: Row): Cite => ({
  chainId: r.chainId as number,
  block: String(r.blockNumber),
  ...(r.blockTimestamp === null || r.blockTimestamp === undefined ? {} : { time: String(r.blockTimestamp) }),
  tx: r.txHash as Hex,
  logIndex: r.logIndex as number,
});
const lc = (a: string) => a.toLowerCase();
const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && lc(a) === lc(b);
const str = (v: unknown) => (typeof v === "bigint" ? v.toString() : v);
const plain = (r: Row, keys: string[]) => Object.fromEntries(keys.map((k) => [k, str(r[k])]));

// ── Controller (R-S189-4 AMENDED 2) ─────────────────────────────────

export type ControllerInput = {
  /** CONTROLLER_ROTATED record entries about the account (any writer). */
  rotations: Row[];
  /** The permanent factory's own AccountCreated owner, or null if the account was not created there. */
  factoryOwner: Address | null;
  /** The account's implementation is in the currentAccountImpl lineage. */
  canonicalImpl: boolean;
};

export type Controller = { controller: Address; from: "CONTROLLER_ROTATED" | "AccountCreated"; cite?: ReturnType<typeof cite> } | { controller: null; reason: string };

/** controller(account) at `block`: the latest self-written CONTROLLER_ROTATED, else the factory's owner. */
export function controllerAt(account: Address, block: bigint, x: ControllerInput): Controller {
  if (!x.canonicalImpl) return { controller: null, reason: `${NOT_DETERMINABLE}: implementation is not in the currentAccountImpl lineage` };
  const own = x.rotations
    .filter((r) => same(r.subject, account) && same(r.writer, account) && BigInt(r.blockNumber) <= block)
    .sort((a, b) => (BigInt(a.blockNumber) === BigInt(b.blockNumber) ? a.logIndex - b.logIndex : BigInt(a.blockNumber) < BigInt(b.blockNumber) ? -1 : 1));
  const last = own.at(-1);
  // A rotation to a key or set id (32 bytes) names no address, and the controller before it is no longer the controller.
  if (last && String(last.counterparty).length !== 42) return { controller: null, reason: `${NOT_DETERMINABLE}: the latest CONTROLLER_ROTATED names a 32-byte id, not an address` };
  if (last) return { controller: getAddress(last.counterparty), from: "CONTROLLER_ROTATED", cite: cite(last) };
  if (x.factoryOwner) return { controller: getAddress(x.factoryOwner), from: "AccountCreated" };
  return { controller: null, reason: `${NOT_DETERMINABLE}: no AccountCreated from the permanent factory` };
}

// ── Self-dealing (R-D2B-3 as superseded by R-S189-4) ────────────────

export type Payment = { payee: Address; token: Address; value: bigint; block: bigint; cite: ReturnType<typeof cite> };

export type SelfDealingInput = {
  subject: Address;
  subjectController: ControllerInput;
  payments: Payment[];
  /** Per payee that is a NablaZ account on this chain: its controller input. */
  payeeControllers: Map<string, ControllerInput>;
  /** Payees that are the subject of at least one record entry. */
  payeesWithRecord: Set<string>;
};

export function selfDealing(x: SelfDealingInput) {
  const notes: string[] = [];
  const settlements = x.payments.length;
  const distinct = new Set(x.payments.map((p) => lc(p.payee))).size;
  if (!x.subjectController.canonicalImpl) {
    return {
      result: {
        distinctCounterparties: distinct,
        settlements,
        controller: NOT_DETERMINABLE,
        shareToSameController: null,
        shareToCounterpartiesWithoutRecord: null,
        sentence: SELF_DEALING_SENTENCE,
      },
      notes: [`controller history: ${NOT_DETERMINABLE} (implementation is not in the currentAccountImpl lineage); shares omitted`],
    };
  }
  // Shares are per token: values in different tokens are never summed.
  const byToken = new Map<string, { total: bigint; same: bigint; noRecord: bigint; undetermined: bigint }>();
  for (const p of x.payments) {
    const t = byToken.get(lc(p.token)) ?? { total: 0n, same: 0n, noRecord: 0n, undetermined: 0n };
    t.total += p.value;
    if (!x.payeesWithRecord.has(lc(p.payee))) t.noRecord += p.value;
    const payeeIn = x.payeeControllers.get(lc(p.payee));
    if (payeeIn) {
      const mine = controllerAt(x.subject, p.block, x.subjectController);
      const theirs = controllerAt(p.payee, p.block, payeeIn);
      if (mine.controller === null || theirs.controller === null) t.undetermined += p.value;
      else if (same(mine.controller, theirs.controller)) t.same += p.value;
    }
    byToken.set(lc(p.token), t);
  }
  const share = (n: bigint, d: bigint) => ({ value: n.toString(), total: d.toString(), share: d === 0n ? null : Number((n * 1_000_000n) / d) / 1_000_000 });
  const shareToSameController: Record<string, unknown> = {};
  const shareToCounterpartiesWithoutRecord: Record<string, unknown> = {};
  for (const [token, t] of byToken) {
    shareToSameController[token] = { ...share(t.same, t.total), ...(t.undetermined > 0n ? { notDeterminableValue: t.undetermined.toString() } : {}) };
    shareToCounterpartiesWithoutRecord[token] = share(t.noRecord, t.total);
    if (t.undetermined > 0n) notes.push(`same-controller share for ${token}: ${t.undetermined} paid to NablaZ accounts whose controller is ${NOT_DETERMINABLE}`);
  }
  if (settlements === 0) notes.push("no settled payment from this account in the indexed range");
  const c = controllerAt(x.subject, BigInt(Number.MAX_SAFE_INTEGER), x.subjectController);
  return {
    result: {
      distinctCounterparties: distinct,
      settlements,
      controller: c.controller ?? NOT_DETERMINABLE,
      shareToSameController,
      shareToCounterpartiesWithoutRecord,
      sentence: SELF_DEALING_SENTENCE,
    },
    notes,
  };
}

// ── Exposure (s3 §6.4a reader note) ─────────────────────────────────

export type ExposureGrant = {
  grantId: Hex;
  token: Address;
  /**
   * S261: the grant's three facts for this token (src/api/permission-exposure.ts): used, status, remaining as of the
   * read block. Never the mandate's own allowances[i].remaining, which is not reduced for expiry or revocation.
   */
  facts: PermissionExposure;
  vault: Address | null;
  vaultBalance: bigint | null;
};

export function exposure(canonicalMandate: boolean, grants: ExposureGrant[], asOfBlock: bigint) {
  if (!canonicalMandate)
    return {
      result: { computable: false, reason: `${NOT_DETERMINABLE}: dependencies().mandate is neither CAM V4 nor CAM V5 by code hash`, outstandingAuthorizations: OUTSTANDING_AUTHORIZATIONS },
      notes: [`exposure: ${NOT_DETERMINABLE} (mandate is neither CAM V4 nor CAM V5 by code hash)`],
    };
  const rows = grants.map((g) => {
    const r = g.facts.remaining as { units?: string };
    const remaining = typeof r.units === "string" ? BigInt(r.units) : null;
    return {
      grantId: g.grantId,
      token: g.token,
      permission: g.facts.permission,
      status: g.facts.status,
      used: g.facts.used,
      remaining: g.facts.remaining,
      limits: g.facts.limits,
      vault: g.vault,
      vaultBalance: g.vaultBalance?.toString() ?? null,
      exposure: remaining === null ? null : (remaining + (g.vaultBalance ?? 0n)).toString(),
    };
  });
  return {
    result: { computable: true, asOfBlock: asOfBlock.toString(), grants: rows, outstandingAuthorizations: OUTSTANDING_AUTHORIZATIONS },
    notes: grants.length === 0 ? ["exposure: no GRANT_SET for this account in the indexed range"] : [],
  };
}

// ── Facts ───────────────────────────────────────────────────────────

/** True for a NablaRecordV3 row: its V3 fields are present (R1: null on v1 and V2 rows, never on V3). */
export const isV3Row = (r: Row) => r.evidenceDigest !== null && r.evidenceDigest !== undefined;

/** R6: what a reader that does not hold the evidence octets may say. Never "verified". */
export const EVIDENCE_NOT_CHECKED = "evidence stated, not checked";
export const NO_EVIDENCE = "no evidence stated";
/** R7: a cite into an emitter the record does not check. */
export const CITE_UNCHECKED = "unresolved pointer, not checked";
/** R4 / F11: a v1/V2 authority entry after the account handed off to NablaRecordV3. */
export const AUTHORITY_IGNORED = "authority entry after the account's hand-off to NablaRecordV3: kept, not counted as the account's authority";

/** How the reader resolved one cite (R7), keyed by the citing row's id. */
export type CiteResolution = {
  /** The cited emitter is NablaRecordV2 or V3 on this chain: the record checked the entry existed when it was written. */
  checkedAtWrite: boolean;
  /** The cited row, when indexed. */
  entry: Row | null;
};

/** R6 and R7 terms of a V3 row: evidence, claimed time, cite. Pure. */
export function v3Terms(r: Row, cite_: CiteResolution | undefined): Record<string, unknown> {
  const alg = Number(r.digestAlg);
  const occurred = BigInt(r.occurredAt);
  const out: Record<string, unknown> = {
    // The form `counterparty` is served in (src/derive.ts v3CounterpartyIsAddressKind): "address" (20 bytes, a
    // left-padded id of a kind whose counterparty is an account) or "bytes32" (the id as written, whole).
    counterpartyForm: String(r.counterparty).length === 42 ? "address" : "bytes32",
    evidence:
      alg === 0
        ? { status: NO_EVIDENCE }
        : { status: EVIDENCE_NOT_CHECKED, digestAlg: alg, evidenceDigest: r.evidenceDigest },
    // occurredAt is the writer's claim; `time` (the anchor) is the one that counts.
    occurredAt: occurred === 0n ? null : { claimed: occurred.toString(), anchorTime: String(r.time), afterAnchor: occurred > BigInt(r.time) },
  };
  // R9 (S250): the OPENER_CLOSE marker is named for what it is, never read as the path the entry took.
  if (isOpenerCloseMarker(r.writerAuth)) out.writerAuthNote = OPENER_CLOSE_NOTE;
  if (r.citesRecord) {
    const c = { record: r.citesRecord, subject: r.citesSubject, seq: String(r.citesSeq) };
    if (cite_?.checkedAtWrite) {
      out.cites = { ...c, checkedAtWrite: true, entry: cite_.entry ? { ...cite(cite_.entry), kindName: cite_.entry.kindName, writer: cite_.entry.writer } : null, ...(cite_.entry ? {} : { note: "cited entry not indexed in this read" }) };
    } else {
      out.cites = { ...c, checkedAtWrite: false, status: CITE_UNCHECKED };
    }
  }
  return out;
}

/**
 * Record entries: a NablaZ account's own entries carry its NablaZ label; an entry any other subject wrote about
 * itself is a self-statement (f) (S248); an entry another writer placed is that writer's attestation (e).
 * NablaRecordV3 (record-v3.md §7 R6): no grounded label from V3 at all until P5's gate is answered for V3. A V3 self-
 * write is (f), whoever the subject is, and evidence presence never moves the label. A v1/V2 authority entry after
 * the hand-off (R4) is not the account's authority, so it never takes the NablaZ label either.
 */
/**
 * The account's NablaZ label for one row: one label for every row (null: the subject is no NablaZ account), or, S251,
 * the label as it stood at each row's own log (nablaLabelAt).
 */
export type LabelFor = NablaLabel | null | ((r: Row) => NablaLabel);
const labelAt = (nabla: LabelFor, r: Row): NablaLabel | null => (typeof nabla === "function" ? nabla(r) : nabla);

export function recordFacts(rows: Row[], nablaFor: LabelFor, cites: Map<string, CiteResolution> = new Map(), terms: TermsContext = emptyTermsContext()): Fact[] {
  return rows.map((r) => {
    const self = same(r.writer, r.subject);
    const v3 = isV3Row(r);
    const nabla = self && nablaFor !== null && !v3 && !r.authorityIgnored ? labelAt(nablaFor, r) : null;
    const grounded = nabla !== null;
    const { label, shape } =
      self && grounded
        ? nabla
        : self
          ? { label: selfStatementLabel(r.writer), shape: "f" }
          : { label: attestationLabel(r.writer), shape: "e" };
    return {
      source: "nablaz:record",
      label,
      shape,
      // seq is per record (NablaRecord, NablaRecordV2 and NablaRecordV3 each keep their own), so the fact names its
      // emitter; an entry's identity is (emitter, subject, seq) (R3).
      terms: {
        ...plain(r, ["emitter", "kindName", "kind", "writer", "writerAuth", "counterparty", "counterpartyAuth", "policyHash", "policyVersion", "asset", "amount", "obligationRef", "seq"]),
        ...(v3 ? v3Terms(r, cites.get(r.id)) : {}),
        ...(r.authorityIgnored ? { authority: AUTHORITY_IGNORED } : {}),
        // P4 (S257): a grant's real terms, read from its mandate (src/api/permission-terms.ts), beside the entry's fields.
        ...(r.kindName === "GRANT_SET" ? { permissionTerms: terms.grantTerms.get(r.id) ?? allNotRead(terms.grantReason ?? GRANT_NOT_IN_ANSWER, terms.readBlock) } : {}),
      },
      cite: cite(r),
      reproduce: render("1-record-entries", { chainId: r.chainId, subject: r.subject, record: r.emitter }),
    };
  });
}

// ── Authority epoch (record-v3.md §7 R5, #381) ─────────────────────

export type AuthorityEpochView = {
  /** The subject's current epoch, from logs alone (sdk authorityEpochFromLogs). */
  epoch: string;
  /** C8: what an advance means. Never a revocation, a key change or a record entry. */
  meaning: string;
  /** Each AuthorityEpochAdvanced, in log order. */
  advances: { epoch: string; cite: ReturnType<typeof cite> }[];
};

/**
 * R5: an address subject's authority epoch, from its AuthorityEpochAdvanced rows on one emitter. Null when it has none
 * (epoch 0 is not stated from an absence). A key or set subject's epoch is its SignerSetChanged count (signersView).
 */
export function authorityEpochView(rows: Row[]): AuthorityEpochView | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort(byPosition);
  const epoch = authorityEpochFromLogs({
    form: "address",
    epochAdvances: sorted.map((r) => ({ blockNumber: BigInt(r.blockNumber), logIndex: r.logIndex, epoch: BigInt(r.epoch) })),
  });
  return { epoch: epoch.toString(), meaning: AUTHORITY_EPOCH_ADVANCED_MEANING, advances: sorted.map((r) => ({ epoch: String(r.epoch), cite: cite(r) })) };
}

// ── Key and set subjects (record-v3.md §7 R5) ──────────────────────

export type SignerMember = {
  member: Hex;
  form: "address" | "key";
  /**
   * Key members: the verifier named in the first 20 bytes, and its keyType from the record's VerifierAdded for that
   * verifier; "unknown verifier" when no VerifierAdded for it is indexed (never null).
   */
  verifier?: Hex;
  keyType?: Hex | typeof UNKNOWN_VERIFIER;
  /** The key type's name, for the one keyType the reader knows (P-256/WebAuthn). */
  keyTypeName?: string;
  /** P-256 WebAuthn key members only: the web sign-in's id for the same passkey, keccak256(0x04 ‖ qx ‖ qy). */
  webPublicKeyId?: Hex;
};

/** What a key member's keyType reads when its verifier is not listed (no VerifierAdded indexed). */
export const UNKNOWN_VERIFIER = "unknown verifier" as const;

/**
 * A signer member described for display (R5): an address member is itself; a key member (verifier ‖ key) carries its
 * verifier, the listed verifier's keyType (VerifierAdded) or UNKNOWN_VERIFIER, and, for a P-256 WebAuthn key, the web
 * sign-in's passkey id.
 */
export function signerDescriber(verifiers: { verifier: string; keyType: string }[]) {
  const byVerifier = new Map(verifiers.map((v) => [v.verifier.toLowerCase(), v]));
  return (member: Hex): SignerMember => {
    const verifier = verifierOf(member);
    if (verifier === null) return { member, form: "address" };
    const v = byVerifier.get(verifier);
    if (!v) return { member, form: "key", verifier, keyType: UNKNOWN_VERIFIER };
    const keyType = v.keyType.toLowerCase() as Hex;
    const p256 = keyType === P256_WEBAUTHN_KEY_TYPE.toLowerCase();
    const webId = p256 ? webPublicKeyId(member) : null;
    return { member, form: "key", verifier, keyType, ...(p256 ? { keyTypeName: "P-256/WebAuthn" } : {}), ...(webId ? { webPublicKeyId: webId } : {}) };
  };
}

export type SignersView =
  | { displayable: false; reason: string }
  | {
      displayable: true;
      genesis: { threshold: string; members: SignerMember[]; cite: ReturnType<typeof cite> };
      /** Each SignerSetChanged in order, with whether its KEY_SET_CHANGED entry (same seq, V3) states the same set. */
      changes: { seq: string; threshold: string; members: SignerMember[]; setHash: Hex; entryMatches: boolean; cite: ReturnType<typeof cite> }[];
      current: { threshold: string; members: SignerMember[]; setHash: Hex };
      /** R5 (#381): the count of SignerSetChanged events; what authorityEpoch(id) returns. */
      authorityEpoch: string;
    };

const byPosition = (a: Row, b: Row) => (BigInt(a.blockNumber) === BigInt(b.blockNumber) ? a.logIndex - b.logIndex : BigInt(a.blockNumber) < BigInt(b.blockNumber) ? -1 : 1);

/**
 * R5: who a key or set subject is. SubjectGenesis (once), then each SignerSetChanged in order; the current set is the
 * last. Not displayable without a genesis, or when the id recomputed from the genesis preimage differs (idMatches).
 * KEY_SET_CHANGED counts only from V3 rows (kindName names it nowhere else).
 */
export function signersView(
  rows: Row[],
  entries: Row[],
  describe: (member: Hex) => SignerMember,
): SignersView {
  const sorted = [...rows].sort(byPosition);
  const genesis = sorted.filter((r) => r.event === "GENESIS");
  if (genesis.length === 0) return { displayable: false, reason: "no SubjectGenesis indexed for this id" };
  if (genesis.length > 1) return { displayable: false, reason: "more than one SubjectGenesis for this id" };
  const g = genesis[0]!;
  if (g.idMatches !== true) return { displayable: false, reason: "the genesis preimage does not hash to this id; not displayed (R5)" };
  const keySetEntries = entries.filter((e) => e.kindName === "KEY_SET_CHANGED" && isV3Row(e) && same(e.emitter, g.emitter));
  const changes = sorted
    .filter((r) => r.event === "CHANGED")
    .map((r) => ({
      seq: String(r.seq),
      threshold: String(r.threshold),
      members: (r.members as Hex[]).map(describe),
      setHash: r.setHash as Hex,
      entryMatches: keySetEntries.some((e) => String(e.seq) === String(r.seq) && same(e.counterpartyAuth, r.setHash) && String(e.amount) === String(r.threshold)),
      cite: cite(r),
    }));
  const genesisView = { threshold: String(g.threshold), members: (g.members as Hex[]).map(describe), cite: cite(g) };
  const last = changes.at(-1);
  return {
    displayable: true,
    genesis: genesisView,
    changes,
    current: last ? { threshold: last.threshold, members: last.members, setHash: last.setHash } : { threshold: genesisView.threshold, members: genesisView.members, setHash: g.setHash as Hex },
    // R5 (#381): a key or set subject's epoch is the number of its SignerSetChanged events (sdk authorityEpochFromLogs).
    authorityEpoch: authorityEpochFromLogs({ form: "key-or-set", signerSetChanges: changes.length }).toString(),
  };
}

/**
 * S251 (finding 4): what grantIdFromLogs is. The reader does not pair a settlement with the entry that authorized it;
 * it takes the PAY_AUTHORIZED that last funded this vault and token before the settlement.
 */
export const FUNDING_BASIS = "latest funding of this vault+token before the settlement";
export const FUNDING_NOT_INDEXED = `${NOT_DETERMINABLE}: no PAY_AUTHORIZED for this vault+token indexed before the settlement`;

/** The funding entry a vault payment row names, cited at its own log (S251), or why there is none. */
export function fundingOf(r: Row): Record<string, unknown> {
  if (r.fundingEntryId === null || r.fundingEntryId === undefined || r.fundingBlockNumber === null || r.fundingBlockNumber === undefined)
    return { basis: FUNDING_BASIS, status: FUNDING_NOT_INDEXED };
  return {
    basis: FUNDING_BASIS,
    fundingEntryId: r.fundingEntryId,
    fundingCount: r.fundingCount ?? null,
    cite: cite({ chainId: r.chainId, blockNumber: r.fundingBlockNumber, blockTimestamp: r.fundingBlockTimestamp, txHash: r.fundingTxHash, logIndex: r.fundingLogIndex }),
  };
}

/** Vault payment pairs (R-S187-1) with the authorization chain (R-D2B-4). */
export function vaultPaymentFacts(rows: Row[], nablaFor: LabelFor): Fact[] {
  return rows.map((r) => ({
    source: "nablaz:vault_payment",
    label: labelAt(nablaFor, r)?.label ?? LABEL.c,
    shape: labelAt(nablaFor, r)?.shape ?? "c",
    terms: {
      ...plain(r, ["vault", "payee", "value", "token", "nonce", "submitter", "transferLogIndex"]),
      authorization: {
        // S251 A5: the mandate the indexer selected for this settlement (after a hand-off to V3, never a later V2 one).
        ...plain(r, ["grantIdFromLogs", "fundingEntryId", "policyHash", "policyVersion", "envelopeMandate", "envelopeStatus", "envelopeGrantId", "envelopeExpiry", "grantMatchesEnvelope"]),
        funding: fundingOf(r),
      },
      counts: { settlements: r.settlements, settlementOrdinalInTx: r.settlementOrdinalInTx, settlementsInTx: r.settlementsInTx, calls: str(r.calls), callsStatus: r.callsStatus },
    },
    cite: cite(r),
    // S251 (finding 22): both envelopeOf reads, at N-1 and N, when the indexer made them.
    reproduce: [
      render("2-authorization-used", { chainId: r.chainId, vault: r.vault }),
      render("2-vault-transfer", { chainId: r.chainId, vault: r.vault, tx: r.txHash }),
      r.reproduceEnvelopeAtPrev,
      r.reproduceEnvelopeAtBlock,
    ]
      .filter((x): x is string => typeof x === "string" && x.length > 0)
      .join("\n"),
  }));
}

/** P4: the log a permission's terms come from. */
const logSource = (r: Row, event: string, field: string): LogSource => ({ log: { chainId: r.chainId as number, block: String(r.blockNumber), tx: r.txHash as Hex, logIndex: r.logIndex as number }, event, field });
/** The event of the log a permission row cites (its firstSeen). */
const FIRST_SEEN_EVENT: Record<string, string> = { approval: "SpendPermissionApproved", revocation: "SpendPermissionRevoked", use: "SpendPermissionUsed", redemption: "RedeemedDelegation" };

/** P4 (S257): a spend permission's or a delegation's terms (src/api/permission-terms.ts). */
function permissionTermsOf(r: Row, t: Row | null, event: string, status: string, ctx: TermsContext) {
  if (r.source === "spm") return spmTerms(Number(r.chainId), t, logSource(r, event, "spendPermission"), String(r.grantee), status, ctx.readBlock);
  return delegationTerms(Number(r.chainId), t, logSource(r, event, "caveats"), ctx.disabled.get(String(r.id)), ctx.readBlock, t?.rootCheck ? unverifiedPermission(t.rootCheck, r.chainId) : undefined);
}

/** S251 B1: the status the log a permission row cites shows (its firstSeen), not the permission's latest status. */
const STATUS_AT_FIRST_SEEN: Record<string, string> = { approval: "approved", revocation: "revoked", use: "observed-by-use-only", redemption: "observed-by-use-only" };

/**
 * A permission, citing the first log that named it. `status` is what that log shows; `currentStatus` is the latest
 * approval or revocation indexed up to the read block (each of those is its own fact, permissionEventFacts).
 */
export function permissionFacts(rows: Row[], terms: TermsContext = emptyTermsContext()): Fact[] {
  return rows.map((r) => ({
    source: r.source === "spm" ? "coinbase:spend_permission" : "metamask:delegation",
    label: r.label,
    shape: r.shape,
    terms: {
      subject: r.subject,
      grantee: r.grantee,
      permissionId: r.permissionId,
      status: STATUS_AT_FIRST_SEEN[String(r.firstSeen)] ?? r.status,
      currentStatus: r.status,
      useCount: r.useCount,
      ...(r.terms as object),
      ...((r.terms as { rootCheck?: string } | null)?.rootCheck ? { reason: unverifiedPermission((r.terms as { rootCheck: string }).rootCheck, r.chainId) } : {}),
      permissionTerms: permissionTermsOf(r, r.terms as Row | null, FIRST_SEEN_EVENT[String(r.firstSeen)] ?? "RedeemedDelegation", r.status, terms),
    },
    cite: cite(r),
    reproduce: r.reproduce,
  }));
}

/**
 * S251: an approval or revocation that is not the log its permission row cites (a revocation of an approved
 * permission, or a later approval) is its own fact, citing its own log. The permission's label and shape apply.
 */
export function permissionEventFacts(events: Row[], permissions: Map<string, Row>, terms: TermsContext = emptyTermsContext()): Fact[] {
  return events.flatMap((e) => {
    const p = permissions.get(String(e.permissionRowId));
    if (p && lc(p.txHash as string) === lc(e.txHash as string) && Number(p.logIndex) === Number(e.logIndex)) return [];
    return [
      {
        source: e.event === "revoked" ? "coinbase:spend_permission_revocation" : "coinbase:spend_permission_approval",
        label: p?.label ?? SPM_LABEL,
        shape: p?.shape ?? "a",
        terms: {
          subject: e.subject,
          grantee: e.grantee,
          permissionId: e.permissionId,
          event: e.event,
          ...(e.terms as object),
          // P4: the terms this log carries; in force by the permission's latest status up to the read block.
          permissionTerms: spmTerms(Number(e.chainId), e.terms as Row | null, logSource(e, e.event === "revoked" ? "SpendPermissionRevoked" : "SpendPermissionApproved", "spendPermission"), String(e.grantee), String(p?.status ?? e.event), terms.readBlock),
        },
        cite: cite(e),
        reproduce: e.reproduce,
      },
    ];
  });
}

/** A payment's label is its permission's label. */
export function paymentFacts(rows: Row[], permissions: Map<string, Row>): Fact[] {
  return rows.map((r) => {
    const p = r.permissionId ? permissions.get(`${r.chainId}-${r.source === "spm" ? "spm" : "dm"}-${lc(r.permissionId)}`) : undefined;
    return {
      source: r.source === "spm" ? "coinbase:spend_permission_payment" : "metamask:delegation_payment",
      label: p?.label ?? LABEL.c,
      shape: p?.shape ?? "c",
      terms: {
        ...plain(r, ["payer", "payee", "token", "amount", "permissionId", "redemptionTx", "redemptionLogIndex"]),
        ...(r.assignment ? { assignment: r.assignment } : {}),
        ...(r.assignment === "unverified-root"
          ? { permission: unverifiedRootPayment((r.candidateRedemptions as number[]) ?? [], r.rootCheck, r.chainId) }
          : r.assignment === "ambiguous"
          ? { permission: ambiguousPayment((r.candidateRedemptions as number[]) ?? []) }
          : r.assignment === "possible"
            ? { permission: r.unprovenBasis ? unprovenPayment(Number(r.redemptionLogIndex), String(r.unprovenBasis)) : possiblePayment(Number(r.redemptionLogIndex)) }
            : p
            ? {}
            : { permission: `${NOT_DETERMINABLE}: permission row not indexed` }),
      },
      cite: cite(r),
      reproduce: r.reproduce,
    };
  });
}

/** The enforcers (nested groups included) that are in no vendor list the table is built from. */
export function unknownEnforcerReason(enforcers: unknown): string {
  const out: string[] = [];
  const walk = (cs: any[]) => {
    for (const c of cs ?? []) {
      if (c.name === null) out.push(c.enforcer);
      else if (c.class === null) out.push(`${c.name} (terms do not decode)`);
      for (const g of c.groups ?? []) walk(g);
    }
  };
  walk(enforcers as any[]);
  return out.length ? `enforcer not in the table: ${out.join(", ")}` : "a caveat group is not determinable";
}

export function redemptionFacts(rows: Row[]): Fact[] {
  return rows.map((r) => ({
    source: "metamask:redemption",
    label: r.label,
    shape: r.shape,
    terms: {
      ...plain(r, ["rootDelegator", "redeemer", "delegate", "delegator", "authority", "hop", "delegationHash", "hadTransfer", "possiblyMoved"]),
      enforcers: r.enforcers,
      ...(r.rootCheck ? { rootCheck: r.rootCheck, reason: unverifiedRedemption(r.rootCheck, r.chainId) } : r.shape === "c" ? { reason: unknownEnforcerReason(r.enforcers) } : {}),
      payment: r.rootCheck
        ? Number(r.windowTransfers ?? 0) > 0
          ? r.rootCheck === "not-checked"
            ? `the delegator's ERC-20 Transfers in this redemption's executions are paired with no redemption: ${notCheckedBefore(r.rootCheck, r.chainId)}; see the delegation_payment facts in this tx`
            : UNVERIFIED_ROOT_TRANSFERS
          : NO_TRANSFER
        : r.hadTransfer
        ? "see the delegation_payment facts in this tx"
        : r.possiblyMoved
          ? POSSIBLY_MOVED
          : Number(r.unflaggedTransfers ?? 0) > 0
            ? TRANSFER_NOT_ESTABLISHED
            : Number(r.windowTransfers ?? 0) > 0
              ? TRANSFER_NOT_THIS_REDEMPTION
              : NO_TRANSFER,
    },
    cite: cite(r),
    reproduce: r.reproduce,
  }));
}

export function creditLineFacts(rows: Row[]): Fact[] {
  return rows.map((r) => ({
    source: "agent_credit_lines",
    label: r.label,
    shape: "e",
    terms: plain(r, ["lender", "agentId", "loanId", "kind", "party", "principal", "fee", "dueAt"]),
    cite: cite(r),
    reproduce: r.reproduce,
  }));
}

// ── EIP-3009 rail (S243 rulings 1–2) ────────────────────────────────

export const RAIL_SOURCE = "eip3009:authorized_transfer";
/** Ruling 2: the label says exactly what the rail is. "x402" is never asserted per row. */
export const RAIL_LABEL = "EIP-3009 authorized transfer";
/** The rail is not a permission object, so it takes no (a)–(f) shape. */
export const RAIL_SHAPE = "rail";

const pad32 = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;

/**
 * One fact per AuthorizationUsed (rail_settlements). Ruling 1: the chain-provable path, every party an address with
 * its log index in the tx, never a name (naming needs a published-signer match, which this row does not carry).
 */
export function railFacts(rows: Row[]): Fact[] {
  return rows.map((r) => ({
    source: RAIL_SOURCE,
    label: RAIL_LABEL,
    shape: RAIL_SHAPE,
    terms: {
      rail: "EIP-3009",
      ...plain(r, ["token", "authorizer", "nonce", "amount"]),
      intake: r.intake === null ? `${NOT_DETERMINABLE}: no Transfer from the authorizer after the AuthorizationUsed in this tx` : getAddress(r.intake),
      finalReceiver: r.finalReceiver === null ? NOT_DETERMINABLE : getAddress(r.finalReceiver),
      forwardHops: r.forwardHops,
      executor:
        r.executorKind === "not determinable"
          ? { address: null, kind: r.executorKind, reason: "ERC-4337 receipt with no UserOperationEvent after the settlement" }
          : { address: getAddress(r.executor), kind: r.executorKind, ...(r.executorLogIndex === null ? {} : { logIndex: r.executorLogIndex }) },
      logIndexes: { authorizationUsed: r.logIndex, intakeTransfer: r.transferLogIndex, finalTransfer: r.finalLogIndex },
    },
    cite: cite(r),
    reproduce: `${castLogs(BigInt(r.blockNumber), getAddress(r.token), [AUTHORIZATION_USED_TOPIC, pad32(r.authorizer), r.nonce])}\ncast receipt ${r.txHash} --rpc-url ${RPC_VAR[r.chainId] ?? '"$RPC_URL"'}`,
  }));
}

/** R-S189-6 / R-S190-5: one note per source that returned nothing, never omitted. */
export function emptySourceNotes(x: {
  chainId: number;
  hasNabla: boolean;
  /** Source groups this instance indexes (READER_SOURCES). */
  indexed: Set<"nabla" | "external">;
  lenders: number;
  counts: Record<string, number>;
  ranges: Record<string, IndexedRange>;
  /** Keys of third-party sources this chain does not carry (Polygon: all but "dm", R-S221-8); default none. */
  absent?: Set<string>;
}): string[] {
  const notes: string[] = [];
  const say = (key: string, text: string) => {
    if (x.absent?.has(key)) notes.push(`${text}: not a source on chain ${x.chainId}, so nothing is reported`);
    else if ((x.counts[key] ?? 0) === 0) notes.push(rangeNote(text, x.ranges[key] ?? { from: null, to: 0n }));
  };
  if (!x.hasNabla) notes.push(`no NablaZ source on chain ${x.chainId} (R-S189-1)`);
  else if (!x.indexed.has("nabla")) notes.push("NablaZ sources: not indexed by this instance (READER_SOURCES), so no NablaZ fact is reported");
  else {
    say("record", "NablaRecord entries about this address");
    say("vault_payment", "vault payments from this address");
  }
  if (!x.indexed.has("external")) {
    notes.push(
      "third-party sources: not indexed by this instance (READER_SOURCES), so no SpendPermissionManager, DelegationManager, Agent Credit Lines, ERC-8004 or EIP-3009 rail fact is reported",
    );
    return notes;
  }
  say("spm", "SpendPermissionManager permissions and spends for this address");
  say("dm", "DelegationManager redemptions naming this address");
  if (x.lenders === 0) notes.push("no Agent Credit Lines lender registered on this chain");
  else say("credit", "Agent Credit Lines events naming this address");
  say("agent_wallet", "ERC-8004 agentIds whose agentWallet or owner this address has been");
  if ((x.counts.agent_wallet ?? 0) > 0) say("feedback", "ERC-8004 feedback about those agentIds");
  say("rail", "EIP-3009 authorized transfers by this address (USDC AuthorizationUsed)");
  return notes;
}

/** Every (c) label among the facts, stated as a note. */
export function notDeterminableNotes(facts: Fact[]): string[] {
  const out: string[] = [];
  for (const f of facts) {
    if (f.shape !== "c") continue;
    const reason = (f.terms as Row).reason ?? (f.terms as Row).permission ?? "";
    out.push(`${f.source} at block ${f.cite.block} tx ${f.cite.tx} log ${f.cite.logIndex}: ${LABEL.c}${reason ? ` (${reason})` : ""}`);
  }
  return out;
}

// ── Feedback grounding (R-D2B-2; AFG definition; R-S191-11, R-S191-12) ──

export const GROUNDING_SOURCE = "erc8004:feedback_grounding";
/** The off-chain fields are not fetched (R-S191-13). */
export const FEEDBACK_URI_NOT_READ = "feedbackURI not read: proofOfPayment and the feedback file are off chain and are not fetched";
/** R-S191-11: the label of a grounding transfer that no permission object covers. */
export const DIRECT_TRANSFER = "direct transfer, no permission object";
export const PLAIN_TRANSFER_SOURCE = "erc20:transfer";
/** S251: what a fact says when a chain read failed. The error itself goes to the server's log only. */
export const READ_FAILED = "chain read failed";

/** Payment facts this reader produces from its sources; a grounding transfer that is one keeps its label. */
export const PAYMENT_SOURCES = ["nablaz:vault_payment", "coinbase:spend_permission_payment", "metamask:delegation_payment"] as const;

/**
 * An ERC-20 Transfer from the rater: a Transfer log with topic1 = the rater, any token. A vault settlement
 * from one of the rater's own grantee vaults counts as from the rater (the reader's payer for a vault
 * payment is the account, src/api/read.ts vaultPaymentFacts).
 */
/** `time` (S251 B6): the block's timestamp, epoch seconds, when the log or a block read gave it. */
export type RaterTransfer = { chainId: number; token: Address; from: Address; to: Address; amount: bigint; block: bigint; tx: Hex; logIndex: number; time?: bigint };

/** A labelled payment fact, matched to a Transfer by transaction and the Transfer's log index. */
export type LabelledPayment = { fact: Fact; tx: Hex; transferLogIndex: number };

/**
 * R-S191-16: the payment address of an agentId at a block: getAgentWallet there, else ownerOf there. "none" when the
 * identity did not exist at that block (ownerOf reverts). Always resolved at the payment's own block.
 */
export type Binding = { kind: "agentWallet" | "owner"; address: Address } | { kind: "none" };
export const BINDING_TEXT = { agentWallet: "agentWallet", owner: "owner, no agentWallet" } as const;
/** R-S191-18: native-token transfers are not read for grounding. */
export const NATIVE_NOT_READ = "native-token transfers not read";
export const IDENTITY_DID_NOT_EXIST = "identity did not exist at the payment block";

/** A grounding transfer: rater → the address bound at the transfer's block (R-S191-16), with its label. */
/**
 * The Transfer a payment row settled with, among the rater's transfers. A delegation payment row is its Transfer log
 * (same tx, log index and token). An SPM payment row is SpendPermissionUsed, so its Transfer is the one in the same tx
 * of the same token to the same payee with the same amount, and only when exactly one Transfer is that (S251 B4): two
 * candidates, or one of another token, label nothing, and the transfer stays a plain one.
 */
export function paymentTransferOf(p: Row, transfers: readonly RaterTransfer[]): RaterTransfer | undefined {
  const sameToken = (x: RaterTransfer) => p.token !== null && p.token !== undefined && lc(x.token) === lc(String(p.token));
  const candidates =
    p.source === "spm"
      ? transfers.filter((x) => lc(x.tx) === lc(p.txHash) && sameToken(x) && lc(x.to) === lc(p.payee) && x.amount === p.amount)
      : transfers.filter((x) => lc(x.tx) === lc(p.txHash) && x.logIndex === p.logIndex && sameToken(x));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * A chain read in grounding that failed. S251 B10: the error goes to the server's log, as dbfd2dc said it did: where
 * it failed and the error's first line (the transports redact their URLs, R-S197-8; any URL left is masked here too).
 * The answer never carries it: groundingFact words the failure as READ_FAILED.
 */
export function readFailed(where: string, e: unknown): { error: string } {
  const line = String((e as Error)?.message ?? e).split("\n")[0]!;
  console.error(`chain read failed: ${where}: ${line.replace(/\b(https?|wss?):\/\/\S+/gi, "[url]")}`);
  return { error: line };
}

export type GroundingPayment = { fact: Fact; payer: Address; payee: Address; block: bigint; logIndex: number; binding: "agentWallet" | "owner" };

/**
 * R-S191-11 / R-S191-16: the rater's transfers whose recipient is the address bound at the transfer's own block.
 * `bindingAt(block)` is the binding at exactly that block (undefined when no binding was read for it: the
 * recipient was not a candidate). Each keeps its permission label when it is one of the reader's payment facts;
 * otherwise it is (c), "direct transfer, no permission object". The label never decides whether a transfer
 * grounds. `preIdentity` lists candidate transfers made while the identity did not exist.
 * S251: only a payment can ground. A transfer of zero never does; nor does one in a token that is not the chain's known
 * payment token (`paymentTokens`, the chain's USDC) unless it is one of the reader's own payment facts (labelled).
 */
/** The chain's known payment tokens for grounding (S251): its USDC, when it has one. */
export const paymentTokensOf = (usdc: string | null): ReadonlySet<string> => new Set(usdc ? [usdc] : []);

/** S251 B9: why a Transfer from the rater does not ground a feedback. */
export type TransferExclusion = "zero amount" | "not a payment token" | "binding at its block not read" | "to an address not bound at its block";

export function groundingTransfers(
  transfers: RaterTransfer[],
  bindingAt: (block: bigint) => Binding | undefined,
  labelled: LabelledPayment[],
  paymentTokens: ReadonlySet<string>,
): { payments: GroundingPayment[]; preIdentity: RaterTransfer[]; excluded: { transfer: RaterTransfer; why: TransferExclusion }[] } {
  const byLog = new Map(labelled.map((l) => [`${lc(l.tx)}-${l.transferLogIndex}`, l.fact]));
  const tokens = new Set([...paymentTokens].map(lc));
  const payments: GroundingPayment[] = [];
  const preIdentity: RaterTransfer[] = [];
  const excluded: { transfer: RaterTransfer; why: TransferExclusion }[] = [];
  for (const t of transfers) {
    if (t.amount === 0n) {
      excluded.push({ transfer: t, why: "zero amount" });
      continue;
    }
    if (!tokens.has(lc(t.token)) && !byLog.has(`${lc(t.tx)}-${t.logIndex}`)) {
      excluded.push({ transfer: t, why: "not a payment token" });
      continue;
    }
    const b = bindingAt(t.block);
    if (!b) {
      excluded.push({ transfer: t, why: "binding at its block not read" });
      continue;
    }
    if (b.kind === "none") {
      preIdentity.push(t);
      continue;
    }
    if (!same(t.to, b.address)) {
      excluded.push({ transfer: t, why: "to an address not bound at its block" });
      continue;
    }
    payments.push({
      fact:
        byLog.get(`${lc(t.tx)}-${t.logIndex}`) ?? {
          source: PLAIN_TRANSFER_SOURCE,
          label: LABEL.c,
          shape: "c",
          terms: { payer: getAddress(t.from), payee: getAddress(t.to), token: getAddress(t.token), amount: t.amount.toString(), reason: DIRECT_TRANSFER },
          cite: { chainId: t.chainId, block: t.block.toString(), ...(t.time === undefined ? {} : { time: t.time.toString() }), tx: t.tx, logIndex: t.logIndex },
          // s3 §6.4b (5)'s receipt line: the Transfers sent by an address in one transaction.
          reproduce: render("5-delegator-transfer", { chainId: t.chainId, tx: t.tx, rootDelegator: t.from }),
        },
      payer: getAddress(t.from),
      payee: getAddress(t.to),
      block: t.block,
      logIndex: t.logIndex,
      binding: b.kind,
    });
  }
  return { payments, preIdentity, excluded };
}

export type GroundingInput = {
  subject: Address;
  /** A feedbacks row. */
  feedback: Row;
  /** groundingTransfers' result, or the read that could not be made. `excluded` (S251 B9) may be absent. */
  payments: { payments: GroundingPayment[]; preIdentity: RaterTransfer[]; excluded?: { transfer: RaterTransfer; why: TransferExclusion }[] } | { error: string };
  /** The block range the rater's transfers were read over (it ends at the feedback block). */
  transfersRange: { from: number; to: bigint };
  /** R-S191-12/16: getAgentWallet at the feedback block (null: cleared or never set). Reported, never the test. */
  walletAtFeedback: Address | null | { error: string };
  /** The rater's and the subject's controller, when each is a NablaZ account on this chain; else null. */
  raterController: Controller | null;
  subjectController: Controller | null;
};

const before = (p: { block: bigint; logIndex: number }, block: bigint, logIndex: number) => p.block < block || (p.block === block && p.logIndex < logIndex);

/**
 * One grounding fact per feedback: grounded when an ERC-20 Transfer from the rater to the address bound at the
 * transfer's block (agentWallet, else owner; R-S191-16) settled before the feedback, by block and then by log
 * index within the block. The
 * fact is the rater's attestation (e), writer named. Never the feedback's value, decimals, tags or URIs.
 */
export function groundingFact(x: GroundingInput): Fact {
  const f = x.feedback;
  const block = BigInt(f.blockNumber);
  const client = getAddress(f.client);
  const range = `blocks ${x.transfersRange.from}..${x.transfersRange.to}`;
  let status: "grounded" | "not grounded" | "not determinable";
  let reason: string | undefined;
  let payment: GroundingPayment | undefined;
  if (BigInt(x.transfersRange.from) > block) {
    status = "not determinable";
    reason = `transfers indexed up to ${x.transfersRange.to}; source starts at ${x.transfersRange.from}`;
  } else if ("error" in x.payments) {
    status = "not determinable";
    // S251: the RPC's own error text is the server's, never the answer's: a fixed phrase here (READ_FAILED).
    reason = `the rater's transfers in ${range} could not be read (${READ_FAILED})`;
  } else {
    const mine = x.payments.payments.filter((p) => same(p.payer, client));
    const preIdentity = x.payments.preIdentity.some((t) => same(t.from, client) && before(t, block, f.logIndex));
    const sameBlockUnordered = mine.some((p) => p.block === block && !Number.isInteger(p.logIndex));
    payment = mine
      .filter((p) => before(p, block, f.logIndex))
      .sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1))
      .at(-1);
    if (payment) status = "grounded";
    else if (sameBlockUnordered) {
      status = "not determinable";
      reason = "same block";
    } else if (preIdentity) {
      status = "not grounded";
      reason = IDENTITY_DID_NOT_EXIST;
    } else {
      status = "not grounded";
      // S251 B9: when the rater did send Transfers before the feedback, say how many and why none counts, never "no
      // ERC-20 Transfer".
      const set = (x.payments.excluded ?? []).filter((e) => same(e.transfer.from, client) && before(e.transfer, block, f.logIndex));
      if (set.length === 0) reason = `no ERC-20 Transfer from the rater to the address bound at its block (agentWallet, else owner), before the feedback (${range})`;
      else {
        const why = new Map<string, number>();
        for (const e of set) why.set(e.why, (why.get(e.why) ?? 0) + 1);
        const parts = [...why].map(([w, n]) => `${n} ${w}`).join(", ");
        reason = `${set.length} ERC-20 Transfer${set.length === 1 ? "" : "s"} from the rater before the feedback (${range}), none to the address bound at its block (agentWallet, else owner) in a payment token: ${parts}`;
      }
    }
  }
  const walletAtFeedback =
    x.walletAtFeedback === null
      ? "wallet at feedback: cleared"
      : typeof x.walletAtFeedback === "object"
        ? `wallet at feedback: ${NOT_DETERMINABLE} (${READ_FAILED})`
        : `wallet at feedback: ${getAddress(x.walletAtFeedback)}`;
  const sameController = (() => {
    if (!x.raterController || !x.subjectController) return `${NOT_DETERMINABLE}: the rater and the subject are not both NablaZ accounts on this chain`;
    if (x.raterController.controller === null || x.subjectController.controller === null) return `${NOT_DETERMINABLE}: a controller is not determinable`;
    return same(x.raterController.controller, x.subjectController.controller);
  })();
  return {
    source: GROUNDING_SOURCE,
    label: attestationLabel(client),
    shape: "e",
    terms: {
      agentId: str(f.agentId),
      rater: client,
      feedbackIndex: str(f.feedbackIndex),
      grounding: status,
      ...(reason ? { reason } : {}),
      ...(payment ? { payment: { ...payment.fact, payer: payment.payer, boundAtPayment: payment.payee }, binding: BINDING_TEXT[payment.binding] } : {}),
      transfersRead: range,
      nativeTransfers: "not read",
      walletAtFeedback,
      raterIsSubject: same(client, x.subject),
      sameController,
      feedbackURI: "not read",
    },
    cite: cite(f),
    reproduce: f.reproduce,
  };
}

// ── (c) share (R-S190-3) ─────────────────────────────────────────────

export type CShare = Record<string, { count: { c: number; total: number }; value: { c: string; total: string } }>;

/** Per token, over the payment facts given: count and value labelled (c), over all. Never summed across tokens. */
export function cShare(facts: Fact[]): CShare {
  const out: Record<string, { count: { c: number; total: number }; value: { c: bigint; total: bigint } }> = {};
  for (const f of facts) {
    if (!(PAYMENT_SOURCES as readonly string[]).includes(f.source)) continue;
    const t = f.terms as Row;
    const token = getAddress(String(t.token));
    const v = BigInt(String(t.value ?? t.amount ?? 0));
    const e = (out[token] ??= { count: { c: 0, total: 0 }, value: { c: 0n, total: 0n } });
    e.count.total++;
    e.value.total += v;
    if (f.shape === "c") {
      e.count.c++;
      e.value.c += v;
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, e]) => [k, { count: e.count, value: { c: e.value.c.toString(), total: e.value.total.toString() } }]));
}
