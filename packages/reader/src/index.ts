import { and, asc, desc, eq } from "ponder";
import { ponder, type Context } from "ponder:registry";
import {
  accounts,
  authorityEpochs,
  counterparties,
  factoryAccounts,
  grants,
  implementationHistory,
  consentEvents,
  obligationPairs,
  recordEntries,
  recordHandoffs,
  recordVerifierProposals,
  recordVerifiers,
  signerMembers,
  subjectSigners,
  vaultFundings,
  vaultPayments,
  vaults,
} from "ponder:schema";
import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, getAddress, parseAbi, size, type Address, type Hex } from "viem";
import { nablaOf } from "./chains";
import { initialMandateOf } from "./labels";
import { render } from "./oneliners";
import { NO_V3_FIELDS, P256_WEBAUTHN_KEY_TYPE, genesisId, idRef, setHash, signerId, v3Entry, verifierOf, webPublicKeyId, type EvidenceFields } from "./record-v3";
import {
  ACCOUNT_AUTHORITY_KINDS,
  COUNTERPARTY_KINDS,
  DEPENDENCY_FIELD_MANDATE,
  latestMandateDependency,
  ENVELOPE_LABEL,
  OBLIGATION_KINDS,
  TRANSFER_TOPIC,
  ZERO32,
  bytes32ToAddress,
  callsForSettlement,
  castEnvelopeOf,
  castLogs,
  ethGetLogs,
  granteeKeyOf,
  kindName,
  obligationRole,
  pairTransfer,
  predictVault,
  resolveEnvelope,
  rowId,
  vaultSettlementsInReceipt,
  type EnvelopeRead,
  type ReceiptLog,
} from "./derive";
import { ConsumerAIMandateV4Abi } from "@nablaz/sdk/abis";

const lc = (a: string) => a.toLowerCase() as Hex;
const VaultImplAbi = parseAbi(["function VAULT_IMPL() view returns (address)"]);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type LogLike = { address: Address; topics: readonly Hex[]; logIndex: number };
type BlockLike = { number: bigint; timestamp: bigint };

function evidence(chainId: number, block: BlockLike, txHash: Hex, log: LogLike) {
  // Ponder pads topics to four with nulls.
  const topics = log.topics.filter((t): t is Hex => typeof t === "string");
  return {
    chainId,
    blockNumber: block.number,
    blockTimestamp: block.timestamp,
    txHash,
    logIndex: log.logIndex,
    reproduce: castLogs(block.number, log.address, topics),
    reproduceGetLogs: ethGetLogs(block.number, log.address, topics),
  };
}

async function receiptLogs(context: Context, hash: Hex): Promise<ReceiptLog[]> {
  const r = await context.client.getTransactionReceipt({ hash });
  return r.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
}

async function noteCounterparty(
  context: Context,
  ev: ReturnType<typeof evidence>,
  subject: Address,
  counterparty: Address,
  from: "record_entry" | "vault_payment",
  evidenceId: string,
) {
  if (lc(counterparty) === ZERO_ADDRESS) return;
  const id = `${ev.chainId}-${lc(subject)}-${lc(counterparty)}`;
  const row = await context.db.find(counterparties, { id });
  const isEntry = from === "record_entry" ? 1 : 0;
  if (!row) {
    await context.db.insert(counterparties).values({
      id,
      ...ev,
      subject,
      counterparty,
      firstEvidence: from,
      firstEvidenceId: evidenceId,
      recordEntryCount: isEntry,
      vaultSettlementCount: 1 - isEntry,
    });
  } else {
    await context.db.update(counterparties, { id }).set({
      recordEntryCount: row.recordEntryCount + isEntry,
      vaultSettlementCount: row.vaultSettlementCount + (1 - isEntry),
    });
  }
}

// ── Account discovery ───────────────────────────────────────────────

async function noteAccount(
  context: Context,
  ev: ReturnType<typeof evidence>,
  a: { account: Address; accountId: Hex; owner: Address },
  via: "factory" | "registry",
) {
  const id = `${ev.chainId}-${lc(a.account)}`;
  const row = await context.db.find(accounts, { id });
  if (!row) {
    await context.db
      .insert(accounts)
      .values({ id, ...ev, ...a, viaFactory: via === "factory", viaRegistry: via === "registry" });
  } else {
    await context.db
      .update(accounts, { id })
      .set(via === "factory" ? { viaFactory: true } : { viaRegistry: true });
  }
}

