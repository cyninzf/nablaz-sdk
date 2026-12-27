// Handlers for the third-party sources (s3 §6.4c): Coinbase SpendPermissionManager, MetaMask
// DelegationManager, Agent Credit Lines. Labels from src/labels.ts; the reproduce column from src/oneliners.ts.

import { ponder, type Context } from "ponder:registry";
import { agentOwners, agentWallets, creditLineEvents, externalPayments, externalPermissionEvents, externalPermissions, externalRedemptions, feedbacks, r11Incomplete, railSettlements } from "ponder:schema";
import { getAddress, size, type Address, type Hex } from "viem";
import { sourceStart } from "./chains";
import { assignBatchTransfers, delegationHash, hopOf, redemptionFlags, type Delegation, type ReceiptLogLike } from "./delegation";
import { wholeTxEvidence } from "./counted-match";
import { assignmentEvidenceForTx } from "./standard-tokens";
import { ethGetLogs, railSettlement, rowId, spmApprovalOrRevocation, type ReceiptLog } from "./derive";
import { LABEL, SPM_LABEL, attestationLabel, shapeJson, shapeOfDelegation } from "./labels";
import { verifyRoots, type R11Verdict } from "./verified-root";
import { reportR11Incomplete } from "./r11-report";
import { AGENT_WALLET_KEY_TOPIC, render } from "./oneliners";

type LogLike = { address: Address; topics: readonly (Hex | null)[]; logIndex: number };
type BlockLike = { number: bigint; timestamp: bigint };

function evidence(chainId: number, block: BlockLike, txHash: Hex, log: LogLike, reproduce: string) {
  const topics = log.topics.filter((t): t is Hex => typeof t === "string");
  return {
    chainId,
    blockNumber: block.number,
    blockTimestamp: block.timestamp,
    txHash,
    logIndex: log.logIndex,
    reproduce,
    reproduceGetLogs: ethGetLogs(block.number, log.address, topics),
  };
}

const lc = (a: string) => a.toLowerCase() as Hex;
const json = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

// ── SpendPermissionManager (s3 §6.4b (4)) ───────────────────────────

type SpendPermissionArgs = {
  account: Address;
  spender: Address;
  token: Address;
  allowance: bigint;
  period: number;
  start: number;
  end: number;
};

const spmTerms = (p: SpendPermissionArgs) => ({
  allowance: p.allowance.toString(),
  period: p.period,
  start: p.start,
  end: p.end,
  token: p.token,
});

async function onSpmApprovedOrRevoked(event: any, context: Context, status: "approved" | "revoked") {
  const chainId = context.chain.id;
  const p = event.args.spendPermission as SpendPermissionArgs;
  const from = sourceStart(chainId, "SpendPermissionManager");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render(status === "approved" ? "4-spm-approved" : "4-spm-revoked", { chainId, account: p.account, from }));
  const id = `${chainId}-spm-${lc(event.args.hash)}`;
  const row = await context.db.find(externalPermissions, { id });
  const w = spmApprovalOrRevocation(row !== null, status, spmTerms(p));
  // S251: every approval and revocation is its own row, citing its own log.
  await context.db.insert(externalPermissionEvents).values({
    id: rowId(chainId, ev.txHash, ev.logIndex),
    ...ev,
    source: "spm",
    permissionRowId: id,
    permissionId: event.args.hash,
    subject: p.account,
    grantee: p.spender,
    ...w.event,
  });
  if ("update" in w.permission) {
    await context.db.update(externalPermissions, { id }).set(w.permission.update);
    return;
  }
  await context.db.insert(externalPermissions).values({
    id,
    ...ev,
    source: "spm",
    subject: p.account,
    grantee: p.spender,
    permissionId: event.args.hash,
    shape: "a",
    label: SPM_LABEL,
    ...w.permission.insert,
    useCount: 0,
  });
}

ponder.on("SpendPermissionManager:SpendPermissionApproved", async ({ event, context }) => onSpmApprovedOrRevoked(event, context, "approved"));
ponder.on("SpendPermissionManager:SpendPermissionRevoked", async ({ event, context }) => onSpmApprovedOrRevoked(event, context, "revoked"));

