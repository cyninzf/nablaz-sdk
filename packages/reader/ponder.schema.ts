import { index, onchainTable, type PgColumnsBuilders } from "ponder";

// Every row carries chainId, block, tx hash, log index and the command that reproduces it. Rows hold
// facts and counts only.
// feed (R-S215-4, amending R-S213-6): (block_timestamp, chain_id, block_number, log_index), ascending, on the four
// tables GET /feed reads (src/api/feed.ts); its ORDER BY is that key descending, so the index is read backward.
// Explicit names under 63 characters (Ponder's derived names would be truncated). No partial or kind_name index: a
// partial index would hard-code the feed kinds; revisit if the records page measures above 50 ms in production.
// /feed stays off (NABLAZ_FEED) until a plain EXPLAIN shows these used (S213-L1).
// tx (R-S226-4): (chain_id, tx_hash) on the six tables GET /read/:chainId/tx/:txHash searches (src/api/tx.ts,
// TX_SEARCHED); its queries are equality on both. Explicit names, as feed. The door stays off (NABLAZ_TX) until a plain
// EXPLAIN shows these used (scripts/explain.mjs).
// search (S254, GET /search, src/api/search.ts): each arm of its statement is equality on chain_id plus a range on one
// more column, and every such pair has an index leading with it: the block time (the *_feed indexes, or *_time where a
// table has none), the amount (*_amount: chain_id, token, amount) and each party column a counterparty prefix is
// matched on (the per-side indexes; a prefix is the half-open range [prefix, prefix + 1)). Explicit names, as feed.
// page (GET /read, a subject's page newest first): (chain_id, column, block_number, log_index) on the fourteen columns a
// subject is found by, so a search on one column is read backward in the page's own order with no sort
// (test/unit/read-indexes.test.ts). Each stands for the (chain_id, column) index it leads with.
// The door stays off (NABLAZ_SEARCH) until a plain EXPLAIN on the served schema shows these used.

const evidence = (t: PgColumnsBuilders) => ({
  chainId: t.integer().notNull(),
  blockNumber: t.bigint().notNull(),
  blockTimestamp: t.bigint().notNull(),
  txHash: t.hex().notNull(),
  logIndex: t.integer().notNull(),
  /** `cast logs` for this row's log. */
  reproduce: t.text().notNull(),
  /** The same query as a raw eth_getLogs request body. */
  reproduceGetLogs: t.text().notNull(),
});

/**
 * Every RecordEntry (v1, V2) and RecordEntryV3 (record-v3.md §7 R1), raw: every field of the event, decoded per
 * topic0 into this one row type. subject, writer and counterparty are ids: an address-form id is stored as its 20-byte
 * address (so v1, V2 and V3 rows about one address share (chain_id, subject)), a V3 key or set id as its 32 bytes
 * (src/record-v3.ts idRef). seq is per emitter (R3): order across emitters by (block_number, log_index), never seq.
 */
export const recordEntries = onchainTable(
  "record_entries",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    emitter: t.hex().notNull(),
    subject: t.hex().notNull(),
    kind: t.hex().notNull(),
    /** The kind's name if the hash is a known kind, else null. */
    kindName: t.text(),
    writer: t.hex().notNull(),
    writerAuth: t.hex().notNull(),
    counterparty: t.hex().notNull(),
    counterpartyAuth: t.hex().notNull(),
    policyHash: t.hex().notNull(),
    policyVersion: t.bigint().notNull(),
    asset: t.hex().notNull(),
    amount: t.bigint().notNull(),
    amountCommitment: t.hex().notNull(),
    obligationRef: t.hex().notNull(),
    source: t.hex().notNull(),
    time: t.bigint().notNull(),
    seq: t.bigint().notNull(),
    /** tx.from of the transaction that carried the entry. */
    submitter: t.hex().notNull(),
    // R1: V3's fields. Null (absent) on v1 and V2 entries; on V3, as emitted (0 = not stated).
    /** Writer-claimed time of the action; `time` stays the anchor (R6). */
    occurredAt: t.bigint(),
    /** COSE algorithm id of evidenceDigest, decoded as signed int32 (-16 = SHA-256); 0 = no evidence. */
    digestAlg: t.integer(),
    evidenceDigest: t.hex(),
    /** The cited entry (emitter, subject id, seq); null when the entry cites nothing (R7). */
    citesRecord: t.hex(),
    citesSubject: t.hex(),
    citesSeq: t.bigint(),
    /**
     * R4 / F11: a v1 or V2 account-authority entry written after the account handed its authority to NablaRecordV3
     * (record_handoffs). Kept raw, never counted as the account's authority. False on every other row.
     */
    authorityIgnored: t.boolean().notNull(),
  }),
  (t) => ({
    bySubject: index().on(t.chainId, t.subject, t.seq),
    bySubjectNewest: index("record_entries_subject").on(t.chainId, t.subject, t.blockNumber, t.logIndex),
    feed: index("record_entries_feed").on(t.blockTimestamp, t.chainId, t.blockNumber, t.logIndex),
    tx: index("record_entries_tx").on(t.chainId, t.txHash),
    amount: index("record_entries_amount").on(t.chainId, t.asset, t.amount),
    byCounterparty: index("record_entries_counterparty").on(t.chainId, t.counterparty),
  }),
);

