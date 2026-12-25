// NablaZ's own subjects: the accounts NablaZ itself operates, named so that anyone or any agent reading the record is
// told by the reader itself that the subject is NablaZ's own. One committed list, keyed by chain id and subject (a
// 20-byte address or a 32-byte V3 key subject).
//
// A label only, stated by NablaZ: it is served as its own optional field (OWN_SUBJECT_FIELD) beside the answer and
// never changes an evidence label, a permission link, an order or a count. It is not a fact read from the record and
// does not say anything was checked. Absent for every subject not on the list, so those answers are unchanged.
//
// A fact that names one of these accounts as another party (its counterparty, payee, grantee, ...) carries
// OWN_COUNTERPARTIES_FIELD: one row per field that names it, with the same label. The fact's terms are left as they are.

export const OWN_SUBJECT_FIELD = "ownSubject";
export const OWN_COUNTERPARTIES_FIELD = "ownCounterparties";
export const OWN_SUBJECT_STATED_BY = "NablaZ";
export const OWN_SUBJECT_NOTE = "A label NablaZ states about an account it operates itself. It is not a fact read from the record, and it changes no fact, label, order or count.";

export type OwnSubjectRow = { chainId: number; subject: string; label: string };
export type OwnSubject = { label: string; statedBy: typeof OWN_SUBJECT_STATED_BY; note: typeof OWN_SUBJECT_NOTE };

/**
 * The served list. Add an address only when it exists on that chain. A key or set id may be listed before its first
 * entry: it is computed from its public members and threshold (genesisId, src/record-v3.ts), which the unit test repeats.
 */
export const OWN_SUBJECTS: readonly OwnSubjectRow[] = [
  { chainId: 42161, subject: "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c", label: "NablaZ's test account" },
  { chainId: 42161, subject: "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0", label: "NablaZ's own agent account" },
  { chainId: 42161, subject: "0xf979fc4ee9063958d3aa72e5a6406164fedeb8060e3f810dd4aaf68671d4f83e", label: "NablaZ's test account (write rehearsal)" },
];

const ADDRESS = /^0x[0-9a-f]{40}$/;
const KEY = /^0x[0-9a-f]{64}$/;

/**
 * A subject's one key: a 20-byte address, or a 32-byte id, lower-case. An address-form 32-byte id (top 96 bits zero)
 * is the address it pads, as GET /read reads it. Anything else: null.
 */
export function subjectKey(subject: string): string | null {
  const s = subject.toLowerCase();
  if (ADDRESS.test(s)) return s;
  if (KEY.test(s)) return s.startsWith("0x000000000000000000000000") ? `0x${s.slice(26)}` : s;
  return null;
}

export function ownSubjectIndex(rows: readonly OwnSubjectRow[]): Map<string, OwnSubject> {
  const m = new Map<string, OwnSubject>();
  for (const r of rows) {
    const k = subjectKey(r.subject);
    if (k === null) throw new Error(`own subject on chain ${r.chainId} is not an address or a 32-byte id`);
    m.set(`${r.chainId}:${k}`, { label: r.label, statedBy: OWN_SUBJECT_STATED_BY, note: OWN_SUBJECT_NOTE });
  }
  return m;
}

const SERVED = ownSubjectIndex(OWN_SUBJECTS);

/** The label for a subject on a chain, or null when it is not one of NablaZ's own. */
export function ownSubjectOf(chainId: number, subject: string | null | undefined, index: Map<string, OwnSubject> = SERVED): OwnSubject | null {
  if (typeof subject !== "string") return null;
  const k = subjectKey(subject);
  return k === null ? null : (index.get(`${chainId}:${k}`) ?? null);
}

/** The field to spread into an answer: { ownSubject } for a listed subject, {} otherwise (the answer unchanged). */
export function ownSubjectField(chainId: number, subject: string | null | undefined, index?: Map<string, OwnSubject>): { ownSubject?: OwnSubject } {
  const o = ownSubjectOf(chainId, subject, index);
  return o ? { [OWN_SUBJECT_FIELD]: o } : {};
}

/**
 * An answer whose top-level `subject` is listed, with the field right after `subject`; any other answer is returned
 * as the same object.
 */
export function withOwnSubject<T extends { subject: string }>(chainId: number, body: T, index?: Map<string, OwnSubject>): T {
  const f = ownSubjectField(chainId, body.subject, index);
  if (!f.ownSubject) return body;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    out[k] = v;
    if (k === "subject") out[OWN_SUBJECT_FIELD] = f.ownSubject;
  }
  return out as T;
}

/** Facts or feed items each naming a subject on one chain: a listed one gains the field, every other is the same object. */
export function withOwnSubjects<T extends { subject?: string | null }>(chainId: number | ((item: T) => number), items: T[], index?: Map<string, OwnSubject>): T[] {
  return items.map((i) => {
    const f = ownSubjectField(typeof chainId === "number" ? chainId : chainId(i), i.subject, index);
    return f.ownSubject ? { ...i, ...f } : i;
  });
}

/**
 * The terms of a fact (src/api/read.ts builders) that name a party, by their names there. `vault`, `submitter` and
 * `executor` are how a payment ran, not who it was with, and are left out.
 */
export const PARTY_FIELDS = ["counterparty", "writer", "payer", "payee", "subject", "grantee", "rootDelegator", "delegator", "delegate", "redeemer", "lender", "party", "authorizer", "intake", "finalReceiver", "rater"] as const;
/** Where a permission's own terms name who it allows (src/api/permission-terms.ts): the address of each value. */
export const PERMISSION_PARTY_FIELD = "permissionTerms.counterparty";

export type OwnCounterparty = { field: string; address: string } & OwnSubject;

/** Every field of a fact's terms that names a listed account other than `subject`, in the order of PARTY_FIELDS. */
export function ownCounterpartiesOf(chainId: number, terms: Record<string, unknown>, subject: string | null | undefined, index?: Map<string, OwnSubject>): OwnCounterparty[] {
  const me = typeof subject === "string" ? subjectKey(subject) : null;
  const permitted = (terms.permissionTerms as { counterparty?: { values?: unknown } } | undefined)?.counterparty?.values;
  const named: [string, unknown][] = [
    ...PARTY_FIELDS.map((f): [string, unknown] => [f, terms[f]]),
    ...(Array.isArray(permitted) ? permitted.map((v): [string, unknown] => [PERMISSION_PARTY_FIELD, (v as { address?: unknown } | null)?.address]) : []),
  ];
  return named.flatMap(([field, address]) => {
    if (typeof address !== "string" || subjectKey(address) === me) return [];
    const o = ownSubjectOf(chainId, address, index);
    return o ? [{ field, address, ...o }] : [];
  });
}

/**
 * Facts as served: one whose own `subject` is listed gains OWN_SUBJECT_FIELD, one that names a listed account as another
 * party gains OWN_COUNTERPARTIES_FIELD, every other is the same object. `pageSubject`: whose page this is, where the facts
 * carry no subject of their own (GET /read/:chainId/:subject, which labels it once beside the answer's `subject`).
 */
export function withOwnParties<T extends { terms: Record<string, unknown>; subject?: string | null }>(chainId: number | ((fact: T) => number), facts: T[], pageSubject?: string, index?: Map<string, OwnSubject>): T[] {
  const chainOf = typeof chainId === "number" ? () => chainId : chainId;
  return withOwnSubjects(chainOf, facts, index).map((f) => {
    const parties = ownCounterpartiesOf(chainOf(f), f.terms, pageSubject ?? f.subject, index);
    return parties.length ? { ...f, [OWN_COUNTERPARTIES_FIELD]: parties } : f;
  });
}
