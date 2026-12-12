// S251 (finding 6): a rater's own indexed payments, labelled for feedback grounding (GET /read). Two rules the subject
// page broke before: a rater's payment takes its label from the RATER's permission rows (the subject's payments name
// other permissions, so the subject's map left a rater's payment unlabelled or labelled by chance), and an SPM payment
// matches its Transfer by token as well as by transaction, payee and amount.

import type { Hex } from "viem";
import { paymentFacts, type LabelledPayment, type RaterTransfer } from "../read";
import { permissionIdOf } from "./feed";

type Row = Record<string, any>;
const lc = (a: string) => a.toLowerCase();

/** The external_permissions ids a rater's payment rows name (the rows to load before labelling them). */
export function raterPermissionIds(payments: Row[]): string[] {
  return [...new Set(payments.map(permissionIdOf).filter((x): x is string => !!x))];
}

/**
 * Each of the rater's payment rows that matches one of its Transfers, as a labelled fact. `permissions` must be the
 * rows of raterPermissionIds(payments), by id. A delegation payment row is its Transfer log; an SPM payment row is
 * SpendPermissionUsed, so its Transfer is the one in the same tx, in the same token, to the same payee, for the same
 * amount.
 */
export function labelRaterPayments(payments: Row[], transfers: RaterTransfer[], permissions: Map<string, Row>): LabelledPayment[] {
  const facts = paymentFacts(payments, permissions);
  const out: LabelledPayment[] = [];
  payments.forEach((p, i) => {
    const t =
      p.source === "spm"
        ? transfers.find((x) => lc(x.tx) === lc(p.txHash) && lc(x.token) === lc(p.token) && lc(x.to) === lc(p.payee) && x.amount === p.amount)
        : transfers.find((x) => lc(x.tx) === lc(p.txHash) && x.logIndex === p.logIndex);
    if (t) out.push({ fact: facts[i]!, tx: p.txHash as Hex, transferLogIndex: t.logIndex });
  });
  return out;
}