/** OBLIGATION_OPENED / REPAY / OBLIGATION_CLOSED, one row per entry, grouped by obligationRef. */
export const obligationPairs = onchainTable(
  "obligation_pairs",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    /**
     * The record that emitted the entry. obligationRef = keccak256(abi.encode(subject, seq)) and each record keeps its
     * own per-subject seq, so the same ref can occur on NablaRecord and NablaRecordV2: pairing stays within one record.
     */
    emitter: t.hex().notNull(),
    subject: t.hex().notNull(),
    obligationRef: t.hex().notNull(),
    role: t.text().notNull(), // OPENED | REPAY | CLOSED
    /** record_entries.id of the OBLIGATION_OPENED this entry belongs to; null if not seen or ref is 0. */
    openedEntryId: t.text(),
    counterparty: t.hex().notNull(),
    asset: t.hex().notNull(),
    amount: t.bigint().notNull(),
    time: t.bigint().notNull(),
  }),
  (t) => ({ byRef: index().on(t.chainId, t.obligationRef) }),
);

/**
 * NablaRecordV2 ConsentRegistered / ConsentRevoked (G1-A), and NablaRecordV3's (R8: new topic0s, bytes32 parties, ids in
 * record_entries' form), one row per event; a consent is honoured only by the emitter that registered it. A consent lets `writer` write the
 * listed kinds about `subject`; the matching CONSENT_GRANTED / CONSENT_REVOKED RecordEntry rows sit in record_entries.
 */
export const consentEvents = onchainTable(
  "consent_events",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    emitter: t.hex().notNull(),
    event: t.text().notNull(), // REGISTERED | REVOKED
    subject: t.hex().notNull(),
    consentId: t.hex().notNull(),
    writer: t.hex().notNull(),
    /** REGISTERED only. */
    kinds: t.hex().array(),
    counterparty: t.hex(),
    scope: t.hex(),
    validAfter: t.bigint(),
    validUntil: t.bigint(),
    maxEntries: t.bigint(),
    /** REVOKED only: entries written under the consent before it was revoked. */
    used: t.bigint(),
  }),
  (t) => ({ bySubject: index().on(t.chainId, t.subject), byConsent: index().on(t.chainId, t.consentId) }),
);

/**
 * NablaRecordV3 SubjectGenesis / SignerSetChanged (R5), one row per event. A key or set subject's signers: its
 * GENESIS preimage (once), then each CHANGED set in order; the current set is the last row.
 */
export const subjectSigners = onchainTable(
  "subject_signers",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    emitter: t.hex().notNull(),
    event: t.text().notNull(), // GENESIS | CHANGED
    subject: t.hex().notNull(),
    /** CHANGED only: the seq of its KEY_SET_CHANGED entry. */
    seq: t.bigint(),
    threshold: t.bigint().notNull(),
    /** Canonical signers: a 20-byte address, or `verifier ‖ key`. */
    members: t.hex().array().notNull(),
    /** setHash(threshold, members): what the record stores as the subject's authority. */
    setHash: t.hex().notNull(),
    /** GENESIS only: the id recomputed from the preimage equals the subject (R5); a mismatch is never displayed. */
    idMatches: t.boolean(),
  }),
  (t) => ({ bySubject: index().on(t.chainId, t.subject) }),
);