ponder.on("AccountFactory:AccountCreated", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { account, accountId, owner } = event.args;
  await noteAccount(context, ev, { account, accountId, owner }, "factory");
  // R-S189-4 AMENDED 2: the controller fallback is the factory's own owner, never the registry's.
  await context.db.insert(factoryAccounts).values({
    id: `${ev.chainId}-${lc(account)}`,
    ...ev,
    reproduce: render("8-account-created-by-account", { chainId: ev.chainId, account }),
    account,
    owner,
  });
});

ponder.on("AccountRegistry:AccountCreated", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { account, accountId, safe } = event.args;
  await noteAccount(context, ev, { account, accountId, owner: safe }, "registry");
});

// ── implementation_history: ERC-1967 Upgraded ───────────────────────

async function onUpgraded(event: any, context: Context) {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  await context.db
    .insert(implementationHistory)
    .values({
      id: rowId(ev.chainId, ev.txHash, ev.logIndex),
      ...ev,
      account: event.log.address,
      source: "Upgraded",
      implementation: event.args.implementation,
    })
    // The same proxy log arrives from both discovery sources.
    .onConflictDoNothing();
}

ponder.on("AccountProxyViaFactory:Upgraded", async ({ event, context }) => onUpgraded(event, context));
ponder.on("AccountProxyViaRegistry:Upgraded", async ({ event, context }) => onUpgraded(event, context));

// ── record_entries and what derives from them ───────────────────────

// One handler for both record addresses (R-S221-4): NablaRecord (v1) and NablaRecordV2 share RecordEntry's signature,
// so their rows land in one table, told apart by `emitter`. V3_2 accounts write to V2, older ones to v1 (the C8 cut).
// NablaRecordV3 (record-v3.md §7 R1) has its own event and decoder (below); both decoders end in recordEntry.
type RecordEntryArgs = { event: { args: RecordEntryEventArgs; block: BlockLike; transaction: { hash: Hex; from: Address }; log: LogLike }; context: Context };
type RecordEntryEventArgs = {
  subject: Address;
  kind: Hex;
  writer: Address;
  writerAuth: Hex;
  counterparty: Address;
  counterpartyAuth: Hex;
  policyHash: Hex;
  policyVersion: number;
  asset: Address;
  amount: bigint;
  amountCommitment: Hex;
  obligationRef: Hex;
  source: Hex;
  time: bigint;
  seq: bigint;
};
/** One entry, decoded: ids in the reader's form (an address, or a 32-byte V3 key/set id), V3 fields null on v1/V2. */
type Entry = Omit<RecordEntryEventArgs, "subject" | "writer" | "counterparty"> & { subject: Hex; writer: Hex; counterparty: Hex } & EvidenceFields;

const isAddr = (id: Hex) => size(id) === 20;
const RecordBoundAbi = parseAbi(["function RECORD() view returns (address)"]);

async function onRecordEntry({ event, context }: RecordEntryArgs) {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  await recordEntry(context, ev, event.log.address, { ...event.args, ...NO_V3_FIELDS }, event.transaction.from, false);
}

/**
 * R4 / F11: the account handed its authority entries to NablaRecordV3 when an IMPLEMENTATION_CHANGED on v1/V2 names an
 * implementation whose RECORD() is the chain's V3 at that block. RECORD() reverting (an implementation without it)
 * or answering no data is "not V3"; any other error (RPC) propagates, so a transient failure never becomes a missed hand-off.
 */
async function noteHandoff(context: Context, ev: ReturnType<typeof evidence>, entryId: string, account: Hex, implementation: Hex) {
  const v3 = nablaOf(ev.chainId).NablaRecordV3;
  const rec = await context.client
    .readContract({ address: implementation as Address, abi: RecordBoundAbi, functionName: "RECORD", blockNumber: ev.blockNumber })
    .catch((e: unknown) => {
      // No RECORD(): a revert, or empty return data (a fallback that answers nothing). Both mean "not bound to V3".
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError)) return null;
      throw e;
    });
  if (rec === null || lc(rec) !== lc(v3)) return;
  await context.db
    .insert(recordHandoffs)
    .values({ id: `${ev.chainId}-${lc(account)}`, ...ev, account, implementation, entryId })
    // The first hand-off is kept. A later move back to a V2-bound implementation is not modelled (S248 open question).
    .onConflictDoNothing();
}

