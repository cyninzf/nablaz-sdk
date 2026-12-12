// S251 (finding 8): the vault settlements self-dealing can count. A settlement whose Transfer was not paired (payee
// and value null, vault_payments) has no payee or amount to test, so it is left out; it is never a zero payment, and
// the read says how many were left out.

import type { Address } from "viem";
import type { Payment } from "../read";

type Row = Record<string, any>;

export const unpairedNote = (n: number) =>
  `self-dealing: ${n} vault settlement${n === 1 ? "" : "s"} with no paired Transfer ${n === 1 ? "is" : "are"} not counted (payee and amount not determinable)`;

/** The vault settlements with a paired Transfer, as self-dealing payments, and the note for the ones without. */
export function vaultSettlementPayments(chainId: number, rows: Row[]): { payments: Payment[]; notes: string[] } {
  const paired = rows.filter((p) => p.payee !== null && p.value !== null);
  const unpaired = rows.length - paired.length;
  return {
    payments: paired.map((p) => ({
      payee: p.payee as Address,
      token: p.token as Address,
      value: p.value as bigint,
      block: p.blockNumber,
      cite: { chainId, block: String(p.blockNumber), tx: p.txHash, logIndex: p.logIndex },
    })),
    notes: unpaired > 0 ? [unpairedNote(unpaired)] : [],
  };
}