/** NablaRecordV3 VerifierAdded (§3): the append-only verifier list, one row per listed verifier. */
export const recordVerifiers = onchainTable("record_verifiers", (t) => ({
  id: t.text().primaryKey(), // chainId-emitter-verifier
  ...evidence(t),
  emitter: t.hex().notNull(),
  verifier: t.hex().notNull(),
  keyType: t.hex().notNull(),
  keyLength: t.integer().notNull(),
  codehash: t.hex().notNull(),
}));

/**
 * S251 A2 (#69 ruling 5): NablaRecordV3's verifier governance before VerifierAdded. One row per VerifierProposed (with
 * its eta) or VerifierCancelled. A proposal is pending until a VerifierAdded or a VerifierCancelled for the verifier
 * follows it; the table keeps every event.
 */
export const recordVerifierProposals = onchainTable(
  "record_verifier_proposals",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    emitter: t.hex().notNull(),
    event: t.text().notNull(), // PROPOSED | CANCELLED
    verifier: t.hex().notNull(),
    keyType: t.hex().notNull(),
    /** PROPOSED only. */
    keyLength: t.integer(),
    codehash: t.hex(),
    eta: t.bigint(),
  }),
  (t) => ({ byVerifier: index().on(t.chainId, t.emitter, t.verifier) }),
);

/**
 * S251 A3 (#69 ruling 5): one row per member of each subject_signers row, so a member, and a passkey by its
 * webPublicKeyId, can be looked up in reverse. webPublicKeyId only for a key member whose verifier is an indexed
 * P-256/WebAuthn verifier of the same record (record_verifiers keyType), else null.
 */
export const signerMembers = onchainTable(
  "signer_members",
  (t) => ({
    id: t.text().primaryKey(), // the subject_signers row id - member position
    ...evidence(t),
    emitter: t.hex().notNull(),
    /** The subject_signers row this member is in. */
    signersRowId: t.text().notNull(),
    subject: t.hex().notNull(),
    position: t.integer().notNull(),
    member: t.hex().notNull(),
    /** signerId(member): the address's topic form, or keccak256(verifier ‖ key). */
    signerId: t.hex().notNull(),
    verifier: t.hex(),
    webPublicKeyId: t.hex(),
  }),
  (t) => ({
    byWebPublicKeyId: index().on(t.chainId, t.webPublicKeyId),
    bySignerId: index().on(t.chainId, t.signerId),
  }),
);

/**
 * NablaRecordV3 AuthorityEpochAdvanced (record-v3.md §7 R5, #381): an address subject advanced its own authority epoch
 * (advanceEpoch). Not a record entry: no seq moves, nothing on the record changes. A key or set subject's epoch is the
 * count of its SignerSetChanged rows (subject_signers), never a row here.
 */
export const authorityEpochs = onchainTable(
  "authority_epochs",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    emitter: t.hex().notNull(),
    /** The address subject, in the reader's 20-byte form. */
    subject: t.hex().notNull(),
    epoch: t.bigint().notNull(),
  }),
  (t) => ({ bySubject: index().on(t.chainId, t.subject) }),
);

/**
 * R4 hand-off: a v1/V2 IMPLEMENTATION_CHANGED naming an implementation whose RECORD() is the chain's NablaRecordV3 at
 * that block. From the entry after it, the account's authority entries continue on V3 only.
 */
export const recordHandoffs = onchainTable("record_handoffs", (t) => ({
  id: t.text().primaryKey(), // chainId-account
  ...evidence(t),
  account: t.hex().notNull(),
  implementation: t.hex().notNull(),
  /** record_entries.id of the IMPLEMENTATION_CHANGED entry. */
  entryId: t.text().notNull(),
}));

/** Accounts, from NablaAccountFactoryPermanent and AccountRegistryV6 AccountCreated. */
export const accounts = onchainTable("accounts", (t) => ({
  id: t.text().primaryKey(), // chainId-account
  ...evidence(t), // first AccountCreated seen
  account: t.hex().notNull(),
  accountId: t.hex().notNull(),
  owner: t.hex().notNull(),
  viaFactory: t.boolean().notNull(),
  viaRegistry: t.boolean().notNull(),
}));

