// NablaZ's own subjects: the accounts NablaZ itself operates, named so that anyone or any agent reading the record is
// told by the reader itself that the subject is NablaZ's own. One committed list, keyed by chain id and subject (a
// 20-byte address or a 32-byte V3 key subject).
//
// A label only, stated by NablaZ: it is served as its own optional field (OWN_SUBJECT_FIELD) beside the answer and
// never changes an evidence label, a permission link, an order or a count. It is not a fact read from the record and
// does not say anything was checked. Absent for every subject not on the list, so those answers are unchanged.

export const OWN_SUBJECT_FIELD = "ownSubject";
export const OWN_SUBJECT_STATED_BY = "NablaZ";
export const OWN_SUBJECT_NOTE = "A label NablaZ states about an account it operates itself. It is not a fact read from the record, and it changes no fact, label, order or count.";

export type OwnSubjectRow = { chainId: number; subject: string; label: string };
export type OwnSubject = { label: string; statedBy: typeof OWN_SUBJECT_STATED_BY; note: typeof OWN_SUBJECT_NOTE };

/** The served list. Add a row only when its subject exists on that chain. */
export const OWN_SUBJECTS: readonly OwnSubjectRow[] = [
  { chainId: 42161, subject: "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c", label: "NablaZ's test account" },
  { chainId: 42161, subject: "0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0", label: "NablaZ's own agent account" },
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