async function recordEntry(context: Context, ev: ReturnType<typeof evidence>, emitter: Address, a: Entry, submitter: Address, v3: boolean) {
  const chainId = ev.chainId;
  const id = rowId(chainId, ev.txHash, ev.logIndex);
  const name = kindName(a.kind, { v3 });
  // R4 / F11: after the hand-off a v1/V2 authority entry about the account is kept raw and not counted. The hand-off
  // entry itself is inserted into record_handoffs after this check, so it is never ignored.
  const authorityIgnored =
    !v3 && name !== null && ACCOUNT_AUTHORITY_KINDS.has(name) && isAddr(a.subject) &&
    (await context.db.find(recordHandoffs, { id: `${chainId}-${lc(a.subject)}` })) !== null;

  await context.db.insert(recordEntries).values({
    id,
    ...ev,
    emitter,
    subject: a.subject,
    kind: a.kind,
    kindName: name,
    writer: a.writer,
    writerAuth: a.writerAuth,
    counterparty: a.counterparty,
    counterpartyAuth: a.counterpartyAuth,
    policyHash: a.policyHash,
    policyVersion: BigInt(a.policyVersion),
    asset: a.asset,
    amount: a.amount,
    amountCommitment: a.amountCommitment,
    obligationRef: a.obligationRef,
    source: a.source,
    time: a.time,
    seq: a.seq,
    submitter,
    occurredAt: a.occurredAt,
    digestAlg: a.digestAlg,
    evidenceDigest: a.evidenceDigest,
    citesRecord: a.citesRecord,
    citesSubject: a.citesSubject,
    citesSeq: a.citesSeq,
    authorityIgnored,
  });

  if (name === null || authorityIgnored) return;

  // R9: refs are emitter-scoped, so pairing stays within one emitter (V3's ref also hashes the emitter).
  if (OBLIGATION_KINDS.has(name)) {
    const role = obligationRole(name)!;
    let openedEntryId: string | null = null;
    if (role === "OPENED") openedEntryId = id;
    else if (lc(a.obligationRef) !== ZERO32) {
      const [opened] = await context.db.sql
        .select({ id: obligationPairs.id })
        .from(obligationPairs)
        .where(
          and(
            eq(obligationPairs.chainId, chainId),
            eq(obligationPairs.emitter, lc(emitter)),
            eq(obligationPairs.obligationRef, lc(a.obligationRef)),
            eq(obligationPairs.role, "OPENED"),
          ),
        )
        .limit(1);
      openedEntryId = opened?.id ?? null;
    }
    await context.db.insert(obligationPairs).values({
      id,
      ...ev,
      emitter,
      subject: a.subject,
      obligationRef: a.obligationRef,
      role,
      openedEntryId,
      counterparty: a.counterparty,
      asset: a.asset,
      amount: a.amount,
      time: a.time,
    });
  }

  // The derived tables below are about accounts and their address counterparties. A V3 key or set subject (or
  // counterparty) has no account behind it, so only its raw row is kept.
  if (!isAddr(a.subject)) return;
  const subject = a.subject as Address;

  if (COUNTERPARTY_KINDS.has(name) && isAddr(a.counterparty)) {
    await noteCounterparty(context, ev, subject, a.counterparty as Address, "record_entry", id);
  }

  if (name === "IMPLEMENTATION_CHANGED" && isAddr(a.counterparty)) {
    await context.db.insert(implementationHistory).values({
      id,
      ...ev,
      account: subject,
      source: "IMPLEMENTATION_CHANGED",
      implementation: a.counterparty,
    });
    if (!v3) await noteHandoff(context, ev, id, a.subject, a.counterparty);
  }

  if (name === "GRANT_SET" && isAddr(a.counterparty)) {
    const gid = `${chainId}-${lc(subject)}-${lc(a.writerAuth)}`;
    const agentId = BigInt(a.counterpartyAuth);
    const values = {
      ...ev,
      subject,
      grantId: a.writerAuth,
      grantee: a.counterparty,
      agentId,
      granteeKey: granteeKeyOf(a.counterparty as Address, agentId),
      policyHash: a.policyHash,
      policyVersion: BigInt(a.policyVersion),
    };
    await context.db
      .insert(grants)
      .values({ id: gid, ...values })
      .onConflictDoUpdate(values);
  }

  if (name === "PAY_AUTHORIZED" && isAddr(a.counterparty))
    await onPayAuthorized(context, ev, id, { ...a, subject, counterparty: a.counterparty as Address });
}