/** GRANT_SET per (subject, grantId): the grantee and the vault key derived from it. */
export const grants = onchainTable("grants", (t) => ({
  id: t.text().primaryKey(), // chainId-subject-grantId
  ...evidence(t), // latest GRANT_SET
  subject: t.hex().notNull(),
  grantId: t.hex().notNull(),
  grantee: t.hex().notNull(),
  agentId: t.bigint().notNull(),
  granteeKey: t.hex().notNull(),
  policyHash: t.hex().notNull(),
  policyVersion: t.bigint().notNull(),
}));

/** Grantee vaults, discovered from logs alone (P0-4): PAY_AUTHORIZED.counterpartyAuth plus the funding Transfer. */
export const vaults = onchainTable("vaults", (t) => ({
  id: t.text().primaryKey(), // chainId-vault
  ...evidence(t), // first PAY_AUTHORIZED naming it
  vault: t.hex().notNull(),
  account: t.hex().notNull(),
  grantee: t.hex().notNull(),
  /** From the GRANT_SET of the funding grant; null if that GRANT_SET was not seen. */
  granteeKey: t.hex(),
  /** CREATE2 prediction from the logged (account, granteeKey) equals the vault. Null if no key. */
  create2Matches: t.boolean(),
  /** A Transfer(account → vault) sits in the same tx as the PAY_AUTHORIZED. */
  fundingTransferSeen: t.boolean().notNull(),
}));

/** Latest PAY_AUTHORIZED per (vault, token): what a later settlement is paired to from logs. */
export const vaultFundings = onchainTable("vault_fundings", (t) => ({
  id: t.text().primaryKey(), // chainId-vault-token
  ...evidence(t),
  vault: t.hex().notNull(),
  token: t.hex().notNull(),
  account: t.hex().notNull(),
  grantId: t.hex().notNull(),
  policyHash: t.hex().notNull(),
  policyVersion: t.bigint().notNull(),
  amount: t.bigint().notNull(),
  fundingEntryId: t.text().notNull(),
  fundingCount: t.integer().notNull(),
}));

/** One row per settlement: USDC AuthorizationUsed(authorizer = vault) paired with its Transfer. */
export const vaultPayments = onchainTable(
  "vault_payments",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-authorizationUsedLogIndex
    ...evidence(t), // the AuthorizationUsed log
    token: t.hex().notNull(),
    vault: t.hex().notNull(),
    account: t.hex().notNull(),
    grantee: t.hex().notNull(),
    nonce: t.hex().notNull(),
    /** Transfer(vault → payee) paired to the AuthorizationUsed (P0-1). */
    transferLogIndex: t.integer(),
    reproduceTransfer: t.text(),
    payee: t.hex(),
    value: t.bigint(),
    /** tx.from. The party that submitted the settlement; never the counterparty. */
    submitter: t.hex().notNull(),

    // Grant, from logs: the latest PAY_AUTHORIZED for this vault and token before the settlement.
    grantIdFromLogs: t.hex(),
    fundingEntryId: t.text(),
    /** S251: that funding entry's own log, and how many fundings of this vault+token came at or before it. */
    fundingBlockNumber: t.bigint(),
    fundingBlockTimestamp: t.bigint(),
    fundingTxHash: t.hex(),
    fundingLogIndex: t.integer(),
    fundingCount: t.integer(),
    policyHash: t.hex(),
    policyVersion: t.bigint(),

    // R-S184-2 + R-B0-1: envelopeOf(account, granteeKey, token) read at N−1 and N, never inferred from
    // entries. This is the only field that needs state.
    envelopeLabel: t.text().notNull(),
    envelopeMandate: t.hex(),
    envelopeStatus: t.text().notNull(), // "determinate" | "not determinable (...)"
    envelopeGrantId: t.hex(),
    envelopeExpiry: t.bigint(),
    envelopeAtPrevGrantId: t.hex(),
    envelopeAtPrevExpiry: t.bigint(),
    envelopeAtBlockGrantId: t.hex(),
    envelopeAtBlockExpiry: t.bigint(),
    reproduceEnvelopeAtPrev: t.text(),
    reproduceEnvelopeAtBlock: t.text(),
    /** The envelope's grant equals the grant from logs. False flags an envelope re-funded without an entry. */
    grantMatchesEnvelope: t.boolean(),

    // R-D2B-6 batch-aware counts.
    settlements: t.integer().notNull(), // always 1: one per AuthorizationUsed log
    settlementOrdinalInTx: t.integer().notNull(), // 0-based among vault settlements in this tx
    settlementsInTx: t.integer().notNull(),
    calls: t.bigint(),
    callsStatus: t.text().notNull(),
  }),
  (t) => ({
    byAccount: index("vault_payments_account").on(t.chainId, t.account, t.blockNumber, t.logIndex),
    feed: index("vault_payments_feed").on(t.blockTimestamp, t.chainId, t.blockNumber, t.logIndex),
    tx: index("vault_payments_tx").on(t.chainId, t.txHash),
    amount: index("vault_payments_amount").on(t.chainId, t.token, t.value),
    byPayee: index("vault_payments_payee").on(t.chainId, t.payee),
  }),
);