ponder.on("SpendPermissionManager:SpendPermissionUsed", async ({ event, context }) => {
  const chainId = context.chain.id;
  const { hash, account, spender, token, periodSpend } = event.args;
  const from = sourceStart(chainId, "SpendPermissionManager");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render("4-spm-used", { chainId, account, from }));
  const id = `${chainId}-spm-${lc(hash)}`;
  const row = await context.db.find(externalPermissions, { id });
  if (row) {
    await context.db.update(externalPermissions, { id }).set({ useCount: row.useCount + 1 });
  } else {
    // The approval predates the indexed range: the shape is (a) by construction, the terms are not seen.
    await context.db.insert(externalPermissions).values({
      id,
      ...ev,
      source: "spm",
      subject: account,
      grantee: spender,
      permissionId: hash,
      shape: "a",
      label: SPM_LABEL,
      terms: { token, allowance: null, period: null, note: "SpendPermissionApproved not in the indexed range" },
      status: "observed-by-use-only",
      firstSeen: "use",
      useCount: 1,
    });
  }
  await context.db
    .insert(externalPayments)
    .values({
      id: rowId(chainId, ev.txHash, ev.logIndex),
      ...ev,
      source: "spm",
      payer: account,
      payee: spender,
      token,
      amount: BigInt(periodSpend.spend),
      permissionId: hash,
      redemptionTx: null,
      redemptionLogIndex: null,
    })
    .onConflictDoNothing();
});

// ── DelegationManager (s3 §6.4b (5), R-S189-5) ──────────────────────

