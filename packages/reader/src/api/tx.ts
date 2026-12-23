// GET /read/:chainId/tx/:txHash, the any-hash door (R-S219-6, R-S226-4): a transaction hash resolved to the record
// facts it anchors, built by the same fact builders as GET /read/:chainId/:address (src/api/read.ts), so each fact carries
// the same source, label, citation and reproducing one-liner as on the subject page. src/api/index.ts runs the queries
// and the chain lookup; this file holds the flag, the parsing and the answer.
//
// OFF unless TX_ENV is exactly "on" (the S213-SE7 NABLAZ_FEED pattern): off, every request answers 503
// {"ready":false} at once and issues no statement. It stays off until the next schema event ships a tx_hash index on
// every table in TX_SEARCHED (R-S226-4): without one, each lookup is a sequential scan, and two of these tables hold
// millions of rows (R-S217-1).
//
// A hash the record does not hold is a 404 whose BODY says why (S222); `reason` is one of:
//   not-indexed     the chain has the transaction above the indexed block, or still pending;
//   no-fact         the chain has it at or below the indexed block, and it anchors no fact the record holds;
//   unknown-hash    the chain has no such transaction;
//   not-determinable  the chain lookup failed, so which of the three is not known.
// An unread chain answers GET /read's own {"error":"chain N is not read here"}, unchanged.
//
// Subject (R-S231-8): every fact names the subject whose GET /read page carries it, an address (20 bytes) or a
// NablaRecordV3 key or set id (32 bytes), taken from a column of its own cited row that GET /read selects that table on
// (src/api/index.ts), lower-case as /feed. `subjectField` names the column, so the link is read off the citation, not
// asserted. Both are always present; a kind without such a column, or a value of neither form, serves null for both and
// a `subjectReason`, never an absent field. A key or set id also carries `subjectForm`: "key-or-set"; an address
// carries no form here (GET /search names both). subjectRef reads the value for both doors. Here, beside
// src/api/read.ts: src/api/** is outside Ponder's build id (scripts/bid.mjs), so this changes no index.

import { getAddress, type Hex } from "viem";
import { formOf, idRef } from "../record-v3";
import type { NablaLabel } from "./nabla-label";
import {
  creditLineFacts,
  notDeterminableNotes,
  paymentFacts,
  permissionEventFacts,
  permissionFacts,
  recordFacts,
  redemptionFacts,
  vaultPaymentFacts,
  type Fact,
} from "./read";
import { withUtc } from "./utc";
import { withOwnParties } from "./own-subject";
import { emptyTermsContext, type TermsContext } from "./permission-terms";
import { READ_TIMEOUT_ERROR, READ_TIMEOUT_HEADER, READ_TIMEOUT_MARK, READ_TOTALS_STOPPED, inPageOrder, parseReadPaging, type PageGroup, type PageRow, type ReadPaging, type ReadTable, type Totals } from "./read-page";

export const TX_ENV = "NABLAZ_TX";
export const txEnabled = (env: Record<string, string | undefined> = process.env) => env[TX_ENV] === "on";

export const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/** The tables the door searches by (chain_id, tx_hash): every table whose rows GET /read renders without a chain read. */
export const TX_SEARCHED = ["record_entries", "vault_payments", "external_permissions", "external_permission_events", "external_payments", "external_redemptions", "credit_line_events"] as const;

/** On every answer past the flag: what was searched, and what the door does not render. */
export const TX_SCOPE_NOTE =
  "searched: NablaZ record entries and vault payments, spend permissions and delegations (their first log), spend-permission approvals and revocations, their payments and redemptions, credit-line events; ERC-8004 feedback grounding is read on the subject's own page only";

type Row = Record<string, any>;

export type TxRows = {
  records: Row[];
  vaultPayments: Row[];
  permissions: Row[];
  payments: Row[];
  redemptions: Row[];
  creditLines: Row[];
  /** The permission rows of `payments`, by external_permissions id (as GET /read). */
  paymentPermissions: Map<string, Row>;
  /** S251 B7: approvals and revocations with this tx hash (external_permission_events), each its own log. */
  permissionEvents: Row[];
  /** The permission rows of `permissionEvents`, by external_permissions id: their label and shape, and the log each cites. */
  eventPermissions: Map<string, Row>;
};