/** Implementation per account: ERC-1967 Upgraded on the proxy and the record's IMPLEMENTATION_CHANGED. */
export const implementationHistory = onchainTable(
  "implementation_history",
  (t) => ({
    id: t.text().primaryKey(),
    ...evidence(t),
    account: t.hex().notNull(),
    source: t.text().notNull(), // "Upgraded" | "IMPLEMENTATION_CHANGED"
    implementation: t.hex().notNull(),
  }),
  (t) => ({ byAccount: index().on(t.chainId, t.account) }),
);

/** Distinct counterparties per subject, with first evidence and counts. */
export const counterparties = onchainTable(
  "counterparties",
  (t) => ({
    id: t.text().primaryKey(), // chainId-subject-counterparty
    ...evidence(t), // first evidence
    subject: t.hex().notNull(),
    counterparty: t.hex().notNull(),
    firstEvidence: t.text().notNull(), // "record_entry" | "vault_payment"
    firstEvidenceId: t.text().notNull(),
    recordEntryCount: t.integer().notNull(),
    vaultSettlementCount: t.integer().notNull(),
  }),
  (t) => ({ bySubject: index().on(t.chainId, t.subject) }),
);

// ── B4 part 1: external sources (s3 §6.4c) ───────────────────────────
// Every row carries the evidence columns above. `reproduce` here is the s3 §6.4b one-liner for the row's
// subject (src/oneliners.ts); `reproduceGetLogs` is the exact query for this row's log.

/** The permanent factory's own AccountCreated owner (never the registry's): R-S189-4 AMENDED 2 fallback. */
export const factoryAccounts = onchainTable("factory_accounts", (t) => ({
  id: t.text().primaryKey(), // chainId-account
  ...evidence(t),
  account: t.hex().notNull(),
  owner: t.hex().notNull(),
}));

/** A spend permission (SpendPermissionManager) or a redeemed delegation (DelegationManager). */
export const externalPermissions = onchainTable(
  "external_permissions",
  (t) => ({
    id: t.text().primaryKey(), // chainId-source-permissionId
    ...evidence(t), // first log naming it
    source: t.text().notNull(), // "spm" | "delegation_manager"
    /** SPM: the account. DelegationManager: the delegator of this delegation. */
    subject: t.hex().notNull(),
    /** SPM: the spender. DelegationManager: the delegate (ANY_DELEGATE 0x…0a11 for an open delegation). */
    grantee: t.hex().notNull(),
    /** SPM: the permission hash. DelegationManager: the delegation hash. */
    permissionId: t.hex().notNull(),
    shape: t.text().notNull(), // "a" | "b" | "c" | "d"
    label: t.text().notNull(),
    terms: t.json().notNull(),
    status: t.text().notNull(), // "approved" | "revoked" | "observed-by-use-only"
    /**
     * Which log first named it, the one the evidence columns cite: "approval" (SpendPermissionApproved), "revocation"
     * (SpendPermissionRevoked, its approval before the indexed range), "use" (SpendPermissionUsed, likewise) or
     * "redemption" (RedeemedDelegation: a delegation is signed off chain and seen only when redeemed). Only an
     * "approval" row is a grant on GET /feed (S251).
     */
    firstSeen: t.text().notNull(),
    useCount: t.integer().notNull(),
  }),
  (t) => ({
    bySubject: index("external_permissions_subject").on(t.chainId, t.subject, t.blockNumber, t.logIndex),
    byGrantee: index("external_permissions_grantee").on(t.chainId, t.grantee, t.blockNumber, t.logIndex),
    feed: index("external_permissions_feed").on(t.blockTimestamp, t.chainId, t.blockNumber, t.logIndex),
    tx: index("external_permissions_tx").on(t.chainId, t.txHash),
  }),
);