ponder.on("NablaRecord:RecordEntry", onRecordEntry);
ponder.on("NablaRecordV2:RecordEntry", onRecordEntry);

// ── NablaRecordV3 (record-v3.md §7): the second emitter ─────────────

ponder.on("NablaRecordV3:RecordEntryV3", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const a = event.args;
  await recordEntry(
    context,
    ev,
    event.log.address,
    v3Entry(a),
    event.transaction.from,
    true,
  );
});

// R5: a key or set subject's signers. GENESIS once (its id recomputed from the preimage), then each CHANGED.
/**
 * S251 A3: one signer_members row per member of a subject_signers row. A key member's webPublicKeyId is stored only
 * when its verifier is an indexed P-256/WebAuthn verifier of the same record; a verifier must be added before a key
 * using it can sign, so the lookup at this block finds it if it ever will.
 */
async function writeMembers(context: Context, ev: ReturnType<typeof evidence>, emitter: Address, signersRowId: string, subject: Hex, members: readonly Hex[]) {
  for (const [position, member] of members.entries()) {
    const verifier = verifierOf(member);
    const v = verifier ? await context.db.find(recordVerifiers, { id: `${ev.chainId}-${lc(emitter)}-${verifier}` }) : null;
    const webKey = v && lc(v.keyType) === lc(P256_WEBAUTHN_KEY_TYPE) ? webPublicKeyId(member) : null;
    await context.db.insert(signerMembers).values({
      id: `${signersRowId}-${position}`,
      ...ev,
      emitter,
      signersRowId,
      subject,
      position,
      member: lc(member),
      signerId: lc(signerId(member)),
      verifier,
      webPublicKeyId: webKey ? lc(webKey) : null,
    });
  }
}

ponder.on("NablaRecordV3:SubjectGenesis", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { subject, threshold, members } = event.args;
  await writeMembers(context, ev, event.log.address, rowId(ev.chainId, ev.txHash, ev.logIndex), idRef(subject), members);
  await context.db.insert(subjectSigners).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "GENESIS",
    subject: idRef(subject),
    threshold,
    members: [...members],
    setHash: setHash(threshold, members),
    idMatches: lc(genesisId(threshold, members)) === lc(subject),
  });
});

ponder.on("NablaRecordV3:SignerSetChanged", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { subject, seq, threshold, members } = event.args;
  await writeMembers(context, ev, event.log.address, rowId(ev.chainId, ev.txHash, ev.logIndex), idRef(subject), members);
  await context.db.insert(subjectSigners).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "CHANGED",
    subject: idRef(subject),
    seq,
    threshold,
    members: [...members],
    setHash: setHash(threshold, members),
    idMatches: null,
  });
});

// R5 (#381): an address subject's authority epoch. The event names only address subjects (advanceEpoch is msg.sender's).
ponder.on("NablaRecordV3:AuthorityEpochAdvanced", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  await context.db.insert(authorityEpochs).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    subject: idRef(event.args.subject),
    epoch: event.args.epoch,
  });
});

ponder.on("NablaRecordV3:VerifierAdded", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { verifier, keyType, keyLength, codehash } = event.args;
  await context.db.insert(recordVerifiers).values({
    id: `${ev.chainId}-${lc(event.log.address)}-${lc(verifier)}`,
    ...ev,
    emitter: event.log.address,
    verifier,
    keyType,
    keyLength,
    codehash,
  });
});

