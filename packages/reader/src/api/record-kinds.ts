// One list of every record kind (src/derive.ts KIND_NAMES, and UNPRICEABLE): what GET /feed and GET /count do with it.
// Either it is served as a feed kind, or it is not, and the reason is written here. Both doors take their kinds from this
// list, and test/unit/record-kinds.test.ts fails when a kind is missing.
//
// "Not served" is about the feed and the count only: every indexed entry, of any kind, is on its subject's page
// (GET /read/:chainId/:subject) and on its transaction's. In src/api/, which Ponder leaves out of the build id.

import type { KindName } from "../derive";
import type { FeedKind } from "./feed";

export type KindRuling = { servedAs: FeedKind } | { notServed: string };

const ACCOUNT_CHANGE = "it changes how one account is set up, and moves no money and records no work";
const ACCOUNT_SAFETY = "it is a safety step inside one account, and moves no money and records no work";
const OWN_FUNDS = "it moves an account's own funds into or out of a place that holds them, and pays nobody";
const OBLIGATION = "it is one step of an obligation, and means little without the obligation's other steps";
const CONSENT = "it says who may write to the record about a subject, not what an agent did";

export const RECORD_KIND_RULINGS: Readonly<Record<KindName, KindRuling>> = {
  ACCOUNT_OPENED: { servedAs: "account" },
  GRANT_SET: { servedAs: "grant" },
  ACTION_STATEMENT: { servedAs: "action" },

  GRANT_REVOKED: { notServed: "the feed's revocation kind is today a spend permission first seen by its revocation, not the end of a grant already shown" },
  PAY: { notServed: "the feed's payments are settlements shown with their authorization, and this entry is not paired with one" },
  PAY_AUTHORIZED: { notServed: "it sets money aside for a payment, and the payment's own item cites it as the funding" },
  COUNTERPARTY_CONFIRMATION: { notServed: "it means something only beside the entry it confirms, and the feed does not check that link" },
  EXTERNAL_ATTESTATION: { notServed: "it is one party's statement about another, and a feed item does not name the writer" },
  PROOF_ACCEPTED: { notServed: "it says a proof was accepted, and a feed item does not name the proof or who accepted it" },

  APPROVE: { notServed: "it lets a spender take a token later, and is not a payment" },
  VAULT_SWEPT: { notServed: OWN_FUNDS },
  DEPOSIT: { notServed: OWN_FUNDS },
  WITHDRAW: { notServed: OWN_FUNDS },
  ENCUMBER: { notServed: "it locks an account's own funds, and pays nobody" },
  RELEASE: { notServed: "it unlocks an account's own funds, and pays nobody" },
  UNPRICEABLE: { notServed: "the entry itself does not say how much moved or to whom" },

  OBLIGATION_OPENED: { notServed: OBLIGATION },
  REPAY: { notServed: OBLIGATION },
  OBLIGATION_CLOSED: { notServed: OBLIGATION },

  CONSENT_GRANTED: { notServed: CONSENT },
  CONSENT_REVOKED: { notServed: CONSENT },

  CONTROLLER_ROTATED: { notServed: ACCOUNT_CHANGE },
  IMPLEMENTATION_CHANGED: { notServed: ACCOUNT_CHANGE },
  DEPENDENCY_SET: { notServed: ACCOUNT_CHANGE },
  HOOK_SURFACE_SET: { notServed: ACCOUNT_CHANGE },
  RISK_TIER_SET: { notServed: ACCOUNT_CHANGE },
  DESCRIPTOR_SET: { notServed: ACCOUNT_CHANGE },
  KEY_SET_CHANGED: { notServed: "it changes which keys sign for a subject, and moves no money and records no work" },

  KILL_SWITCH: { notServed: ACCOUNT_SAFETY },
  GUARDIAN_SET: { notServed: ACCOUNT_SAFETY },
  RECOVERY_INITIATED: { notServed: ACCOUNT_SAFETY },
  RECOVERY_CANCELLED: { notServed: ACCOUNT_SAFETY },

  REFUSED: { notServed: "the name is reserved, and the record accepts no entry of this kind" },
};

/** An entry whose kind the reader has no name for (record_entries.kind_name is null). */
export const UNNAMED_KIND_RULING: KindRuling = { notServed: "the reader has no name for the kind, so it cannot say what the entry is" };

export const rulingText = (r: KindRuling): string => ("servedAs" in r ? `served as ${r.servedAs}` : `not served, because ${r.notServed}`);

/** The names that have no ruling. */
export const missingRulings = (names: readonly string[]): string[] => names.filter((n) => !Object.hasOwn(RECORD_KIND_RULINGS, n));