/**
 * Every SpendPermissionApproved and SpendPermissionRevoked, one row per log with its own evidence (S251). The
 * permission row (external_permissions) keeps the first log that named it and the latest status; a revocation or a
 * later approval is cited here.
 */
export const externalPermissionEvents = onchainTable(
  "external_permission_events",
  (t) => ({
    id: t.text().primaryKey(), // chainId-txHash-logIndex
    ...evidence(t),
    source: t.text().notNull(), // "spm"
    /** external_permissions.id of the permission it is about. */
    permissionRowId: t.text().notNull(),
    permissionId: t.hex().notNull(),
    subject: t.hex().notNull(),
    grantee: t.hex().notNull(),
    event: t.text().notNull(), // "approved" | "revoked"
    terms: t.json().notNull(),
  }),
  (t) => ({
    bySubject: index("external_permission_events_subject").on(t.chainId, t.subject, t.blockNumber, t.logIndex),
    byGrantee: index("external_permission_events_grantee").on(t.chainId, t.grantee, t.blockNumber, t.logIndex),
    byPermission: index().on(t.chainId, t.permissionRowId),
    tx: index("external_permission_events_tx").on(t.chainId, t.txHash),
  }),
);

/** A payment under an external permission: SpendPermissionUsed, or an ERC-20 Transfer from the delegator in a redemption's tx (R-S189-5). */
export const externalPayments = onchainTable(
  "external_payments",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex of the log that moved value
    ...evidence(t),
    source: t.text().notNull(),
    payer: t.hex().notNull(),
    payee: t.hex().notNull(),
    token: t.hex().notNull(),
    amount: t.bigint().notNull(),
    permissionId: t.hex(),
    /** DelegationManager: the redemption log this Transfer sits beside. Null for SPM. */
    redemptionTx: t.hex(),
    /** DelegationManager: the RedeemedDelegation log the Transfer is assigned to; null when ambiguous (S251 A1). */
    redemptionLogIndex: t.integer(),
    /** DelegationManager (S251 A1): "terms" | "possible" | "ambiguous" (src/delegation.ts assignBatchTransfers). Null for SPM. */
    assignment: t.text(),
    /** DelegationManager (S251 A1): the RedeemedDelegation log indexes that could have made it. Null for SPM. */
    candidateRedemptions: t.json(),
    /** DelegationManager (R15, #65 second re-check): on a "possible" row whose one redemption's terms name the Transfer
     *  exactly, why attribution is unproven: "unverified-token" | "zero-amount" | "eip3009" | "self-transfer". Null
     *  otherwise, and for SPM. */
    unprovenBasis: t.text(),
    /** DelegationManager (R11, S253): on an "unverified-root" row, why its sender's redemption failed the verified-account
     *  rule: "unlisted-code" | "code-changed" | "upgraded" | "try-mode" | "incomplete". Null otherwise, and for SPM. */
    rootCheck: t.text(),
  }),
  (t) => ({
    byPayer: index("external_payments_payer").on(t.chainId, t.payer, t.blockNumber, t.logIndex),
    byPayee: index("external_payments_payee").on(t.chainId, t.payee, t.blockNumber, t.logIndex),
    feed: index("external_payments_feed").on(t.blockTimestamp, t.chainId, t.blockNumber, t.logIndex),
    tx: index("external_payments_tx").on(t.chainId, t.txHash),
    amount: index("external_payments_amount").on(t.chainId, t.token, t.amount),
  }),
);