/** What the door needs from the database and the chain, for one chain. */
export type TxDeps = {
  /** The chain's indexed block, or null while the indexer has no checkpoint. */
  asOfBlock: () => Promise<bigint | null>;
  /** Every searched row with this (lowercase) tx hash on the chain. */
  rows: (txHash: Hex) => Promise<TxRows>;
  /**
   * The NablaZ label of an account as it stood at one log (S251 B2: never at the read block), or null when it is not
   * a NablaZ account on this chain.
   */
  labelOf: (account: Hex, block: bigint, logIndex: number, asOfBlock: bigint) => Promise<NablaLabel | null>;
  /** The transaction's block; "pending" when it is in no block yet; null when the chain has no such transaction. Throws when the lookup fails. */
  txBlock: (txHash: Hex) => Promise<bigint | "pending" | null>;
  /** P4 (S257): the terms of these rows' grants and delegations, in force at the read block. Absent: every such term "not read". */
  terms?: (rows: TxRows, asOfBlock: bigint) => Promise<TermsContext>;
};

/**
 * The subject column of each searched table (R-S231-8; docs/reader/s231-tx-fact-subject.md). Records, vault payments
 * and credit lines have one column GET /read selects on; permissions and payments take /feed's choice (subject, payer);
 * a redemption takes THIS HOP's delegator, the column a delegation's subject comes from, never rootDelegator
 * (R-S231-4).
 */
export const TX_SUBJECT_FIELD = {
  records: "subject",
  vaultPayments: "account",
  permissions: "subject",
  permissionEvents: "subject",
  payments: "payer",
  redemptions: "delegator",
  creditLines: "party",
} as const satisfies Record<Exclude<keyof TxRows, "paymentPermissions" | "eventPermissions">, string>;

export type TxSubject = { subject: Hex; subjectField: string; subjectForm?: "key-or-set" } | { subject: null; subjectField: null; subjectReason: string };
/** A fact as the door serves it: the GET /read fact, unchanged, plus its subject. */
export type TxFact = Fact & TxSubject;

/**
 * A cited row's value as a subject, lower-case, with its form by length: an address (20 bytes) or a key or set id (32
 * bytes). Null: neither form. This door and GET /search (src/api/search.ts searchSubjectOf) both read the subject here.
 */