// S251 A2 (#69 ruling 5): the verifier timelock's proposal and cancellation, each its own row.
ponder.on("NablaRecordV3:VerifierProposed", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { verifier, keyType, keyLength, codehash, eta } = event.args;
  await context.db.insert(recordVerifierProposals).values({ id: rowId(ev.chainId, ev.txHash, ev.logIndex), ...ev, emitter: event.log.address, event: "PROPOSED", verifier, keyType, keyLength, codehash, eta });
});

ponder.on("NablaRecordV3:VerifierCancelled", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const { verifier, keyType } = event.args;
  await context.db.insert(recordVerifierProposals).values({ id: rowId(ev.chainId, ev.txHash, ev.logIndex), ...ev, emitter: event.log.address, event: "CANCELLED", verifier, keyType, keyLength: null, codehash: null, eta: null });
});

// R8: V3's consents have new topic0s and bytes32 parties; a writer may be a key or set id. Same table as V2's,
// told apart by emitter: a consent is honoured only by the emitter that registered it.
ponder.on("NablaRecordV3:ConsentRegistered", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const a = event.args;
  await context.db.insert(consentEvents).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "REGISTERED",
    subject: idRef(a.subject),
    consentId: a.consentId,
    writer: idRef(a.writer),
    kinds: [...a.kinds],
    counterparty: idRef(a.counterparty),
    scope: a.scope,
    validAfter: a.validAfter,
    validUntil: a.validUntil,
    maxEntries: a.maxEntries,
  });
});

ponder.on("NablaRecordV3:ConsentRevoked", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const a = event.args;
  await context.db.insert(consentEvents).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "REVOKED",
    subject: idRef(a.subject),
    consentId: a.consentId,
    writer: idRef(a.writer),
    used: a.used,
  });
});

// ── consent_events: NablaRecordV2 consent lifecycle (G1-A) ──────────

ponder.on("NablaRecordV2:ConsentRegistered", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const a = event.args;
  await context.db.insert(consentEvents).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "REGISTERED",
    subject: a.subject,
    consentId: a.consentId,
    writer: a.writer,
    kinds: [...a.kinds],
    counterparty: a.counterparty,
    scope: a.scope,
    validAfter: a.validAfter,
    validUntil: a.validUntil,
    maxEntries: a.maxEntries,
  });
});

ponder.on("NablaRecordV2:ConsentRevoked", async ({ event, context }) => {
  const ev = evidence(context.chain.id, event.block, event.transaction.hash, event.log);
  const a = event.args;
  await context.db.insert(consentEvents).values({
    id: rowId(ev.chainId, ev.txHash, ev.logIndex),
    ...ev,
    emitter: event.log.address,
    event: "REVOKED",
    subject: a.subject,
    consentId: a.consentId,
    writer: a.writer,
    used: a.used,
  });
});