/**
 * The EIP-3009 rail (S243 rulings 1–2): one row per USDC AuthorizationUsed on a chain carrying the rail source. Rail =
 * EIP-3009 authorized transfers; "x402" is never asserted per row. The chain-provable path: authorizer, the
 * authorization's `to` (intake), the final in-tx receiver and the executing identity, each with its log index in the
 * tx (src/derive.ts railSettlement). The reproduce lines are built at serve time from these columns (src/api/read.ts
 * railFacts), not stored: at ~17.8k rows a day the stored text would be most of the table.
 */
export const railSettlements = onchainTable(
  "rail_settlements",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex of the AuthorizationUsed
    chainId: t.integer().notNull(),
    blockNumber: t.bigint().notNull(),
    blockTimestamp: t.bigint().notNull(),
    txHash: t.hex().notNull(),
    logIndex: t.integer().notNull(),
    token: t.hex().notNull(),
    authorizer: t.hex().notNull(),
    nonce: t.hex().notNull(),
    /** Null only when no paired Transfer follows the AuthorizationUsed in the receipt. */
    intake: t.hex(),
    amount: t.bigint(),
    transferLogIndex: t.integer(),
    finalReceiver: t.hex(),
    finalLogIndex: t.integer(),
    forwardHops: t.integer().notNull(),
    /** Null only when executorKind is "not determinable". */
    executor: t.hex(),
    executorKind: t.text().notNull(), // "userop-sender" | "tx-from" | "not determinable"
    executorLogIndex: t.integer(),
  }),
  (t) => ({
    byAuthorizer: index("rail_settlements_authorizer").on(t.chainId, t.authorizer, t.blockNumber, t.logIndex),
    // search (S254): the time window, the amount, and the two receiving sides of a counterparty prefix. S255: the
    // receiving sides carry block_timestamp after the party, so a busy intake's prefix search checks the window in the
    // index and reads only the window's rows (4M-row synthetic database: 40,000 rows read, 194 ms -> 10,002, 35 ms).
    time: index("rail_settlements_time").on(t.chainId, t.blockTimestamp),
    amount: index("rail_settlements_amount").on(t.chainId, t.token, t.amount),
    byIntake: index("rail_settlements_intake").on(t.chainId, t.intake, t.blockTimestamp),
    byFinalReceiver: index("rail_settlements_final_receiver").on(t.chainId, t.finalReceiver, t.blockTimestamp),
  }),
);

/** Every RedeemedDelegation. Not a payment (R-S189-5). */
export const externalRedemptions = onchainTable(
  "external_redemptions",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    rootDelegator: t.hex().notNull(),
    redeemer: t.hex().notNull(),
    delegate: t.hex().notNull(),
    delegator: t.hex().notNull(),
    authority: t.hex().notNull(),
    hop: t.text().notNull(), // "root" | "child"
    delegationHash: t.hex().notNull(),
    enforcers: t.json().notNull(),
    shape: t.text().notNull(),
    label: t.text().notNull(),
    /** S251 A1: a Transfer from this hop's delegator is assigned to this redemption by its terms (R5: "terms" only). */
    hadTransfer: t.boolean().notNull(),
    /** S251 A1 R5: a Transfer is stored against this redemption as "possible": no other redemption of the batch is
     *  left for it, but its terms do not name it. Not a statement that this redemption moved tokens. */
    possiblyMoved: t.boolean().notNull(),
    /** S251 A1: ERC-20 Transfers from this hop's delegator inside its batch's window, assigned to it or not; none to the
     *  zero address (R18). */
    windowTransfers: t.integer().notNull(),
    /** S254 relay 5, item 5: of those, the ones stored against this redemption that set no movement flag: paired with
     *  an EIP-3009 AuthorizationUsed (R12) or a self-transfer (R14). */
    unflaggedTransfers: t.integer().notNull(),
    /** R11 (S253): why this redemption's root account failed the verified-account rule (as external_payments.root_check);
     *  null when it passed. When set, the delegation's terms are not read: enforcers is empty and the label is (c). */
    rootCheck: t.text(),
  }),
  (t) => ({
    byRoot: index("external_redemptions_root_delegator").on(t.chainId, t.rootDelegator, t.blockNumber, t.logIndex),
    byDelegator: index("external_redemptions_delegator").on(t.chainId, t.delegator, t.blockNumber, t.logIndex),
    byDelegate: index("external_redemptions_delegate").on(t.chainId, t.delegate, t.blockNumber, t.logIndex),
    tx: index("external_redemptions_tx").on(t.chainId, t.txHash),
    time: index("external_redemptions_time").on(t.chainId, t.blockTimestamp),
  }),
);