export function subjectRef(v: unknown): { subject: Hex; form: "address" | "key-or-set" } | null {
  if (typeof v !== "string" || !/^0x([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(v)) return null;
  const subject = lc(v);
  return { subject, form: formOf(subject) };
}

/**
 * The subject of a cited row: `field`'s value; null with the reason when the kind has no such column (field null) or the
 * value is of neither form. A 32-byte padded address (top 96 bits zero) is the address it pads, the page GET /read
 * serves for it (src/record-v3.ts subjectParam); the index already stores it as that address (idRef).
 */
export function subjectOf(row: Row, field: string | null, reason?: string): TxSubject {
  if (field === null) return { subject: null, subjectField: null, subjectReason: reason ?? "this kind names no subject" };
  const ref = subjectRef(row[field]);
  if (ref === null) return { subject: null, subjectField: null, subjectReason: `the cited row's ${field} is neither an address nor a 32-byte key or set id` };
  const subject = idRef(ref.subject);
  return { subject, subjectField: field, ...(formOf(subject) === "key-or-set" ? { subjectForm: "key-or-set" as const } : {}) };
}

/** Each row's one fact (every builder maps one row to one fact, src/api/read.ts), with that row's subject. */
function paired(rows: Row[], build: (row: Row) => Fact[], field: string | null): TxFact[] {
  return rows.map((r) => {
    const fs = build(r);
    if (fs.length !== 1) throw new Error(`a fact builder made ${fs.length} facts from one row`);
    return { ...fs[0]!, ...subjectOf(r, field) };
  });
}

export type TxAnswer = { status: 200 | 400 | 404 | 503; body: unknown; headers?: Record<string, string> };

/** S256: the tx door's totals and, on ?limit, its page (src/api/read-page.ts); null: a page stopped by its time limit. */
export type TxExtras = { totals: Totals | null; page: { rows: PageRow[]; next: string | null; groups: PageGroup[] | null } | null };

/** Each TxRows list's table (src/api/read-page.ts READ_RANK). */
const TX_TABLE = {
  records: "record_entries",
  vaultPayments: "vault_payments",
  permissions: "external_permissions",
  permissionEvents: "external_permission_events",
  payments: "external_payments",
  redemptions: "external_redemptions",
  creditLines: "credit_line_events",
} as const satisfies Record<keyof typeof TX_SUBJECT_FIELD, ReadTable>;

export const NOT_READY = { ready: false } as const;

const lc = (a: string) => a.toLowerCase() as Hex;

export async function readTx(
  params: { chainId: string; txHash: string; query?: Record<string, string[]> },
  x: { enabled: boolean; chainIds: number[]; deps: (chainId: number) => TxDeps; extras?: (chainId: number, txHash: Hex, paging: ReadPaging | null) => Promise<TxExtras | null> },
): Promise<TxAnswer> {
  if (!x.enabled) return { status: 503, body: NOT_READY };
  const chainId = Number(params.chainId);
  if (!x.chainIds.includes(chainId)) return { status: 404, body: { error: `chain ${params.chainId} is not read here` } };
  if (!TX_HASH.test(params.txHash)) return { status: 400, body: { error: "not a transaction hash" } };
  const txHash = lc(params.txHash);
  const d = x.deps(chainId);
  const asOfBlock = await d.asOfBlock();
  if (asOfBlock === null) return { status: 503, body: { error: "indexer has no checkpoint for this chain yet" } };
  // S256: ?limit pages the answer (src/api/read-page.ts); totals on every answer with facts.
  const paging = parseReadPaging(params.query ?? {});
  if (paging !== null && "error" in paging) return { status: 400, body: { error: paging.error } };
  if (paging !== null && !x.extras) throw new Error("a paged tx read needs its extras");
  const ex = x.extras ? await x.extras(chainId, txHash, paging) : { totals: null, page: null };
  if (ex === null) return { status: 503, body: { error: READ_TIMEOUT_ERROR }, headers: { [READ_TIMEOUT_HEADER]: READ_TIMEOUT_MARK } };

  const all = await d.rows(txHash);
  // A page reads, labels and builds only its own rows.
  const sel = ex.page ? new Set(ex.page.rows.map((p) => `${p.t}:${p.id}`)) : null;
  const keep = (k: keyof typeof TX_TABLE) => (rows: Row[]) => (sel ? rows.filter((row) => sel.has(`${TX_TABLE[k]}:${row.id}`)) : rows);
  const r: TxRows = sel
    ? {
        ...all,
        records: keep("records")(all.records),
        vaultPayments: keep("vaultPayments")(all.vaultPayments),
        permissions: keep("permissions")(all.permissions),
        permissionEvents: keep("permissionEvents")(all.permissionEvents),
        payments: keep("payments")(all.payments),
        redemptions: keep("redemptions")(all.redemptions),
        creditLines: keep("creditLines")(all.creditLines),
      }
    : all;
  // Labels as on the subject page: an account's own record entries and its vault payments carry its NablaZ label, as
  // it stood at each row's own log (S251 B2).
  const labelled = [...r.records.filter((e) => lc(e.writer) === lc(e.subject)).map((e) => [lc(e.subject), e] as const), ...r.vaultPayments.map((p) => [lc(p.account), p] as const)];
  const labels = new Map<Row, NablaLabel | null>();
  for (const [a, row] of labelled) labels.set(row, await d.labelOf(a, BigInt(row.blockNumber), Number(row.logIndex), asOfBlock));
  const notes: string[] = [];
  const noted = new Set<string>();
  for (const [a, row] of labelled) {
    const l = labels.get(row);
    const line = l?.shape === "c" ? `NablaZ label for ${getAddress(a)}: ${l.label} (${l.reason})` : null;
    if (line && !noted.has(line)) notes.push(line), noted.add(line);
  }

  const F = TX_SUBJECT_FIELD;
  const tc = d.terms ? await d.terms(r, asOfBlock) : emptyTermsContext();
  if (ex.page) {
    const built = new Map<string, TxFact>();
    const put = (k: keyof typeof TX_TABLE, rows: Row[], fs: TxFact[]) => {
      if (fs.length !== rows.length) throw new Error(`${k}: ${fs.length} facts from ${rows.length} rows`);
      rows.forEach((row, i) => built.set(`${TX_TABLE[k]}:${row.id}`, fs[i]!));
    };
    put("records", r.records, paired(r.records, (e) => recordFacts([e], labels.get(e) ?? null, undefined, tc), F.records));
    put("vaultPayments", r.vaultPayments, paired(r.vaultPayments, (p) => vaultPaymentFacts([p], labels.get(p) ?? null), F.vaultPayments));
    put("permissions", r.permissions, paired(r.permissions, (p) => permissionFacts([p], tc), F.permissions));
    put("permissionEvents", r.permissionEvents, paired(r.permissionEvents, (e) => permissionEventFacts([e], r.eventPermissions, tc), F.permissionEvents));
    put("payments", r.payments, paired(r.payments, (p) => paymentFacts([p], r.paymentPermissions), F.payments));
    put("redemptions", r.redemptions, paired(r.redemptions, (dr) => redemptionFacts([dr]), F.redemptions));
    put("creditLines", r.creditLines, paired(r.creditLines, (cl) => creditLineFacts([cl]), F.creditLines));
    const facts = inPageOrder(ex.page.rows, built);
    // The tx anchors facts (totals.facts) though this page holds none past the end: an empty page, never a 404.
    if (facts.length || (ex.totals?.facts ?? 0) > 0) {
      notes.push(TX_SCOPE_NOTE, ...notDeterminableNotes(facts));
      const page = { next: ex.page.next, ...(ex.page.groups ? { groups: ex.page.groups } : {}) };
      return { status: 200, body: { txHash, chainId, asOfBlock: asOfBlock.toString(), totals: ex.totals, facts: withUtc(withOwnParties(chainId, facts)), ...page, notes } };
    }
  }
  const facts: TxFact[] = ex.page ? [] : [
    ...paired(r.records, (e) => recordFacts([e], labels.get(e) ?? null, undefined, tc), F.records),
    ...paired(r.vaultPayments, (p) => vaultPaymentFacts([p], labels.get(p) ?? null), F.vaultPayments),
    ...paired(r.permissions, (p) => permissionFacts([p], tc), F.permissions),
    // S251 B7: an approval or revocation is its own fact unless it is the log its permission row cites (then the
    // permission fact above, or on its own tx, is that log's fact): zero or one fact per row.
    ...r.permissionEvents.flatMap((e) => permissionEventFacts([e], r.eventPermissions, tc).map((f) => ({ ...f, ...subjectOf(e, F.permissionEvents) }))),
    ...paired(r.payments, (p) => paymentFacts([p], r.paymentPermissions), F.payments),
    ...paired(r.redemptions, (d) => redemptionFacts([d]), F.redemptions),
    ...paired(r.creditLines, (c) => creditLineFacts([c]), F.creditLines),
  ].sort((a, b) => (BigInt(a.cite.block) === BigInt(b.cite.block) ? a.cite.logIndex - b.cite.logIndex : BigInt(a.cite.block) < BigInt(b.cite.block) ? -1 : 1));

  if (facts.length) {
    notes.push(TX_SCOPE_NOTE, ...notDeterminableNotes(facts));
    if (x.extras && ex.totals === null) notes.push(READ_TOTALS_STOPPED);
    // No limit: today's answer, unchanged, with totals last (S256).
    return { status: 200, body: { txHash, chainId, asOfBlock: asOfBlock.toString(), facts: withUtc(withOwnParties(chainId, facts)), notes, ...(x.extras ? { totals: ex.totals } : {}) } };
  }

  const base = { txHash, chainId, asOfBlock: asOfBlock.toString(), notes: [TX_SCOPE_NOTE] };
  let block: bigint | "pending" | null;
  try {
    block = await d.txBlock(txHash);
  } catch {
    return {
      status: 404,
      body: { error: `the record holds no fact anchored by tx ${txHash}; whether chain ${chainId} has it above the indexed block is not determinable (chain lookup failed)`, reason: "not-determinable", txBlock: null, ...base },
    };
  }
  if (block === null) return { status: 404, body: { error: `chain ${chainId} has no transaction ${txHash}`, reason: "unknown-hash", txBlock: null, ...base } };
  if (block === "pending") return { status: 404, body: { error: `tx ${txHash} is pending, in no block yet`, reason: "not-indexed", txBlock: null, ...base } };
  if (block > asOfBlock)
    return { status: 404, body: { error: `tx ${txHash} is at block ${block}; chain ${chainId} is indexed up to ${asOfBlock}`, reason: "not-indexed", txBlock: block.toString(), ...base } };
  return { status: 404, body: { error: `the record holds no fact anchored by tx ${txHash} (block ${block}, indexed up to ${asOfBlock})`, reason: "no-fact", txBlock: block.toString(), ...base } };
}