/** P0-4: the vault from logs alone — PAY_AUTHORIZED.counterpartyAuth, the funding Transfer, CREATE2. */
async function onPayAuthorized(
  context: Context,
  ev: ReturnType<typeof evidence>,
  entryId: string,
  a: {
    subject: Address;
    writerAuth: Hex;
    counterparty: Address;
    counterpartyAuth: Hex;
    policyHash: Hex;
    policyVersion: number;
    asset: Address;
    amount: bigint;
  },
) {
  const vault = bytes32ToAddress(a.counterpartyAuth);
  const token = getAddress(a.asset);

  const logs = await receiptLogs(context, ev.txHash);
  const fundingTransferSeen = logs.some(
    (l) =>
      lc(l.address) === lc(token) &&
      l.topics[0] === TRANSFER_TOPIC &&
      lc(bytes32ToAddress(l.topics[1]!)) === lc(a.subject) &&
      lc(bytes32ToAddress(l.topics[2]!)) === lc(vault),
  );

  const grant = await context.db.find(grants, { id: `${ev.chainId}-${lc(a.subject)}-${lc(a.writerAuth)}` });
  const granteeKey = grant?.granteeKey ?? null;
  // The account's own vault implementation at the funding block (V3 accounts: GranteeVault, V3_1:
  // GranteeVaultV2), never a constant. null only if the account reverts on VAULT_IMPL(); any other error
  // (RPC) propagates, so a transient failure never becomes a stored null.
  const vaultImpl = await context.client
    .readContract({ address: a.subject, abi: VaultImplAbi, functionName: "VAULT_IMPL", blockNumber: ev.blockNumber })
    .catch((e: unknown) => {
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError)) return null;
      throw e;
    });
  const create2Matches =
    granteeKey === null || vaultImpl === null ? null : lc(predictVault(vaultImpl, a.subject, granteeKey)) === lc(vault);

  const vid = `${ev.chainId}-${lc(vault)}`;
  if (!(await context.db.find(vaults, { id: vid }))) {
    await context.db.insert(vaults).values({
      id: vid,
      ...ev,
      vault,
      account: a.subject,
      grantee: a.counterparty,
      granteeKey,
      create2Matches,
      fundingTransferSeen,
    });
  }

  const fid = `${ev.chainId}-${lc(vault)}-${lc(token)}`;
  const prev = await context.db.find(vaultFundings, { id: fid });
  const values = {
    ...ev,
    vault,
    token,
    account: a.subject,
    grantId: a.writerAuth,
    policyHash: a.policyHash,
    policyVersion: BigInt(a.policyVersion),
    amount: a.amount,
    fundingEntryId: entryId,
    fundingCount: (prev?.fundingCount ?? 0) + 1,
  };
  if (prev) await context.db.update(vaultFundings, { id: fid }).set(values);
  else await context.db.insert(vaultFundings).values({ id: fid, ...values });
}

// ── vault_payments: AuthorizationUsed(authorizer = vault) + Transfer ─