/** R11 (S254 relay 2, ruling 4): one row per root whose check could not be completed in a redemption tx, with the read
 *  that failed. "transport": the read still failed after Ponder's retries and the grounding fallback; "definitive":
 *  the RPC said the method is not supported, or the data did not decode. The redemption's rows carry
 *  root_check "incomplete" (closed). Rebuilt with every other table on a reindex, which re-runs each check. */
export const r11Incomplete = onchainTable(
  "r11_incomplete",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-root
    chainId: t.integer().notNull(),
    blockNumber: t.bigint().notNull(),
    txHash: t.hex().notNull(),
    root: t.hex().notNull(),
    read: t.text().notNull(),
    failure: t.text().notNull(), // "transport" | "definitive" | "internal" (a fault in the rule's own code)
    detail: t.text().notNull(),
  }),
  (t) => ({
    byFailure: index().on(t.chainId, t.failure),
  }),
);

/** Agent Credit Lines Borrowed / Repaid / Defaulted at a configured lender. */
export const creditLineEvents = onchainTable(
  "credit_line_events",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    lender: t.hex().notNull(),
    agentId: t.bigint().notNull(),
    loanId: t.bigint().notNull(),
    kind: t.text().notNull(), // "borrowed" | "repaid" | "defaulted"
    /** Borrowed: to. Repaid: payer. Defaulted: owner. */
    party: t.hex().notNull(),
    principal: t.bigint().notNull(),
    fee: t.bigint(),
    dueAt: t.bigint(),
    label: t.text().notNull(),
  }),
  (t) => ({ byAgent: index().on(t.chainId, t.agentId), byParty: index("credit_line_events_party").on(t.chainId, t.party, t.blockNumber, t.logIndex), tx: index("credit_line_events_tx").on(t.chainId, t.txHash) }),
);

/**
 * ERC-8004 NewFeedback (s3 §6.4b (7)): who rated which agent id, and where. The feedback's value,
 * valueDecimals, tags, endpoint, feedbackURI and feedbackHash are not stored (R-D2B-2: never a value or rank).
 */
export const feedbacks = onchainTable(
  "feedbacks",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    agentId: t.bigint().notNull(),
    /** clientAddress: the rater. */
    client: t.hex().notNull(),
    feedbackIndex: t.bigint().notNull(),
  }),
  (t) => ({ byAgent: index("feedbacks_agent_id").on(t.chainId, t.agentId, t.blockNumber, t.logIndex), byClient: index().on(t.chainId, t.client) }),
);

/**
 * ERC-8004 MetadataSet for the agentWallet key (s3 §6.4b (10)): every wallet an agent id has held. Used to find
 * the agent ids a subject has been the wallet of; the wallet at a feedback block is read by getAgentWallet.
 */
export const agentWallets = onchainTable(
  "agent_wallets",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    agentId: t.bigint().notNull(),
    /** Null when the event cleared the wallet. */
    wallet: t.hex(),
  }),
  (t) => ({ byWallet: index().on(t.chainId, t.wallet), byAgent: index().on(t.chainId, t.agentId) }),
);

/**
 * The Identity Registry's ERC-721 Transfer (s3 §6.4b (11)): every owner an agentId has had. With agent_wallets,
 * how a subject is found as an agentId's bound address (R-S191-16: agentWallet, else owner).
 */
export const agentOwners = onchainTable(
  "agent_owners",
  (t) => ({
    id: t.text().primaryKey(), // chainId-tx-logIndex
    ...evidence(t),
    agentId: t.bigint().notNull(),
    /** The new owner; null on burn. */
    owner: t.hex(),
  }),
  (t) => ({ byOwner: index().on(t.chainId, t.owner), byAgent: index().on(t.chainId, t.agentId) }),
);