ponder.on("DelegationManager:RedeemedDelegation", async ({ event, context }) => {
  const chainId = context.chain.id;
  const { rootDelegator, redeemer } = event.args;
  const d = event.args.delegation as unknown as Delegation;
  const hash = delegationHash(d);
  const shape = shapeOfDelegation(d.caveats);
  const from = sourceStart(chainId, "DelegationManager");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render("5-redeemed-delegation", { chainId, rootDelegator, from }));

  // A redemption is not a payment. Only an ERC-20 Transfer from a delegator inside its batch's executions is (S251:
  // after the previous batch's RedeemedDelegation, before this batch's first). S251 A1: a batch can hold several
  // redemptions (one per hop, or several delegations redeemed together), so each Transfer is assigned to the one
  // redemption whose decoded terms identify it, or marked ambiguous (src/delegation.ts assignBatchTransfers). Every
  // handler of the batch computes the same assignment; each writes its own Transfers, and the batch's first
  // redemption by the sender writes the ambiguous ones.
  const receipt = await context.client.getTransactionReceipt({ hash: ev.txHash });
  const logs: ReceiptLogLike[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
  // S252 R6, R7: which listed tokens run their listed implementation at this block, and who sent the tx. Read once
  // per tx and shared by every handler of it (S254 relay 5, item 3).
  const evidenceIn = await assignmentEvidenceForTx(context.client, chainId, event.block, { hash: ev.txHash, from: event.transaction.from }, logs);
  // R11 (S253): every root of the receipt's redemptions against the verified-account list, as of this block. A root
  // with no verdict is not judged as passing.
  const verdicts = await verifyRoots(context.client as never, {
    chainId,
    manager: event.log.address,
    blockNumber: event.block.number,
    blockHash: event.block.hash,
    tx: { hash: ev.txHash, to: event.transaction.to ?? null, input: event.transaction.input ?? null },
    logs,
  });
  const verdictOf = (root: Address): R11Verdict => verdicts.get(lc(root)) ?? { pass: false, reason: "incomplete", detail: "no verdict for this root" };
  // S254 relay 2, ruling 4: a check that could not be completed is counted in r11_incomplete (persistent, one row per
  // chain, tx and root, whichever handler of the tx gets there first) and a transport row is reported to Sentry once.
  for (const [root, v] of verdicts) {
    if (v.pass || v.reason !== "incomplete" || !v.failure) continue;
    // An index build under a spend budget (scripts/reader-start.sh) never saves an unfinished check: it stops, and the
    // next start runs the check again. The verdict's own words hold no address.
    if (process.env.READER_BUILD_BUDGET_UNITS) throw new Error(`the build stops: the account check of ${root} in ${ev.txHash} on chain ${chainId} did not finish (${v.failure}, ${v.read ?? "none"}: ${v.detail})`);
    const id = `${chainId}-${ev.txHash}-${root}`;
    if (await context.db.find(r11Incomplete, { id })) continue;
    const row = { id, chainId, blockNumber: event.block.number, txHash: ev.txHash, root: root as Hex, read: v.read ?? "none", failure: v.failure, detail: v.detail };
    await context.db.insert(r11Incomplete).values(row).onConflictDoNothing();
    void reportR11Incomplete(row);
  }
  const { assignments } = assignBatchTransfers(logs, event.log.address, ev.logIndex, undefined, undefined, {
    ...evidenceIn,
    rootCheck: verdictOf,
    // R16, R17: the call lists the transaction's own calldata holds, and whether the receipt's logs are all there.
    whole: wholeTxEvidence({ to: event.transaction.to, input: event.transaction.input, status: receipt.status, logsBloom: receipt.logsBloom }, logs, event.log.address),
  });
  // R11: this redemption's chain runs from its root delegator; failing, its delegation's terms are not read.
  const r11 = verdictOf(rootDelegator);
  const rootCheck = r11.pass ? null : r11.reason;
  const bySender = assignments.filter((a) => lc(a.transfer.from) === lc(d.delegator));
  const mine = bySender.filter((a) => a.redemptionLogIndex === ev.logIndex);
  const ambiguousHere = bySender.filter((a) => a.redemptionLogIndex === null && Math.min(...a.candidates) === ev.logIndex);

  const enforcers = json(shape.enforcers);
  // R11: no terms, and the label an unpaired action takes: (c) not determinable.
  const read = rootCheck === null ? { enforcers, shape: shape.shape, label: shape.label } : { enforcers: [], shape: "c", label: LABEL.c };
  await context.db.insert(externalRedemptions).values({
    id: rowId(chainId, ev.txHash, ev.logIndex),
    ...ev,
    rootDelegator,
    redeemer,
    delegate: d.delegate,
    delegator: d.delegator,
    authority: d.authority,
    hop: hopOf(d),
    delegationHash: hash,
    ...read,
    rootCheck,
    // S251 A1 R5: only a Transfer its terms name marks the redemption as having moved tokens; R15: a zero amount
    // never sets possiblyMoved (src/delegation.ts redemptionFlags).
    ...redemptionFlags(mine),
    windowTransfers: bySender.length,
    // S254 relay 5, item 5: Transfers stored against this redemption that set no flag by R12 or R14; the read says
    // they do not establish that it moved tokens, not that they went to another redemption.
    unflaggedTransfers: mine.filter((a) => a.noMovementFlag).length,
  });

  const pid = `${chainId}-dm-${hash}`;
  const row = await context.db.find(externalPermissions, { id: pid });
  const terms = rootCheck === null ? { ...shapeJson(shape), enforcers, authority: d.authority, rootDelegator } : { authority: d.authority, rootDelegator, rootCheck };
  // R11: a permission first seen in a redemption that failed the rule carries no terms; the first redemption of it
  // that passes gives it its terms and becomes the log it cites. A passing row is never lowered by a later failure:
  // that redemption's own row and payments carry the failure.
  if (row && rootCheck === null && (row.terms as { rootCheck?: string } | null)?.rootCheck)
    await context.db.update(externalPermissions, { id: pid }).set({ ...ev, shape: shape.shape, label: shape.label, terms, useCount: row.useCount + 1 });
  else if (row) await context.db.update(externalPermissions, { id: pid }).set({ useCount: row.useCount + 1 });
  else
    await context.db.insert(externalPermissions).values({
      id: pid,
      ...ev,
      source: "delegation_manager",
      subject: d.delegator,
      grantee: d.delegate,
      permissionId: hash,
      shape: read.shape,
      label: read.label,
      terms,
      // A delegation is signed off chain; the chain shows it only when redeemed.
      status: "observed-by-use-only",
      firstSeen: "redemption",
      useCount: 1,
    });

  for (const a of [...mine, ...ambiguousHere]) {
    const t = a.transfer;
    const tLog = logs.find((l) => l.logIndex === t.logIndex)!;
    await context.db.insert(externalPayments).values({
      id: rowId(chainId, ev.txHash, t.logIndex),
      ...evidence(chainId, event.block, ev.txHash, tLog, render("5-delegator-transfer", { chainId, tx: ev.txHash, rootDelegator: t.from })),
      source: "delegation_manager",
      payer: t.from,
      payee: t.to,
      token: t.token,
      amount: t.amount,
      // S251 A1: only a Transfer the chain's terms name ("terms") carries its permission; a possible or ambiguous one
      // names none: none is guessed.
      permissionId: a.assignment === "terms" ? hash : null,
      redemptionTx: ev.txHash,
      redemptionLogIndex: a.redemptionLogIndex,
      assignment: a.assignment,
      candidateRedemptions: a.candidates,
      unprovenBasis: a.unprovenBasis,
      rootCheck: a.rootCheck,
    });
  }
});

// ── Agent Credit Lines (s3 §6.4b (6), R-S189-6) ─────────────────────