ponder.on("Usdc:AuthorizationUsed", async ({ event, context }) => {
  const chainId = context.chain.id;
  const authorizer = event.args.authorizer;
  const vault = await context.db.find(vaults, { id: `${chainId}-${lc(authorizer)}` });
  if (!vault) return; // not a grantee vault

  const chain = nablaOf(chainId);
  const token = event.log.address;
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log);
  const id = rowId(chainId, ev.txHash, ev.logIndex);
  const logs = await receiptLogs(context, ev.txHash);

  // P0-1 pairing.
  const transfer = pairTransfer(logs, token, vault.vault, ev.logIndex);

  // R-D2B-6: settlements counted per AuthorizationUsed log; batch position within the tx.
  const authorizers = new Set<string>();
  for (const l of logs) if (l.topics[1]) authorizers.add(lc(bytes32ToAddress(l.topics[1])));
  const known = new Set<string>();
  for (const x of authorizers) if (await context.db.find(vaults, { id: `${chainId}-${x}` })) known.add(x);
  const inTx = vaultSettlementsInReceipt(logs, token, (x) => known.has(lc(x)));
  // Both records (R-S221-4): a V3_2 account writes its entries to NablaRecordV2.
  const recordEntriesForAccount = logs.filter(
    (l) =>
      (lc(l.address) === lc(chain.NablaRecord) || lc(l.address) === lc(chain.NablaRecordV2)) &&
      l.topics[1] !== undefined &&
      lc(bytes32ToAddress(l.topics[1])) === lc(vault.account),
  ).length;

  // Grant from logs: the latest PAY_AUTHORIZED for this vault and token.
  const funding = await context.db.find(vaultFundings, { id: `${chainId}-${lc(vault.vault)}-${lc(token)}` });

  // R-S184-2 / R-B0-1: the envelope expiry comes from envelopeOf at the settlement block, never from entries.
  // Read at N−1 and N; the mandate is the account's latest DEPENDENCY_SET (field 0), else the one it was initialized
  // with: CAM V5 for an account created on NablaAccountV3_2 (its MANDATE_PIN), CAM V4 otherwise (initialMandateOf).
  // R4 / F11 (S251): a V2 DEPENDENCY_SET after the account's hand-off to NablaRecordV3 never chooses it.
  const dep = latestMandateDependency(
    await context.db.sql
      .select({ counterparty: recordEntries.counterparty, authorityIgnored: recordEntries.authorityIgnored })
      .from(recordEntries)
      .where(
        and(
          eq(recordEntries.chainId, chainId),
          eq(recordEntries.subject, lc(vault.account)),
          eq(recordEntries.kindName, "DEPENDENCY_SET"),
          eq(recordEntries.writerAuth, DEPENDENCY_FIELD_MANDATE),
        ),
      )
      .orderBy(desc(recordEntries.blockNumber), desc(recordEntries.logIndex)),
  );
  const initial = dep
    ? null
    : initialMandateOf(
        (
          await context.db.sql
            .select({ implementation: implementationHistory.implementation })
            .from(implementationHistory)
            .where(
              and(
                eq(implementationHistory.chainId, chainId),
                eq(implementationHistory.account, lc(vault.account)),
                eq(implementationHistory.source, "Upgraded"),
              ),
            )
            .orderBy(asc(implementationHistory.blockNumber), asc(implementationHistory.logIndex))
        ).map((r) => r.implementation as Address),
        { accountV3_2: chain.NablaAccountV3_2, camV4: chain.ConsumerAIMandateV4, camV5: chain.ConsumerAIMandateV5 },
      );
  const mandate = getAddress(dep?.counterparty ?? initial!);

  let envelope: Record<string, unknown> = {
    envelopeMandate: mandate,
    envelopeStatus: "not determinable: vault's grantee key not seen in GRANT_SET",
    envelopeGrantId: null,
    envelopeExpiry: null,
  };
  if (vault.granteeKey) {
    const n = event.block.number;
    const read = async (blockNumber: bigint): Promise<EnvelopeRead> => {
      const [grantId, expiry] = await context.client.readContract({
        abi: ConsumerAIMandateV4Abi,
        address: mandate,
        functionName: "envelopeOf",
        args: [vault.account, vault.granteeKey!, token],
        blockNumber,
      });
      return { grantId, expiry: BigInt(expiry) };
    };
    const atPrev = await read(n - 1n);
    const atBlock = await read(n);
    const resolved = resolveEnvelope(atPrev, atBlock);
    envelope = {
      envelopeMandate: mandate,
      ...resolved,
      envelopeAtPrevGrantId: atPrev.grantId,
      envelopeAtPrevExpiry: atPrev.expiry,
      envelopeAtBlockGrantId: atBlock.grantId,
      envelopeAtBlockExpiry: atBlock.expiry,
      reproduceEnvelopeAtPrev: castEnvelopeOf(n - 1n, mandate, vault.account, vault.granteeKey, token),
      reproduceEnvelopeAtBlock: castEnvelopeOf(n, mandate, vault.account, vault.granteeKey, token),
      grantMatchesEnvelope:
        resolved.envelopeGrantId === null || !funding ? null : lc(resolved.envelopeGrantId) === lc(funding.grantId),
    };
  }

  await context.db.insert(vaultPayments).values({
    id,
    ...ev,
    token,
    vault: vault.vault,
    account: vault.account,
    grantee: vault.grantee,
    nonce: event.args.nonce,
    transferLogIndex: transfer?.logIndex ?? null,
    reproduceTransfer: transfer ? castLogs(ev.blockNumber, token, transfer.topics) : null,
    payee: transfer?.to ?? null,
    value: transfer?.value ?? null,
    submitter: event.transaction.from,
    grantIdFromLogs: funding?.grantId ?? null,
    fundingEntryId: funding?.fundingEntryId ?? null,
    fundingBlockNumber: funding?.blockNumber ?? null,
    fundingBlockTimestamp: funding?.blockTimestamp ?? null,
    fundingTxHash: funding?.txHash ?? null,
    fundingLogIndex: funding?.logIndex ?? null,
    fundingCount: funding?.fundingCount ?? null,
    policyHash: funding?.policyHash ?? null,
    policyVersion: funding?.policyVersion ?? null,
    envelopeLabel: ENVELOPE_LABEL,
    ...(envelope as { envelopeStatus: string }),
    settlements: 1,
    settlementOrdinalInTx: inTx.indexOf(ev.logIndex),
    settlementsInTx: inTx.length,
    ...callsForSettlement(recordEntriesForAccount),
  });

  if (transfer) await noteCounterparty(context, ev, vault.account, transfer.to, "vault_payment", id);
});
