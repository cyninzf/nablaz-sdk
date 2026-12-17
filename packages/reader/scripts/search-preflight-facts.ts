// S257: preflight check (d)'s fact check (ChatGPT's third check). For each case the preflight picks a row from the
// database (chain, tx, log index; and for a record entry its subject and writer), then asks GET /search's own route.
// A 200 is not enough: the answer must carry that very fact, from the source the row's table serves, with the label the
// row must have.
//
// - A V3 self-statement (writer = subject, on NablaRecordV3): the label follows from the row alone, so it is compared
//   exactly: "(f) self-statement — written by <writer> about itself", shape f, the fact naming the V3 emitter. This is
//   the class an off-chain writer's own entry falls in (a support agent's "ticket closed", a coding agent's "merged").
// - A NablaZ account's own entry, or its vault payment: the exact label (a)-(d) depends on the mandate at the row's log,
//   which the route reads with the same code as GET /read, so comparing against it would prove nothing. What the row
//   alone fixes is checked instead: a NablaZ label (shape a, b, c or d, the label opening with that letter), never (e)
//   or (f), and never missing (a label not looked up past the budget is a FAIL here: nothing was verified).
//
// Each check returns one line: starting "FAIL" on a mismatch, else what was verified.

import { selfStatementLabel } from "../src/api/nabla-label.ts";

export type PickedFact = {
  chainId: number;
  tx: string;
  logIndex: number;
  source: "nablaz:record" | "nablaz:vault_payment";
  /** Record entries only: the subject the fact must name. */
  subject?: string;
} & ({ expect: "nablaz-label" } | { expect: "v3-self-statement"; writer: string; emitter: string });

type ServedFact = {
  source?: unknown;
  label?: unknown;
  shape?: unknown;
  labelNote?: unknown;
  subject?: unknown;
  cite?: { chainId?: unknown; tx?: unknown; logIndex?: unknown };
  terms?: Record<string, unknown>;
};

const lower = (x: unknown) => (typeof x === "string" ? x.toLowerCase() : x);
const where = (p: PickedFact) => `chain ${p.chainId}, tx ${p.tx.slice(0, 10)}..., log ${p.logIndex}`;

/** The expected label of a V3 self-statement, from its writer as stored. */
export const v3SelfStatementLabel = (writer: string) => selfStatementLabel(writer as `0x${string}`);

export function checkFact(body: { facts?: ServedFact[] }, p: PickedFact): string {
  const at = (body.facts ?? []).filter(
    (f) => Number(f.cite?.chainId) === p.chainId && lower(f.cite?.tx) === lower(p.tx) && Number(f.cite?.logIndex) === p.logIndex,
  );
  if (at.length === 0) return `FAIL: the selected fact (${where(p)}) is not in the answer (${body.facts?.length ?? 0} facts)`;
  const f = at.find((x) => x.source === p.source);
  if (!f) return `FAIL: the fact at ${where(p)} is served from ${at.map((x) => String(x.source)).join(", ")}, not ${p.source}`;
  if (p.subject !== undefined && lower(f.subject) !== lower(p.subject)) return `FAIL: the fact at ${where(p)} names subject ${String(f.subject)}, not ${p.subject}`;
  if (f.label === null || f.label === undefined)
    return `FAIL: the fact at ${where(p)} carries no label${f.labelNote ? ` (${String(f.labelNote)})` : ""}: nothing was verified`;
  const label = String(f.label);
  if (p.expect === "v3-self-statement") {
    const want = v3SelfStatementLabel(p.writer);
    if (label !== want || f.shape !== "f") return `FAIL: the V3 self-statement at ${where(p)} is labelled "${label}" (shape ${String(f.shape)}), not "${want}" (shape f)`;
    if (lower(f.terms?.emitter) !== lower(p.emitter)) return `FAIL: the V3 self-statement at ${where(p)} names emitter ${String(f.terms?.emitter)}, not NablaRecordV3 ${p.emitter}`;
    return `the fact at ${where(p)}: ${p.source}, emitter NablaRecordV3, label "${label}" as its row requires`;
  }
  const shape = String(f.shape);
  if (!["a", "b", "c", "d"].includes(shape) || !label.startsWith(`(${shape})`))
    return `FAIL: the account's fact at ${where(p)} is labelled "${label}" (shape ${shape}): not a NablaZ label (a)-(d)`;
  return `the fact at ${where(p)}: ${p.source}, a NablaZ label "${label.slice(0, 60)}${label.length > 60 ? "..." : ""}"`;
}