async function onCreditLine(event: any, context: Context, kind: "borrowed" | "repaid" | "defaulted") {
  const chainId = context.chain.id;
  const a = event.args;
  const lender = event.log.address as Address;
  const from = sourceStart(chainId, "creditLineLenders");
  const line = kind === "borrowed" ? "6-borrowed" : kind === "repaid" ? "6-repaid" : "6-defaulted";
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render(line, { chainId, lender, agentId: a.agentId.toString(), from }));
  await context.db.insert(creditLineEvents).values({
    id: rowId(chainId, ev.txHash, ev.logIndex),
    ...ev,
    lender,
    agentId: a.agentId,
    loanId: a.loanId,
    kind,
    party: kind === "borrowed" ? a.to : kind === "repaid" ? a.payer : a.owner,
    principal: a.principal,
    fee: kind === "defaulted" ? null : a.fee,
    dueAt: kind === "borrowed" ? BigInt(a.dueAt) : null,
    label: attestationLabel(lender),
  });
}

ponder.on("CreditLine:Borrowed", async ({ event, context }) => onCreditLine(event, context, "borrowed"));
ponder.on("CreditLine:Repaid", async ({ event, context }) => onCreditLine(event, context, "repaid"));
ponder.on("CreditLine:Defaulted", async ({ event, context }) => onCreditLine(event, context, "defaulted"));

// ── ERC-8004 (s3 §6.4b (7), (10); R-D2B-2) ──────────────────────────

// Only who rated which agentId, and where. value, valueDecimals, tags, endpoint, feedbackURI and feedbackHash
// are decoded by the ABI and dropped here: never stored, never output.
ponder.on("ReputationRegistry:NewFeedback", async ({ event, context }) => {
  const chainId = context.chain.id;
  const { agentId, clientAddress, feedbackIndex } = event.args;
  const from = sourceStart(chainId, "ReputationRegistry");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render("7-new-feedback", { chainId, agentId: agentId.toString(), from }));
  await context.db.insert(feedbacks).values({ id: rowId(chainId, ev.txHash, ev.logIndex), ...ev, agentId, client: clientAddress, feedbackIndex: BigInt(feedbackIndex) });
});

ponder.on("IdentityRegistry:MetadataSet", async ({ event, context }) => {
  if (event.log.topics[2]?.toLowerCase() !== AGENT_WALLET_KEY_TOPIC) return;
  const chainId = context.chain.id;
  const { agentId, metadataValue } = event.args;
  const from = sourceStart(chainId, "IdentityRegistry");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render("10-agentwallet-history", { chainId, agentId: agentId.toString(), from }));
  // abi.encodePacked(address): 20 bytes; empty bytes clear the wallet (IdentityRegistryUpgradeable :177-178, :194-195).
  const wallet = size(metadataValue) === 20 ? getAddress(metadataValue) : null;
  await context.db.insert(agentWallets).values({ id: rowId(chainId, ev.txHash, ev.logIndex), ...ev, agentId, wallet });
});

ponder.on("IdentityRegistry:Transfer", async ({ event, context }) => {
  const chainId = context.chain.id;
  const { to, tokenId } = event.args;
  const from = sourceStart(chainId, "IdentityRegistry");
  const ev = evidence(chainId, event.block, event.transaction.hash, event.log, render("11-identity-transfers", { chainId, agentId: tokenId.toString(), from }));
  await context.db.insert(agentOwners).values({ id: rowId(chainId, ev.txHash, ev.logIndex), ...ev, agentId: tokenId, owner: to === "0x0000000000000000000000000000000000000000" ? null : to });
});

// ── EIP-3009 rail (S243 rulings 1–3) ────────────────────────────────

// Every AuthorizationUsed, every authorizer: the receipt gives the paired Transfer (intake), the whole-amount
// forwards (final in-tx receiver) and, under ERC-4337, the UserOp sender (the executing identity).
ponder.on("Eip3009Rail:AuthorizationUsed", async ({ event, context }) => {
  const chainId = context.chain.id;
  const token = event.log.address as Address;
  const receipt = await context.client.getTransactionReceipt({ hash: event.transaction.hash });
  const logs: ReceiptLog[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
  const s = railSettlement(logs, token, event.args.authorizer, event.log.logIndex, event.transaction.from);
  await context.db
    .insert(railSettlements)
    .values({
      id: rowId(chainId, event.transaction.hash, event.log.logIndex),
      chainId,
      blockNumber: event.block.number,
      blockTimestamp: event.block.timestamp,
      txHash: event.transaction.hash,
      logIndex: event.log.logIndex,
      token,
      authorizer: event.args.authorizer,
      nonce: event.args.nonce,
      ...s,
    })
    .onConflictDoNothing();
});
