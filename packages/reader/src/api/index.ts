// The read API. Keyless: no key, no account, no write. GET /read/:chainId/:address returns every indexed fact
// about the address with its source, permission label, citation and reproducing one-liner. Assembly is in
// src/api/read.ts; this file runs the queries and the state reads (at the indexed block, never the chain head).
// State reads go through the indexer's transport; the grounding reads through the grounding client only
// (src/rpc.ts, R-S192-8).

import { Hono } from "hono";
import { withOwnParties, withOwnSubject, withOwnSubjects } from "./own-subject";
import { db, publicClients } from "ponder:api";
import {
  accounts,
  authorityEpochs,
  agentOwners,
  agentWallets,
  creditLineEvents,
  externalPayments,
  externalPermissionEvents,
  externalPermissions,
  externalRedemptions,
  factoryAccounts,
  feedbacks,
  grants,
  implementationHistory,
  railSettlements,
  recordEntries,
  recordVerifiers,
  subjectSigners,
  vaultPayments,
  vaults,
} from "ponder:schema";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "ponder";
import { erc20Abi, getAddress, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { ConsumerAIMandateV4Abi, NablaAccountV3_1Abi } from "@nablaz/sdk/abis";
import { enabledChains, externalStart, hasExternal, hasNabla, nablaStart, recordV2Start, recordV3Start, sourcesOn, type EnabledChain } from "../chains";
import { P256_WEBAUTHN_KEY_TYPE, subjectParam, verifierOf, webPublicKeyId } from "../record-v3";
import { recordCoverageNotes, recordSources } from "./record-coverage";
import { recordV3Deployment, type RecordV3Deployment } from "./record-v3-deployment";
import { canonicalLineage, isCanonicalMandate, nablaLabel, type NablaLabel } from "./nabla-label";
import { withUtc } from "./utc";
import { CLASS_HEADER, DOOR_HEADER, countDoor, doorMetricsText } from "./callers";
import { PROBE_MS, dbWatchdog, heartbeatSql } from "./db-watchdog";
import { HEAD_REFRESH_MS, boundedLag, endBlockOf, frontierLags, headCache, headGateCauseLine, holdGate, nextBlockCache, type ChainHead, type HeadGateCause, type IndexedBlock } from "./head";
import { actorIdentityAt, type BindingRow } from "./actor-identity";
import {
  FEED_RECORD_KINDS,
  attachSettledValues,
  blockBound,
  externalPaymentItems,
  feedEnabled,
  historyCacheControl,
  page,
  parseFeedInclude,
  parseFeedPosition,
  parseFeedQuery,
  permissionIdOf,
  permissionItems,
  recordItems,
  settledValues,
  timeBound,
  vaultPaymentItems,
  type FeedKey,
} from "./feed";
import { readTx, txEnabled, type TxDeps } from "./tx";
import { nablaGrantExposure } from "./permission-exposure";
import { RPC_VAR } from "../oneliners";
import { GRANT_NO_NABLA, allNotRead, grantTerms as grantTermsOf, type GrantReads, type GrantView, type PermissionTerms, type ReadBlockIn, type TermsContext } from "./permission-terms";
import {
  READ_C_SHARE_NOT_COMPUTED,
  READ_FIRST_PAGE,
  READ_SOURCES_NOT_CHECKED,
  READ_STATEMENT_TIMEOUT_MS,
  READ_TIMEOUT_ERROR,
  READ_TIMEOUT_HEADER,
  READ_TIMEOUT_MARK,
  READ_TOTALS_STOPPED,
  READ_TOTALS_ON_PAGE_ONE,
  READ_TOTALS_STOPPED_PAGE,
  READ_WHOLE_MAX_FACTS,
  countUpToSql,
  cut,
  groupsOf,
  groupsSql,
  idsByTable,
  inPageOrder,
  isStatementTimeout,
  pageRowsOf,
  pageSql,
  parseReadPaging,
  partFields,
  readFirstPageEnabled,
  timeoutSql,
  totalsOf,
  totalsSql,
  type PageGroup,
  type PageRow,
  type ReadPaging,
  type ReadScope,
  type ReadTable,
  type Totals,
} from "./read-page";
import { searchEnabled, searchGate } from "./search";
import { bodyLimit } from "hono/body-limit";
import {
  CLIENT_IP_HEADER,
  NO_CLIENT_IP,
  SAVED_READ_BODY_TOO_LARGE,
  SAVED_READ_BUSY,
  SAVED_READ_BUSY_RETRY_SECONDS,
  SAVED_READ_DAY_FULL,
  SAVED_READ_ID,
  SAVED_READ_MAX_BODY,
  SAVED_READ_MAX_BYTES,
  SAVED_READ_MAX_FACTS,
  SAVED_READ_RATE_LIMITED,
  SAVED_READ_RECORD_TOO_LARGE,
  SAVED_READ_SHARE_FULL,
  SAVED_READ_TOO_LARGE,
  SAVED_READ_URL,
  STORAGE_MISSING,
  buildSavedRead,
  epochOfUtc,
  isMissingRelation,
  jcs,
  parseSavedReadRequest,
  readSavedReadStorage,
  reportSavedReadDayFull,
  reportSavedReadStorage,
  savedReadEnabled,
  savedReadId,
  savedReadLimiter,
  savedReadPlaces,
  savedReadStorageMetrics,
  secondsToNextUtcDay,
  NETWORK_NOT_READ,
  SAVE_FAILED,
  WRITE_NOT_SET_UP,
  networksToRead,
  type NetworkRead,
  type SavedReadStorage,
} from "./saved-read";
import { SavedReadDayFullError, SavedReadRoleError, SavedReadShareFullError, savedReadStore } from "./saved-read-store";
import { checkedCiteEmitters, searchHandler } from "./search-route";
import { accountHistory, canonicalMandateHashes, codeHash, codeHashNeed, labelsFrom } from "./label-history";
import { GATE_DATED, GATE_HEADER, SERVE_DATED, SERVE_HEADER, datable, datedBody, datedCountAsOf, datedHeaders, datedRequested, servedAsOf } from "./dated";
import { checkpointSql, countBody, countSql, firstSql, liveCounter, readyOf, readySql, runCounter, settledCutoff, type CountRow } from "./count";
import { bindingsAtTransferBlocks, boundHistoryAndMint, transfersFrom, walletAt, withPaymentTimes } from "./grounding-rpc";
import { groundingClient, rpcMetricsText } from "../rpc";
import {
  FEEDBACK_URI_NOT_READ,
  GROUNDING_SOURCE,
  NATIVE_NOT_READ,
  cShare,
  controllerAt,
  creditLineFacts,
  groundingFact,
  groundingTransfers,
  emptySourceNotes,
  exposure,
  notDeterminableNotes,
  paymentFacts,
  paymentTokensOf,
  paymentTransferOf,
  permissionEventFacts,
  readFailed,
  permissionFacts,
  railFacts,
  authorityEpochView,
  recordFacts,
  redemptionFacts,
  selfDealing,
  signersView,
  type CiteResolution,
  type SignerMember,
  vaultPaymentFacts,
  type ControllerInput,
  type ExposureGrant,
  type Fact,
  type LabelledPayment,
  type RaterTransfer,
  type Payment,
} from "./read";

const app = new Hono();

// Exit, not idle, on database loss (src/api/db-watchdog.ts). Postgres only: PGlite (no DATABASE_URL) is in-process.
if (process.env.DATABASE_URL) {
  const schema = (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD!.schema;
  const check = dbWatchdog(() => db.execute(sql.raw(heartbeatSql(schema))).then((r) => Number((r.rows[0] as { h?: unknown } | undefined)?.h)));
  setInterval(check, PROBE_MS).unref();
}

// S236: GET /count's live population, counted in the background (src/api/count.ts); a request reads memory only. Inside
// GET /feed's flag (its statements read the *_feed indexes the feed's EXPLAIN gate covers): off, no count statement.
const countSchema = (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD?.schema;
const rowsOf = async (s: string) => (await db.execute(sql.raw(s))).rows as Record<string, unknown>[];
const liveCount =
  feedEnabled() && countSchema !== undefined
    ? liveCounter({
        chainIds: enabledChains().map((ch) => ch.chainId),
        ready: async () => readyOf((await rowsOf(readySql(countSchema)))[0]),
        cutoff: async () =>
          settledCutoff(
            (await rowsOf(checkpointSql(countSchema))).map((r) => ({ chainId: Number(r.chain_id), latestCheckpoint: String(r.latest_checkpoint) })),
            enabledChains().map((ch) => ch.chainId),
          ),
        first: async (t) => {
          const v = (await rowsOf(firstSql(countSchema, t)))[0]?.t;
          return v === null || v === undefined ? null : BigInt(String(v).split(".")[0]!);
        },
        count: async (t, from, to) => (await rowsOf(countSql(countSchema, t, from, to))) as CountRow[],
      })
    : null;
if (liveCount) runCounter(liveCount.step);

const groundingClients = new Map<number, PublicClient>();
const groundingOf = (chain: EnabledChain) => {
  if (!groundingClients.has(chain.chainId)) groundingClients.set(chain.chainId, groundingClient(chain));
  return groundingClients.get(chain.chainId)!;
};

const lc = (a: string) => a.toLowerCase() as Hex;
const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);

async function indexedBlock(origin: string, chain: EnabledChain): Promise<bigint | null> {
  const b = await indexedAt(origin, chain);
  return b === null ? null : BigInt(b.number);
}

/** One chain's indexed block, number and timestamp, from Ponder's /status; null when /status fails or lacks the chain. */
async function indexedAt(origin: string, chain: EnabledChain): Promise<IndexedBlock | null> {
  const r = await fetch(new URL("/status", origin));
  if (!r.ok) return null;
  const s = (await r.json()) as Record<string, { block: IndexedBlock }>;
  return s[chain.name]?.block ?? null;
}

/** Ponder's /status: each chain's indexed block (number and timestamp), by chain name. `signal` stops it (GET /search). */
async function indexedStatus(origin: string, signal?: AbortSignal): Promise<Record<string, IndexedBlock> | null> {
  const r = await fetch(new URL("/status", origin), { signal });
  if (!r.ok) return null;
  const s = (await r.json()) as Record<string, { block: IndexedBlock }>;
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.block]));
}

// B1: the chain heads behind GET /ready/head, cached per chain (src/api/head.ts). Read on the indexer's transport.
const heads = headCache(
  async (name) => {
    const b = await (publicClients as Record<string, PublicClient>)[name]!.getBlock({ blockTag: "latest" });
    return { number: b.number, timestamp: b.timestamp };
  },
  Date.now,
  { onError: (name, e) => console.error(`head read failed for ${name}: ${String((e as Error).message ?? e).split("\n")[0]}`) },
);
// S246: refresh every chain's head on a timer, so the gate's answer does not depend on who calls /ready/head or how
// often (src/api/head.ts, "Background refresh"). A bounded index reads no head, so none is started for it.
if (endBlockOf() === undefined) heads.start(enabledChains().map((ch) => ch.name));

// S247 option 1: the held-position gate (src/api/head.ts, "Held position"). It keeps state between reads, so it is also
// evaluated on its own every HEAD_REFRESH_MS (result discarded, nothing logged): the hold's anchor then stays at most
// one tick old whoever calls /ready/head and how often. The tick reads Ponder at the origin the first /ready/head
// request was served on (Ponder's own server, loopback); before that request there is no tick and no hold, only the
// strict rule.
// S248 QN: a chain the strict rule calls behind by frontier lag gets its true next block (indexed + 1) read once per
// block (nextBlockCache, NEXT_BLOCK_TIMEOUT_MS); a failed read leaves `next` null and the strict answer stands.
const gate = holdGate();
const nextBlocks = nextBlockCache(
  async (name, number) => {
    const b = await (publicClients as Record<string, PublicClient>)[name]!.getBlock({ blockNumber: number });
    return { number: b.number, timestamp: b.timestamp };
  },
  { onError: (name, e) => console.error(`next block read failed for ${name}: ${String((e as Error).message ?? e).split("\n")[0]}`) },
);
let ponderOrigin: string | undefined;
async function gateLags(status: Record<string, IndexedBlock>) {
  const chains: ChainHead[] = await Promise.all(enabledChains().map(async (ch) => ({ chain: ch.name, indexed: status[ch.name], head: await heads.head(ch.name) })));
  const strict = frontierLags(chains, Date.now());
  await Promise.all(
    chains.map(async (c, i) => {
      const l = strict[i]!;
      if (!l.current && l.lagSeconds !== null && c.indexed) c.next = await nextBlocks.get(c.chain, BigInt(c.indexed.number + 1));
    }),
  );
  return gate.evaluate(chains, Date.now());
}
if (endBlockOf() === undefined) {
  const t = setInterval(() => {
    if (!ponderOrigin) return;
    const origin = ponderOrigin;
    void (async () => {
      if ((await fetch(new URL("/ready", origin))).status !== 200) return;
      const status = await indexedStatus(origin);
      if (status) await gateLags(status);
    })().catch(() => {});
  }, HEAD_REFRESH_MS);
  t.unref?.();
}

/**
 * S251 B10: an account's dependencies() that could not be read is no mandate (the label says not determinable), as
 * before; a revert (an implementation without it) is expected and quiet, and any other failure (the RPC) is logged.
 */
const dependenciesUnread = (where: string) => (e: unknown) => {
  // By name: Ponder's viem and this file's may be two module instances, so instanceof is not reliable.
  const reverted = (e as { walk?: (f: (x: unknown) => boolean) => unknown })?.walk?.((x) => (x as Error)?.name === "ContractFunctionRevertedError");
  if (!reverted) readFailed(`dependencies() of ${where}`, e);
  return null;
};

// P4 (S257): a permission's real terms (src/api/permission-terms.ts). The chain reads a GRANT_SET's terms take, on the
// indexer's transport: the account's mandate, its code, and grantOf, each at a given block.
function grantReadsOf(client: PublicClient, chain: EnabledChain): GrantReads {
  return {
    mandateOf: async (account, block) => {
      const d = await client.readContract({ address: account, abi: NablaAccountV3_1Abi, functionName: "dependencies", blockNumber: block });
      return ((d as readonly Address[] | undefined)?.[0] as Address | undefined) ?? null;
    },
    codeHash: (address, block) => codeHash(client, address, block),
    canonicalMandateHashes: (block) => canonicalMandateHashes(client, chain as never, block),
    grantOf: (mandate, account, grantId, block) =>
      client.readContract({ address: mandate, abi: ConsumerAIMandateV4Abi, functionName: "grantOf", args: [account, grantId], blockNumber: block }) as Promise<GrantView>,
  };
}

const DisabledDelegationsAbi = parseAbi(["function disabledDelegations(bytes32 delegationHash) view returns (bool)"]);

/**
 * P4: what the fact builders need to serve terms for these rows: each GRANT_SET's terms (grantOf at its own block and at
 * the read block) and each delegation's disabledDelegations at the read block. A failed read is a "not read" term, never
 * a failed answer.
 */
async function termsContextOf(chain: EnabledChain, client: PublicClient, readBlock: ReadBlockIn, records: Record<string, any>[], permissions: Record<string, any>[]): Promise<TermsContext> {
  const reads = hasNabla(chain) ? grantReadsOf(client, chain) : null;
  const grantRows = records.filter((r) => r.kindName === "GRANT_SET");
  const grantTerms = new Map<string, PermissionTerms>(
    await Promise.all(grantRows.map(async (r) => [r.id as string, reads ? await grantTermsOf(r, reads, readBlock) : allNotRead(GRANT_NO_NABLA, readBlock)] as const)),
  );
  // One Multicall3 batch for every delegation in the answer (a subject can carry hundreds), never one call each.
  const dm = chain.external.DelegationManager;
  const dms = permissions.filter((p) => p.source !== "spm");
  const disabled = new Map<string, boolean | Error>();
  if (dms.length && !dm) for (const p of dms) disabled.set(p.id, new Error(`no DelegationManager on chain ${chain.chainId}`));
  else if (dms.length) {
    try {
      const rs = await client.multicall({
        contracts: dms.map((p) => ({ address: dm!, abi: DisabledDelegationsAbi, functionName: "disabledDelegations" as const, args: [p.permissionId as Hex] as const })),
        blockNumber: readBlock.number,
        allowFailure: true,
      });
      dms.forEach((p, i) => {
        const r = rs[i]!;
        disabled.set(p.id, r.status === "success" ? (r.result as boolean) : (r.error as Error));
      });
    } catch (e) {
      for (const p of dms) disabled.set(p.id, e as Error);
    }
  }
  return { readBlock, grantTerms, disabled };
}

async function controllerInput(chainId: number, account: Hex, canonicalImpl: boolean): Promise<ControllerInput> {
  const rotations = await db
    .select()
    .from(recordEntries)
    .where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.subject, account), eq(recordEntries.kindName, "CONTROLLER_ROTATED"), eq(recordEntries.authorityIgnored, false)));
  const [f] = await db.select().from(factoryAccounts).where(eq(factoryAccounts.id, `${chainId}-${account}`));
  return { rotations, factoryOwner: (f?.owner as Address) ?? null, canonicalImpl };
}

/**
 * S251: the account's label history from the indexed record (its Upgraded events and counted DEPENDENCY_SET field-0
 * entries). Returns the label at a row's own log (nablaLabelAt) for each of `rows`. S251 B2: the mandate in force at
 * each row has its code hash read at that row's block (one read per mandate and block), never at the read block.
 */
async function labelHistoryOf(
  client: PublicClient,
  chain: EnabledChain & { nabla: { ConsumerAIMandateV4: Address; ConsumerAIMandateV5: Address; NablaAccountV3_2: Address } },
  account: Hex,
  records: Record<string, unknown>[],
  canonicalMandateCodeHashes: readonly Hex[],
  rows: readonly Record<string, unknown>[],
): Promise<(r: Record<string, unknown>) => NablaLabel> {
  const ups = await db
    .select()
    .from(implementationHistory)
    .where(and(eq(implementationHistory.chainId, chain.chainId), eq(implementationHistory.account, account), eq(implementationHistory.source, "Upgraded")))
    .orderBy(asc(implementationHistory.blockNumber), asc(implementationHistory.logIndex));
  // S255 round 2: the steps GET /search shares (src/api/label-history.ts), so both give one label for one row.
  const history = accountHistory(chain, ups, records);
  const wanted = new Map<string, { mandate: Address; block: bigint }>();
  for (const r of rows) {
    const need = codeHashNeed(history, r);
    wanted.set(need.key, need);
  }
  const hashes = new Map(await Promise.all([...wanted].map(async ([k, w]) => [k, await codeHash(client, w.mandate, w.block)] as const)));
  return labelsFrom(history, hashes, canonicalMandateCodeHashes);
}

/**
 * S251 B2: the label at each of `rows`' own logs for any account (the tx door, a rater's vault payments): its counted
 * DEPENDENCY_SET entries from the index, then labelHistoryOf.
 */
async function labelsAtRows(
  client: PublicClient,
  chain: EnabledChain & { nabla: { ConsumerAIMandateV4: Address; ConsumerAIMandateV5: Address; NablaAccountV3_2: Address } },
  account: Hex,
  asOfBlock: bigint,
  rows: readonly Record<string, unknown>[],
): Promise<(r: Record<string, unknown>) => NablaLabel> {
  const deps = await db
    .select()
    .from(recordEntries)
    .where(and(eq(recordEntries.chainId, chain.chainId), eq(recordEntries.subject, account), eq(recordEntries.kindName, "DEPENDENCY_SET")));
  return labelHistoryOf(client, chain, account, deps, await canonicalMandateHashes(client, chain, asOfBlock), rows);
}

async function implementationsOf(chainId: number, account: Hex): Promise<Address[]> {
  const ups = await db
    .select()
    .from(implementationHistory)
    .where(and(eq(implementationHistory.chainId, chainId), eq(implementationHistory.account, account), eq(implementationHistory.source, "Upgraded")))
    .orderBy(asc(implementationHistory.blockNumber), asc(implementationHistory.logIndex));
  return ups.map((u) => u.implementation as Address);
}

// Row E: the RPC legs' counters (src/rpc.ts), Prometheus text, beside Ponder's own /metrics. The reader listens on
// 127.0.0.1 only and the front relays /read, /feed, /count and /ready (as /ready/head) alone, so this is never public.
// P-GTM-4 (R-S217-7, R-S221-5): followed by nablaz_door_requests_total, read attempts and reads served at the four
// public doors by caller class (src/api/callers.ts); MCP discovery calls and 429s are not in it (the front's log lines
// only).
app.get("/metrics/reader", (c) => c.text(rpcMetricsText() + doorMetricsText() + savedReadStorageMetrics(savedReadStorage), 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" }));

/** S243 ruling 4: the cause to the log (headGateCauseLine), the body as before. R-S245-1: a datable reader's 503 also
 * carries GATE_HEADER (src/api/dated.ts), loopback only; status and body unchanged. */
function headGate503(c: { text: (body: string, status: 503, headers?: Record<string, string>) => Response }, cause: HeadGateCause, detail: string, body: string, dated = false) {
  console.error(headGateCauseLine(cause, detail));
  return dated ? c.text(body, 503, { [GATE_HEADER]: GATE_DATED }) : c.text(body, 503);
}

// B1 (S213): readiness with the head gate. 200 (empty body, as Ponder's /ready) only when Ponder's /ready is 200 and
// every enabled chain's indexed block is current with the omnichain frontier, no chain head stalled (src/api/head.ts,
// R-S232-2); 503 otherwise. Loopback only: the
// front relays it as the public /ready and maps the 503 to {"ready":false}. R-S245-1: a frontier-lag 503 from a
// datable reader (src/api/dated.ts) also carries x-nablaz-gate: dated, on which the front serves /read, /feed, /count and
// the MCP tool dated; status, body and the public /ready are unchanged.
app.get("/ready/head", async (c) => {
  // P-GTM-4: one read attempt at a door when the front tagged this check (src/api/callers.ts); in memory, no I/O.
  countDoor("attempt", c.req.header(DOOR_HEADER), c.req.header(CLASS_HEADER));
  ponderOrigin ??= new URL(c.req.url).origin;
  const ponderReady = await fetch(new URL("/ready", c.req.url));
  if (ponderReady.status !== 200) return headGate503(c, "ponder-not-ready", `ponder /ready ${ponderReady.status}`, "Historical indexing is not complete.");
  const status = await indexedStatus(c.req.url);
  if (!status) return headGate503(c, "indexed-head-unreadable", "ponder /status unreadable or missing a chain", "Indexed head not readable.");
  const end = endBlockOf();
  const lags =
    end !== undefined
      ? enabledChains().map((ch) => boundedLag(ch.name, status[ch.name], end))
      : await gateLags(status);
  const behind = lags.filter((l) => !l.current);
  if (behind.length) {
    const why = behind.map((l) => `${l.chain}: ${"reason" in l ? l.reason : ""}`).join("; ");
    // R-S245-1: Ponder is ready here (checked above), so the reader may date when every chain has a checkpoint.
    const canDate = datable(true, status, enabledChains().map((ch) => ch.name));
    return headGate503(c, "frontier-lag", why, `Indexed head is not current: ${why}`, canDate);
  }
  return c.text("", 200);
});

// P-GTM-4 (R-S221-5): a /feed page served at the feed door, counted as /read's is (src/api/callers.ts).
app.use("/feed", async (c, next) => {
  await next();
  if (c.res.status === 200) countDoor("served", c.req.header(DOOR_HEADER), c.req.header(CLASS_HEADER));
});

// B2 (S213, R-S213-1): GET /feed, the Live Sky door (src/api/feed.ts). Existing tables only; no amounts, no counts.
// S233 (R-S232-8), additive and optional, a request without them served as before: ?at (the window AT a time or a
// block: the feed's page whose cursor is that position, continued by its nextBefore), ?include=settledValue (payment
// items' settled value), and history-grade cache headers on a page whose upper bound is settled (historyCacheControl).
app.get("/feed", async (c) => {
  // S213-SE7: gated by NABLAZ_FEED (feedEnabled, src/api/feed.ts); off, no statement is issued.
  if (!feedEnabled()) return c.json({ ready: false }, 503);
  const parsed = parseFeedQuery(c.req.query("limit"), c.req.query("before"));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const at = parseFeedPosition(c.req.query("at"), c.req.query("before"));
  if (at && "error" in at) return c.json({ error: at.error }, 400);
  const include = parseFeedInclude(c.req.query("include"));
  if ("error" in include) return c.json({ error: include.error }, 400);
  const status = await indexedStatus(c.req.url);
  const chains = enabledChains();
  if (!status || chains.some((ch) => status[ch.name] === undefined)) return c.json({ ready: false }, 503);
  const asOf = new Map(chains.map((ch) => [ch.chainId, BigInt(status[ch.name]!.number)]));
  let q = parsed;
  if (at && "time" in at) q = { ...parsed, before: timeBound(at.time) };
  else if (at) {
    const chain = chains.find((ch) => ch.chainId === at.chainId);
    if (!chain) return c.json({ error: `chain ${at.chainId} is not read here` }, 404);
    if (at.block > asOf.get(chain.chainId)!) return c.json({ error: `block ${at.block} is past chain ${chain.chainId}'s indexed block ${asOf.get(chain.chainId)}` }, 404);
    // The block's timestamp, on the indexer's transport (one call): the position in the feed's (timestamp, chain,
    // block, logIndex) order. A block with no fact still has a place in it.
    let ts: bigint;
    try {
      ts = (await (publicClients as Record<string, PublicClient>)[chain.name]!.getBlock({ blockNumber: at.block })).timestamp;
    } catch (e) {
      console.error(`feed at: block read failed for ${chain.name}: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
      return c.json({ error: "block timestamp not readable" }, 503);
    }
    q = { ...parsed, before: blockBound(ts, chain.chainId, at.block) };
  }
  // Per table: rows at or below each chain's asOfBlock and at or before the cursor key (the page drops the cursor's
  // own item), newest first; a few more than the limit, for rows that share the cursor's key.
  const n = q.limit + 3;
  type T = { chainId: any; blockNumber: any; blockTimestamp: any; logIndex: any };
  const window = (t: T) => {
    const asOfCond = or(...chains.map((ch) => and(eq(t.chainId, ch.chainId), sql`${t.blockNumber} <= ${asOf.get(ch.chainId)!.toString()}::numeric(78)`)));
    const k: FeedKey | null = q.before;
    return k
      ? and(asOfCond, sql`(${t.blockTimestamp}, ${t.chainId}, ${t.blockNumber}, ${t.logIndex}) <= (${k[0].toString()}::numeric(78), ${k[1]}::integer, ${k[2].toString()}::numeric(78), ${k[3]}::integer)`)
      : asOfCond;
  };
  const order = (t: T) => [desc(t.blockTimestamp), desc(t.chainId), desc(t.blockNumber), desc(t.logIndex)];
  const [records, perms, vpays, xpays] = await Promise.all([
    db.select().from(recordEntries).where(and(window(recordEntries), inArray(recordEntries.kindName, Object.keys(FEED_RECORD_KINDS)), eq(recordEntries.authorityIgnored, false))).orderBy(...order(recordEntries)).limit(n),
    db.select().from(externalPermissions).where(window(externalPermissions)).orderBy(...order(externalPermissions)).limit(n),
    db.select().from(vaultPayments).where(window(vaultPayments)).orderBy(...order(vaultPayments)).limit(n),
    db.select().from(externalPayments).where(window(externalPayments)).orderBy(...order(externalPayments)).limit(n),
  ]);
  const entryIds = [...new Set(vpays.map((p) => p.fundingEntryId).filter((x): x is string => !!x))];
  const entries = entryIds.length ? await db.select().from(recordEntries).where(inArray(recordEntries.id, entryIds)) : [];
  const permIds = [...new Set(xpays.map(permissionIdOf).filter((x): x is string => !!x))];
  const payPerms = permIds.length ? await db.select().from(externalPermissions).where(inArray(externalPermissions.id, permIds)) : [];
  const { items, next } = page(
    [
      ...recordItems(records),
      ...permissionItems(perms),
      ...vaultPaymentItems(vpays, new Map(entries.map((e) => [e.id, e]))),
      ...externalPaymentItems(xpays, new Map(payPerms.map((p) => [p.id, p]))),
    ],
    q,
    asOf,
  );
  await withActorIdentity(items);
  if (include.settledValue) attachSettledValues(items, settledValues(vpays, xpays));
  // NablaZ's own subjects (src/api/own-subject.ts): a row about one carries the label, stated by NablaZ; others unchanged.
  const rows = withOwnSubjects((i) => i.chainId, items);
  const asOfBlock = Object.fromEntries(chains.map((ch) => [String(ch.chainId), asOf.get(ch.chainId)!.toString()]));
  if (datedRequested(c.req.header(SERVE_HEADER))) {
    // R-S245-1: dated from the same /status read that bounded every row above (asOfBlock), never the clock.
    const when = servedAsOf(chains.map((ch) => status[ch.name]));
    if (when === null) return c.json({ ready: false }, 503);
    return c.body(json(datedBody({ asOfBlock, items: rows, nextBefore: next }, when)), 200, { "content-type": "application/json", ...datedHeaders(when) });
  }
  const cache = historyCacheControl(q.before, Date.now() / 1000);
  return c.body(json({ asOfBlock, items: rows, nextBefore: next }), 200, { "content-type": "application/json", ...(cache ? { "cache-control": cache } : {}) });
});

/**
 * β actorIdentity (S222): on each payment item, the ERC-8004 agentId its payer was bound to at the item's block
 * (src/api/actor-identity.ts), from agent_wallets and agent_owners. Per chain: the agentIds each payer has ever been
 * agentWallet or owner of, then those agentIds' full histories; resolved per item at its own block.
 */
async function withActorIdentity(items: { chainId: number; kind: string; subject: string; block: string; actorIdentity?: unknown }[]) {
  const pays = items.filter((i) => i.kind === "payment");
  for (const chainId of [...new Set(pays.map((i) => i.chainId))]) {
    const mine = pays.filter((i) => i.chainId === chainId);
    const actors = [...new Set(mine.map((i) => lc(i.subject)))];
    const [ws, os] = await Promise.all([
      db.selectDistinct({ agentId: agentWallets.agentId }).from(agentWallets).where(and(eq(agentWallets.chainId, chainId), inArray(agentWallets.wallet, actors))),
      db.selectDistinct({ agentId: agentOwners.agentId }).from(agentOwners).where(and(eq(agentOwners.chainId, chainId), inArray(agentOwners.owner, actors))),
    ]);
    const ids = [...new Set([...ws, ...os].map((r) => r.agentId))];
    if (!ids.length) continue;
    const [wRows, oRows] = await Promise.all([
      db.select().from(agentWallets).where(and(eq(agentWallets.chainId, chainId), inArray(agentWallets.agentId, ids))),
      db.select().from(agentOwners).where(and(eq(agentOwners.chainId, chainId), inArray(agentOwners.agentId, ids))),
    ]);
    const wallets: BindingRow[] = wRows.map((r) => ({ agentId: r.agentId, blockNumber: r.blockNumber, logIndex: r.logIndex, value: r.wallet }));
    const owners: BindingRow[] = oRows.map((r) => ({ agentId: r.agentId, blockNumber: r.blockNumber, logIndex: r.logIndex, value: r.owner }));
    for (const i of mine) {
      const id = actorIdentityAt(i.subject, BigInt(i.block), wallets, owners);
      if (id) i.actorIdentity = id;
    }
  }
}

// S236: GET /count, two populations (src/api/count.ts): `live`, the feed items counted through a settled cutoff (or
// `ready: false` with partial progress and no number while the baseline warms), and `dated`, the committed S233
// measurement verbatim. 200 either way (the dated figure is always served); off with the feed: 503 {"ready":false}.
// R-S245-1: asked dated by the front (src/api/dated.ts), top-level current:false + asOf = the live cutoff; warming: 503.
app.get("/count", (c) => {
  if (!liveCount) return c.json({ ready: false }, 503);
  const { body, cacheControl } = countBody(liveCount.snapshot());
  if (datedRequested(c.req.header(SERVE_HEADER))) {
    // R-S245-1: dated by the live count's own cutoff; a warming count has no checkpoint to date.
    const when = datedCountAsOf(body.live);
    if (when === null) return c.json({ ready: false }, 503);
    return c.body(json(datedBody(body, when)), 200, { "content-type": "application/json", ...datedHeaders(when) });
  }
  return c.body(json(body), 200, { "content-type": "application/json", "cache-control": cacheControl });
});

// ── S256: totals and pages (src/api/read-page.ts) ───────────────────

/** A paged read stopped by its statement limit: no partial page. */
class ReadStopped extends Error {}

/** What a read adds to its facts: the totals (null when stopped on a no-limit read), and the page when paged. */
type ReadExtras = { totals: Totals | null; page: { rows: PageRow[]; next: string | null; groups: PageGroup[] | null } | null };
/** The same, with the paging it was read with; `large`: a page of a record over READ_WHOLE_MAX_FACTS, or not counted; `parts`: it carries partFields. */
type ReadParts = ReadExtras & { paging: ReadPaging | null; large: boolean; parts: boolean };

/**
 * The totals statement and, when paged, the page's and its groups' statements: one transaction on one connection of
 * Ponder's read-only pool, every statement under SET LOCAL statement_timeout = READ_STATEMENT_TIMEOUT_MS (as GET
 * /search, S255). Stopped: a paged read throws ReadStopped (a marked 503); a no-limit read serves its facts with
 * totals null.
 */
async function readExtras(scope: ReadScope, paging: ReadPaging | null): Promise<ReadExtras> {
  try {
    return await underLimit(async (q, schema) => {
      const totals = totalsOf(scope.chainId, await q(totalsSql(schema, scope)));
      return { totals, page: paging ? await pageOf(q, schema, scope, paging) : null };
    });
  } catch (e) {
    if (!isStatementTimeout(e)) throw e;
    if (paging) throw new ReadStopped();
    return { totals: null, page: null };
  }
}

type Query = (s: string) => Promise<Record<string, unknown>[]>;

/** `f`'s statements in one read-only transaction, each under READ_STATEMENT_TIMEOUT_MS. */
function underLimit<T>(f: (q: Query, schema: string) => Promise<T>): Promise<T> {
  const schema = (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD?.schema;
  if (schema === undefined) throw new Error("no Ponder schema for the totals statement");
  // Ponder types its read-only handle without transaction(); at run time it is drizzle's own (as GET /search, S255).
  const tdb = db as typeof db & { transaction: <R>(f: (tx: typeof db) => Promise<R>) => Promise<R> };
  return tdb.transaction(async (tx) => {
    await tx.execute(sql.raw(timeoutSql(READ_STATEMENT_TIMEOUT_MS)));
    return f(async (s) => (await tx.execute(sql.raw(s))).rows as Record<string, unknown>[], schema);
  });
}

/** One page: its rows, the cursor after them and, when grouped, its groups. */
async function pageOf(q: Query, schema: string, scope: ReadScope, paging: ReadPaging, large = false): Promise<NonNullable<ReadExtras["page"]>> {
  const { rows, next } = cut(pageRowsOf(await q(pageSql(schema, scope, paging, large))), paging);
  const gs = groupsSql(schema, scope, paging, rows);
  return { rows, next, groups: gs === null ? null : groupsOf(scope.chainId, paging, rows, await q(gs)) };
}

/**
 * What GET /read/:chainId/:id reads beside its facts. Switch off (readFirstPageEnabled): readExtras. On: a read with no
 * `limit` becomes its first page when the record holds more than READ_WHOLE_MAX_FACTS facts or can't be counted in time,
 * and a page no longer needs the totals: each is read in a transaction of its own. Page one alone counts the record: a
 * later page has no totals, and is read as a very large record's, since it does not know the size.
 */
async function readParts(scope: ReadScope, paging: ReadPaging | null): Promise<ReadParts> {
  if (!readFirstPageEnabled()) return { ...(await readExtras(scope, paging)), paging, large: false, parts: false };
  const stopped = (e: unknown) => {
    if (!isStatementTimeout(e)) throw e;
    return null;
  };
  const { totals } = paging?.cursor ? { totals: null } : await readExtras(scope, null);
  const held = totals?.facts ?? (paging === null ? await underLimit(async (q, schema) => Number((await q(countUpToSql(schema, scope, READ_WHOLE_MAX_FACTS)))[0]!.n)).catch(stopped) : null);
  const large = held === null || held > READ_WHOLE_MAX_FACTS;
  if (paging === null && !large) return { totals, page: null, paging, large, parts: false };
  const p = paging ?? READ_FIRST_PAGE;
  const page = await underLimit((q, schema) => pageOf(q, schema, scope, p, large)).catch(stopped);
  if (page === null) throw new ReadStopped();
  return { totals, page, paging: p, large, parts: true };
}

/** The note where a page has no totals. */
const noTotalsNote = (x: ReadParts) => (x.page === null ? READ_TOTALS_STOPPED : x.parts && x.paging?.cursor ? READ_TOTALS_ON_PAGE_ONE : READ_TOTALS_STOPPED_PAGE);

/** A page's first fields while the switch is on (src/api/read-page.ts partFields); none otherwise. */
const partOf = (x: ReadParts, path: string) => (x.parts && x.page && x.paging ? partFields({ path, paging: x.paging, shown: x.page.rows.length, total: x.totals?.facts ?? null, next: x.page.next }) : {});

/** The answer to a paged read stopped by its limit: 503, marked for the front (READ_TIMEOUT_HEADER). */
const readStoppedBody = () => ({ status: 503 as const, body: { error: READ_TIMEOUT_ERROR }, headers: { [READ_TIMEOUT_HEADER]: READ_TIMEOUT_MARK } });

/** A page's own fields: its facts' cursor and, when grouped, its groups. */
const pageFields = (x: ReadExtras) => (x.page ? { next: x.page.next, ...(x.page.groups ? { groups: x.page.groups } : {}) } : {});

// P-GTM-4 (R-S221-5 pattern): the any-hash door's reads served, counted as /read's and /feed's (src/api/callers.ts).
app.use("/read/:chainId/tx/:txHash", async (c, next) => {
  await next();
  if (c.res.status === 200) countDoor("served", c.req.header(DOOR_HEADER), c.req.header(CLASS_HEADER));
});

/**
 * The NablaZ label of an account as it stood at one log (S251 B2: never at the read block), as the subject page gives
 * it: only for an indexed NablaZ account on a chain carrying NablaZ; null otherwise. The tx door and GET /search.
 */
async function labelAtLog(chain: EnabledChain, a: Hex, block: bigint, logIndex: number, asOfBlock: bigint): Promise<NablaLabel | null> {
  if (!hasNabla(chain)) return null;
  const [acct] = await db.select().from(accounts).where(eq(accounts.id, `${chain.chainId}-${a}`));
  if (!acct) return null;
  const row = { blockNumber: block, logIndex };
  return (await labelsAtRows((publicClients as Record<string, PublicClient>)[chain.name]!, chain, a, asOfBlock, [row]))(row);
}

// R-S219-6, R-S226-4: GET /read/:chainId/tx/:txHash, the any-hash door (src/api/tx.ts). Off (503 {"ready":false}, no
// statement) unless NABLAZ_TX=on, until the next schema event ships the tx_hash indexes its queries need. Registered
// before /read/:chainId/:address; the two never overlap (four path segments against three).
app.get("/read/:chainId/tx/:txHash", async (c) => {
  const deps = (chainId: number): TxDeps => {
    const chain = enabledChains().find((x) => x.chainId === chainId)!;
    const client = (publicClients as Record<string, PublicClient>)[chain.name]!;
    return {
      asOfBlock: () => indexedBlock(c.req.url, chain),
      rows: async (h) => {
        const [records, vaultPayments_, permissions, permissionEvents, payments, redemptions, creditLines] = await Promise.all([
          db.select().from(recordEntries).where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.txHash, h))),
          db.select().from(vaultPayments).where(and(eq(vaultPayments.chainId, chainId), eq(vaultPayments.txHash, h))),
          db.select().from(externalPermissions).where(and(eq(externalPermissions.chainId, chainId), eq(externalPermissions.txHash, h))),
          db.select().from(externalPermissionEvents).where(and(eq(externalPermissionEvents.chainId, chainId), eq(externalPermissionEvents.txHash, h))),
          db.select().from(externalPayments).where(and(eq(externalPayments.chainId, chainId), eq(externalPayments.txHash, h))),
          db.select().from(externalRedemptions).where(and(eq(externalRedemptions.chainId, chainId), eq(externalRedemptions.txHash, h))),
          db.select().from(creditLineEvents).where(and(eq(creditLineEvents.chainId, chainId), eq(creditLineEvents.txHash, h))),
        ]);
        const permIds = [...new Set(payments.map(permissionIdOf).filter((x): x is string => !!x))];
        const perms = permIds.length ? await db.select().from(externalPermissions).where(inArray(externalPermissions.id, permIds)) : [];
        const eventPermIds = [...new Set(permissionEvents.map((e) => e.permissionRowId))];
        const eventPerms = eventPermIds.length ? await db.select().from(externalPermissions).where(inArray(externalPermissions.id, eventPermIds)) : [];
        return {
          records,
          vaultPayments: vaultPayments_,
          permissions,
          payments,
          redemptions,
          creditLines,
          paymentPermissions: new Map(perms.map((p) => [p.id, p])),
          permissionEvents,
          eventPermissions: new Map(eventPerms.map((p) => [p.id, p])),
        };
      },
      // As the subject page: a label only for an indexed NablaZ account on a chain carrying NablaZ, as it stood at the
      // row's own log (S251 B2).
      labelOf: (a, block, logIndex, asOfBlock) => labelAtLog(chain, a, block, logIndex, asOfBlock),
      // P4: the terms of the tx's grants and delegations, in force at the read block (its time read from the chain).
      terms: async (rows, asOf) => {
        const time = await client.getBlock({ blockNumber: asOf }).then((b) => b.timestamp, () => null);
        return termsContextOf(chain, client, { number: asOf, time }, rows.records, rows.permissions);
      },
      txBlock: async (h) => {
        try {
          const t = await client.getTransaction({ hash: h });
          return t.blockNumber ?? "pending";
        } catch (e) {
          // By name: Ponder's viem and this file's may be two module instances, so instanceof is not reliable.
          if ((e as Error)?.name === "TransactionNotFoundError") return null;
          // To the server log only (the answer says not-determinable); the transport has already redacted URLs.
          console.error(`tx lookup failed for ${chain.name}: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
          throw e;
        }
      },
    };
  };
  // S256: totals on every answer with facts, and ?limit/?cursor/?group/?permission (src/api/read-page.ts).
  const extras = async (chainId: number, txHash: Hex, paging: ReadPaging | null) => {
    try {
      return await readExtras({ door: "tx", chainId, txHash }, paging);
    } catch (e) {
      if (e instanceof ReadStopped) return null;
      throw e;
    }
  };
  const a = await readTx(
    { chainId: c.req.param("chainId"), txHash: c.req.param("txHash"), query: c.req.queries() ?? {} },
    { enabled: txEnabled(), chainIds: enabledChains().map((x) => x.chainId), deps, extras },
  );
  return c.body(json(a.body), a.status, { "content-type": "application/json", ...(a.headers ?? {}) });
});

// GET /search: a fact counted as served at the search door, as /read's (src/api/callers.ts).
app.use("/search", async (c, next) => {
  await next();
  if (c.res.status === 200) countDoor("served", c.req.header(DOOR_HEADER), c.req.header(CLASS_HEADER));
});

// GET /search (the AI design §4, tool search_record; src/api/search.ts, src/api/search-route.ts): facts found by time
// window, amount, token and address prefix, each the fact GET /read builds for the same row. Off (503 {"ready":false},
// marked "off", no statement) unless NABLAZ_SEARCH=on. One statement per chain finds the newest rows (every arm on an
// index, ponder.schema.ts); the rows are then read by id as GET /read reads them, and labelled, cite-resolved and paired
// exactly as there. S255 round 2: the handler and its adapters are src/api/search-route.ts's, so the tests and
// scripts/search-preflight.ts run this same route; here, only Ponder's handles are given to it.
app.get(
  "/search",
  searchHandler({
    enabled: () => searchEnabled(),
    chains: () => enabledChains(),
    schema: () => (globalThis as { PONDER_NAMESPACE_BUILD?: { schema: string } }).PONDER_NAMESPACE_BUILD?.schema,
    status: (origin, signal) => indexedStatus(origin, signal),
    // One transaction on one connection of Ponder's read-only pool (every session READ ONLY, Ponder's utils/pg.ts).
    // Ponder types its read-only handle without transaction() (ReadonlyDrizzle omits it); at run time it is drizzle's own
    // (Ponder's queryBuilder.ts, qb.raw = db). This is the one assertion the route needs, and it only names that method.
    transaction: (fn) => (db as typeof db & { transaction: <T>(f: (tx: typeof db) => Promise<T>) => Promise<T> }).transaction(fn),
    tables: { accounts, implementationHistory, recordEntries, subjectSigners, externalPermissions, vaultPayments, externalPayments, railSettlements, externalRedemptions },
    client: (ch) => (publicClients as Record<string, PublicClient>)[ch.name]!,
    gate: searchGate(),
  }),
);

// ── Record V3 on /read (record-v3.md §7 R5–R7) ─────────────────────

/** R7: each V3 row's cite, resolved to the cited row by (emitter, subject, seq) when the reader indexed it. */
async function resolveCites(chainId: number, rows: { id: string; citesRecord: string | null; citesSubject: string | null; citesSeq: bigint | null }[], checked: Set<string>) {
  const out = new Map<string, CiteResolution>();
  for (const r of rows) {
    if (!r.citesRecord || r.citesSubject === null || r.citesSeq === null) continue;
    const ok = checked.has(lc(r.citesRecord));
    const [entry] = ok
      ? await db
          .select()
          .from(recordEntries)
          .where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.subject, lc(r.citesSubject)), eq(recordEntries.seq, r.citesSeq), eq(recordEntries.emitter, lc(r.citesRecord))))
          .limit(1)
      : [];
    out.set(r.id, { checkedAtWrite: ok, entry: entry ?? null });
  }
  return out;
}

/** A signer member described for display (R5), with the web sign-in's passkey id for a P-256 WebAuthn key. */
function signerDescriber(verifiers: { verifier: string; keyType: string; keyLength: number }[]) {
  const byVerifier = new Map(verifiers.map((v) => [lc(v.verifier), v]));
  return (member: Hex): SignerMember => {
    const verifier = verifierOf(member);
    if (verifier === null) return { member, form: "address" };
    const v = byVerifier.get(verifier);
    const webId = v && lc(v.keyType) === lc(P256_WEBAUTHN_KEY_TYPE) ? webPublicKeyId(member) : null;
    return { member, form: "key", verifier, keyType: (v?.keyType as Hex) ?? null, ...(webId ? { webPublicKeyId: webId } : {}) };
  };
}

/** S256: the permission row of each approval or revocation on a page (its own, or read by id when not on the page). */
async function eventPermissionsOf(events: { permissionRowId: string }[], perms: { id: string }[]) {
  const have = new Map<string, Record<string, unknown>>(perms.map((p) => [p.id, p as Record<string, unknown>]));
  const missing = [...new Set(events.map((e) => e.permissionRowId))].filter((id) => !have.has(id));
  if (missing.length) for (const p of await db.select().from(externalPermissions).where(inArray(externalPermissions.id, missing))) have.set(p.id, p as Record<string, unknown>);
  return have;
}

/**
 * GET /read/:chainId/:id for a V3 key or set id: its signers (R5) and its entries, labelled (e) or (f) only (R6). S256:
 * with totals; paged on ?limit (src/api/read-page.ts), every page with the signers and the notes.
 */
async function readKeySubject(chain: EnabledChain, ref: Hex, asOfBlock: bigint, paging: ReadPaging | null, readTime: bigint | null = null) {
  const chainId = chain.chainId;
  let x: ReadParts;
  try {
    x = await readParts({ door: "key", chainId, subject: ref }, paging);
  } catch (e) {
    if (e instanceof ReadStopped) return readStoppedBody();
    throw e;
  }
  // A page of a very large record: its own entries, and the ones the signers are read from.
  const some = x.large && x.page ? or(inArray(recordEntries.id, x.page.rows.map((r) => r.id)), eq(recordEntries.kindName, "KEY_SET_CHANGED")) : undefined;
  const [records, signerRows, verifiers] = await Promise.all([
    db.select().from(recordEntries).where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.subject, ref), some)),
    db.select().from(subjectSigners).where(and(eq(subjectSigners.chainId, chainId), eq(subjectSigners.subject, ref))),
    db.select().from(recordVerifiers).where(eq(recordVerifiers.chainId, chainId)),
  ]);
  const signers = signersView(signerRows, records, signerDescriber(verifiers));
  const notes: string[] = [];
  if (!signers.displayable) {
    notes.push(`signers: ${signers.reason}`);
    if (signerRows.length > 0) return { status: 422 as const, body: { error: signers.reason, subject: ref, chainId } };
  }
  const cites = await resolveCites(chainId, x.large && x.page ? records.filter((r) => x.page!.rows.some((p) => p.id === r.id)) : records, checkedCiteEmitters(chain));
  // P4: a key or set subject's GRANT_SET has no account mandate to read: its terms are "not read", with the reason.
  const keyTerms = (rows: typeof records) => termsContextOf(chain, (publicClients as Record<string, PublicClient>)[chain.name]!, { number: asOfBlock, time: readTime }, rows, []);
  if (records.length === 0 && chain.nabla.NablaRecordV3) notes.push(await rangeNoteV3(chain, asOfBlock));
  if (x.totals === null) notes.push(noTotalsNote(x));
  if (x.page) {
    const onPage = new Set(x.page.rows.map((r) => r.id));
    const mine = records.filter((r) => onPage.has(r.id));
    const built = new Map(recordFacts(mine, null, cites, await keyTerms(mine)).map((f, i) => [`record_entries:${mine[i]!.id}`, f] as const));
    const facts = inPageOrder(x.page.rows, built);
    return { status: 200 as const, body: { ...partOf(x, `/read/${chainId}/${ref}`), subject: ref, subjectForm: "key-or-set" as const, chainId, asOfBlock, totals: x.totals, signers: signers.displayable ? signers : null, facts: withUtc(withOwnParties(chainId, facts, ref)), ...pageFields(x), notes } };
  }
  const facts = recordFacts(records, null, cites, await keyTerms(records)).sort((x, y) =>
    BigInt(x.cite.block) === BigInt(y.cite.block) ? x.cite.logIndex - y.cite.logIndex : BigInt(x.cite.block) < BigInt(y.cite.block) ? -1 : 1,
  );
  return { status: 200 as const, body: { subject: ref, subjectForm: "key-or-set" as const, chainId, asOfBlock, signers: signers.displayable ? signers : null, facts: withUtc(withOwnParties(chainId, facts, ref)), notes, totals: x.totals } };
}

/** Whether NablaRecordV3 is deployed at the read's block (S250 Path A: read from the chain, outside the build id). */
async function v3DeploymentAt(chain: EnabledChain, asOfBlock: bigint): Promise<RecordV3Deployment | undefined> {
  if (!chain.nabla.NablaRecordV3) return undefined;
  return recordV3Deployment((publicClients as Record<string, PublicClient>)[chain.name]!, chain.chainId, chain.nabla.NablaRecordV3, asOfBlock);
}

/** The R-S190-5 note for NablaRecordV3 when it holds no entry about a key or set id. */
async function rangeNoteV3(chain: EnabledChain, asOfBlock: bigint): Promise<string> {
  const v3 = recordSources({
    NablaRecord: chain.nabla.NablaRecord!,
    NablaRecordV2: null,
    v1From: null,
    v2From: null,
    to: asOfBlock,
    NablaRecordV3: chain.nabla.NablaRecordV3,
    v3From: recordV3Start(chain),
    v3Deployment: await v3DeploymentAt(chain, asOfBlock),
  }).filter((x) => x.name === "NablaRecordV3");
  return recordCoverageNotes([], v3)[0]!.replace("about this address", "about this id");
}

// P-GTM-4: a read served at a door, counted after the answer when it is a 200 the front tagged (src/api/callers.ts).
app.use("/read/:chainId/:address", async (c, next) => {
  await next();
  if (c.res.status === 200) countDoor("served", c.req.header(DOOR_HEADER), c.req.header(CLASS_HEADER));
});

app.get("/read/:chainId/:address", async (c) => {
  const chainId = Number(c.req.param("chainId"));
  const raw = c.req.param("address");
  const chain = enabledChains().find((x) => x.chainId === chainId);
  if (!chain) return c.json({ error: `chain ${c.req.param("chainId")} is not read here` }, 404);
  // R2: a 20-byte address, or a 32-byte V3 id. An address-form id (top 96 bits zero) is the address it pads.
  const param = subjectParam(raw);
  if (param === null) return c.json({ error: "not an address or a 32-byte subject id" }, 400);
  // S256: ?limit=1..200 pages the read, with ?cursor, ?group and ?permission (src/api/read-page.ts). No limit: the full
  // list, as before, with totals.
  const paging = parseReadPaging(c.req.queries() ?? {});
  if (paging !== null && "error" in paging) return c.json({ error: paging.error }, 400);
  if (param.form === "key-or-set") {
    const ref = param.id;
    if (!hasNabla(chain)) return c.json({ error: `chain ${chainId} carries no NablaZ record` }, 404);
    const indexedK = await indexedAt(c.req.url, chain);
    if (indexedK === null) return c.json({ error: "indexer has no checkpoint for this chain yet" }, 503);
    const k0 = await readKeySubject(chain, ref, BigInt(indexedK.number), paging, BigInt(indexedK.timestamp));
    // NablaZ's own subjects (src/api/own-subject.ts): the label beside `subject`, on a 200 only.
    const k = k0.status === 200 ? { ...k0, body: withOwnSubject(chainId, k0.body) } : k0;
    if (k.status !== 200 || !datedRequested(c.req.header(SERVE_HEADER))) return c.body(json(k.body), k.status, { "content-type": "application/json", ...("headers" in k ? k.headers : {}) });
    const whenK = servedAsOf([indexedK]);
    if (whenK === null) return c.json({ ready: false }, 503);
    return c.body(json(datedBody(k.body, whenK)), 200, { "content-type": "application/json", ...datedHeaders(whenK) });
  }
  const subject = getAddress(param.address);
  const a = lc(subject);
  const indexed = await indexedAt(c.req.url, chain);
  const asOfBlock = indexed === null ? null : BigInt(indexed.number);
  if (asOfBlock === null) return c.json({ error: "indexer has no checkpoint for this chain yet" }, 503);
  const client = (publicClients as Record<string, PublicClient>)[chain.name]!;
  const notes: string[] = [];

  // ERC-8004 (R-S191-16): the agentIds the subject has been the agentWallet or the owner of. Read first (S256): the
  // totals count one grounding fact per feedback about them, as the facts below hold one.
  const external = sourcesOn().has("external");
  const walletRows = external
    ? await db
        .selectDistinct({ agentId: agentWallets.agentId })
        .from(agentWallets)
        .where(and(eq(agentWallets.chainId, chainId), isNotNull(agentWallets.wallet), eq(agentWallets.wallet, a)))
    : [];
  const ownerRows = external
    ? await db
        .selectDistinct({ agentId: agentOwners.agentId })
        .from(agentOwners)
        .where(and(eq(agentOwners.chainId, chainId), isNotNull(agentOwners.owner), eq(agentOwners.owner, a)))
    : [];
  // R-S191-16: an agentId is the subject's when the subject has been its agentWallet or its owner.
  const agentIds = [...new Set([...walletRows, ...ownerRows].map((w) => w.agentId))];
  // Feedback rows exist only on a chain carrying the ERC-8004 registries; the null checks narrow the types.
  const registry = chain.external.IdentityRegistry;
  const transfersFromBlock = externalStart(chain, "IdentityRegistry");

  // S256: totals (SQL) and, on ?limit, the page's rows (src/api/read-page.ts). `full`: the subject-level blocks
  // (selfDealing, exposure, cShare, authorityEpoch, the source notes) are computed, on a no-limit read and on a first
  // page. A later page (`narrow`) reads only its own rows.
  let x: ReadParts;
  try {
    x = await readParts({ door: "address", chainId, subject: a, feedbackAgentIds: registry !== null && transfersFromBlock !== null ? agentIds : null }, paging);
  } catch (e) {
    if (e instanceof ReadStopped) {
      const s = readStoppedBody();
      return c.body(json(s.body), s.status, { "content-type": "application/json", ...s.headers });
    }
    throw e;
  }
  const page = x.page;
  const full = page === null || (x.paging !== null && x.paging.cursor === null);
  // A first page of a very large record reads its own rows only, as a later page does (`large`): a figure that needs every
  // row comes from the totals, or is said not to be computed.
  const large = x.large && page !== null;
  const narrow = !full || large;
  const sel = page ? idsByTable(page.rows) : null;
  // A later page's own rows of a table ("-" matches no id: a table with none on the page reads nothing).
  const within = (t: ReadTable, col: Parameters<typeof inArray>[0]) => (narrow ? inArray(col, sel!.get(t) ?? ["-"]) : undefined);
  /** The rows of a table that are on the page (every row when not paged). */
  const onPage = <R extends { id: string }>(t: ReadTable, rows: R[]): R[] => (sel ? rows.filter((r) => sel.get(t)?.includes(r.id)) : rows);

  // Indexed rows. A NablaZ account's own records are all read on every page: its label history is in them.
  const [acct0] = hasNabla(chain) && narrow ? await db.select().from(accounts).where(eq(accounts.id, `${chainId}-${a}`)) : [];
  const records = await db
    .select()
    .from(recordEntries)
    .where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.subject, a), acct0 ? undefined : within("record_entries", recordEntries.id)));
  // R5 (#381): NablaRecordV3 AuthorityEpochAdvanced about this address, if any (a V3 chain only).
  const epochRows = chain.nabla.NablaRecordV3 && full ? await db.select().from(authorityEpochs).where(and(eq(authorityEpochs.chainId, chainId), eq(authorityEpochs.subject, a))) : [];
  const vpay = await db.select().from(vaultPayments).where(and(eq(vaultPayments.chainId, chainId), eq(vaultPayments.account, a), full && acct0 ? undefined : within("vault_payments", vaultPayments.id)));
  const perms = await db
    .select()
    .from(externalPermissions)
    .where(and(eq(externalPermissions.chainId, chainId), or(eq(externalPermissions.subject, a), eq(externalPermissions.grantee, a)), within("external_permissions", externalPermissions.id)));
  // S251: approvals and revocations, each with its own log (a revocation of an approved permission is cited here).
  const permEvents = await db
    .select()
    .from(externalPermissionEvents)
    .where(
      and(
        eq(externalPermissionEvents.chainId, chainId),
        or(eq(externalPermissionEvents.subject, a), eq(externalPermissionEvents.grantee, a)),
        within("external_permission_events", externalPermissionEvents.id),
      ),
    );
  const pays = await db
    .select()
    .from(externalPayments)
    .where(and(eq(externalPayments.chainId, chainId), or(eq(externalPayments.payer, a), eq(externalPayments.payee, a)), within("external_payments", externalPayments.id)));
  const reds = await db
    .select()
    .from(externalRedemptions)
    .where(
      and(
        eq(externalRedemptions.chainId, chainId),
        or(eq(externalRedemptions.rootDelegator, a), eq(externalRedemptions.delegator, a), eq(externalRedemptions.delegate, a)),
        within("external_redemptions", externalRedemptions.id),
      ),
    );
  const credit = await db.select().from(creditLineEvents).where(and(eq(creditLineEvents.chainId, chainId), eq(creditLineEvents.party, a), within("credit_line_events", creditLineEvents.id)));
  const rails = await db.select().from(railSettlements).where(and(eq(railSettlements.chainId, chainId), eq(railSettlements.authorizer, a), within("rail_settlements", railSettlements.id)));
  const payPermIds = [...new Set(pays.map((p) => `${chainId}-${p.source === "spm" ? "spm" : "dm"}-${lc(p.permissionId ?? "0x")}`))];
  const payPerms = payPermIds.length ? await db.select().from(externalPermissions).where(inArray(externalPermissions.id, payPermIds)) : [];
  const permById = new Map(payPerms.map((p) => [p.id, p]));

  // NablaZ account: label, self-dealing, exposure (Arbitrum only, R-S189-1).
  let nabla: NablaLabel | null = null;
  let nablaAt: ((r: Record<string, unknown>) => NablaLabel) | null = null;
  let selfDealingOut: unknown = null;
  let exposureOut: unknown = null;
  const [acct] = hasNabla(chain) ? await db.select().from(accounts).where(eq(accounts.id, `${chainId}-${a}`)) : [];
  if (hasNabla(chain) && acct) {
    const implementations = await implementationsOf(chainId, a);
    const deps = await client
      .readContract({ address: subject, abi: NablaAccountV3_1Abi, functionName: "dependencies", blockNumber: asOfBlock })
      .catch(dependenciesUnread(`${chain.name} ${subject}`));
    const mandate = deps ? (deps[0] as Address) : null;
    const canonicalMandateCodeHashes = await canonicalMandateHashes(client, chain, asOfBlock);
    const mandateCodeHash = mandate ? await codeHash(client, mandate, asOfBlock) : null;
    nabla = nablaLabel({ implementations, mandateCodeHash, canonicalMandateCodeHashes });
    if (nabla.shape === "c" && full) notes.push(`NablaZ label for ${subject}: ${nabla.label} (${nabla.reason})`);
    // S251: each own entry and vault payment takes the label as it stood at its own log (nablaLabelAt), not this one.
    // S256: on a later page, only the page's own rows are labelled (each label is read at its own row).
    nablaAt = await labelHistoryOf(client, chain, a, records, canonicalMandateCodeHashes, [...(narrow ? onPage("record_entries", records) : records).filter((r) => lc(r.writer) === lc(r.subject)), ...(large ? onPage("vault_payments", vpay) : vpay)]);

    // S256: the subject-level blocks, on a no-limit read and a first page only.
    if (full) {
      // Payments from the account: vault settlements (one per authorization, R-D2B-6) and its own PAY entries.
      const payments: Payment[] = [
        ...vpay
          .filter((p) => p.payee !== null && p.value !== null)
          .map((p) => ({ payee: p.payee as Address, token: p.token as Address, value: p.value as bigint, block: p.blockNumber, cite: { chainId, block: String(p.blockNumber), tx: p.txHash, logIndex: p.logIndex } })),
        ...records
          .filter((r) => r.kindName === "PAY" && lc(r.writer) === a)
          .map((r) => ({ payee: r.counterparty as Address, token: r.asset as Address, value: r.amount, block: r.blockNumber, cite: { chainId, block: String(r.blockNumber), tx: r.txHash, logIndex: r.logIndex } })),
      ];
      const payees = [...new Set(payments.map((p) => lc(p.payee)))];
      const payeeAccounts = payees.length
        ? await db.select().from(accounts).where(inArray(accounts.id, payees.map((p) => `${chainId}-${p}`)))
        : [];
      const payeeControllers = new Map<string, ControllerInput>();
      for (const pa of payeeAccounts) {
        const impls = await implementationsOf(chainId, lc(pa.account));
        const ok = canonicalLineage({ implementations: impls }).ok;
        payeeControllers.set(lc(pa.account), await controllerInput(chainId, lc(pa.account), ok));
      }
      const withRecord = payees.length
        ? await db
            .selectDistinct({ subject: recordEntries.subject })
            .from(recordEntries)
            .where(and(eq(recordEntries.chainId, chainId), inArray(recordEntries.subject, payees)))
        : [];
      const sd = selfDealing({
        subject,
        subjectController: await controllerInput(chainId, a, nabla.canonicalImpl),
        payments,
        payeeControllers,
        payeesWithRecord: new Set(withRecord.map((r) => lc(r.subject))),
      });
      selfDealingOut = sd.result;
      notes.push(...sd.notes);

      // Exposure: per grant and token, its used, status and remaining as of the read block (S261,
      // src/api/permission-exposure.ts) + vault balance; only on a canonical CAM (V4 or V5, ABI-identical, so the V4 ABI
      // reads both).
      const canonicalMandate = isCanonicalMandate(mandateCodeHash, canonicalMandateCodeHashes);
      const gs = await db.select().from(grants).where(and(eq(grants.chainId, chainId), eq(grants.subject, a)));
      const vs = await db.select().from(vaults).where(and(eq(vaults.chainId, chainId), eq(vaults.account, a)));
      const eg: ExposureGrant[] = [];
      if (canonicalMandate) {
        for (const g of gs) {
          const grant = await client.readContract({
            address: mandate!,
            abi: ConsumerAIMandateV4Abi,
            functionName: "grantOf",
            args: [subject, g.grantId],
            blockNumber: asOfBlock,
          });
          const vault = vs.find((v) => v.granteeKey !== null && lc(v.granteeKey) === lc(g.granteeKey));
          const tokens = [...new Set(grant.allowances.map((x) => lc(x.allowance.tokenAddress)))];
          for (const token of tokens) {
            const balance = vault
              ? await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [vault.vault], blockNumber: asOfBlock })
              : null;
            eg.push({
              grantId: g.grantId,
              token: getAddress(token),
              facts: nablaGrantExposure({
                chainId,
                account: subject,
                grantId: g.grantId,
                setBy: { chainId, block: String(g.blockNumber), tx: g.txHash, logIndex: g.logIndex },
                token: getAddress(token),
                grant,
                from: {
                  contract: getAddress(mandate!),
                  read: `grantOf(${subject}, ${g.grantId})`,
                  block: asOfBlock.toString(),
                  reproduce: `cast call --rpc-url ${RPC_VAR[chainId] ?? '"$RPC_URL"'} --block ${asOfBlock} ${getAddress(mandate!)} "grantOf(address,bytes32)" ${subject} ${g.grantId}`,
                },
                records,
                asOf: { block: asOfBlock, time: BigInt(indexed!.timestamp) },
              }),
              vault: vault ? getAddress(vault.vault) : null,
              vaultBalance: balance,
            });
          }
        }
      }
      const ex = exposure(canonicalMandate, eg, asOfBlock);
      exposureOut = ex.result;
      notes.push(...ex.notes);
    }
  } else if (hasNabla(chain) && full) {
    notes.push(`self-dealing and exposure: ${subject} is not a NablaZ account on chain ${chainId}`);
  }

  // ERC-8004 feedback grounding (R-D2B-2, R-S191-11, R-S191-16): when the subject has been the agentWallet or the
  // owner of an indexed agentId. A feedback is grounded by any ERC-20 Transfer from the rater to the address bound at the
  // transfer's block: getAgentWallet there, else ownerOf there. The rater's transfers are read by eth_getLogs (topic1 = rater, any token) from the
  // Identity Registry's start (no agentWallet exists before it) to the feedback block; a settlement from one of
  // the rater's own grantee vaults counts as from the rater. A transfer that is an indexed payment fact keeps its
  // label; any other is (c), "direct transfer, no permission object".
  // The agentIds (R-S191-16) were read above, before the totals.
  const fbs = agentIds.length
    ? await db.select().from(feedbacks).where(and(eq(feedbacks.chainId, chainId), inArray(feedbacks.agentId, agentIds), within("feedbacks", feedbacks.id)))
    : [];
  const groundingFacts: Fact[] = [];
  // S256: the feedbacks whose grounding facts are built: every one, or a page's own (by id, beside groundingFacts).
  const fbsBuilt = onPage("feedbacks", fbs);
  const groundingIds: string[] = [];
  if (fbsBuilt.length && registry !== null && transfersFromBlock !== null) {
    const grounding = groundingOf(chain);
    const nablaOn = hasNabla(chain) && sourcesOn().has("nabla");
    const controllerOf = async (who: Hex, block: bigint) => {
      if (!hasNabla(chain)) return null;
      const [isAccount] = await db.select().from(accounts).where(eq(accounts.id, `${chainId}-${who}`));
      if (!isAccount) return null;
      const ok = canonicalLineage({ implementations: await implementationsOf(chainId, who) }).ok;
      return controllerAt(getAddress(who), block, await controllerInput(chainId, who, ok));
    };
    // Per rater: its transfers up to its latest feedback here, and its indexed payment facts (with labels).
    const raters = new Map<string, Promise<{ transfers: RaterTransfer[]; labelled: LabelledPayment[] } | { error: string }>>();
    const raterData = (rater: Hex, upTo: bigint) => {
      if (!raters.has(rater))
        raters.set(
          rater,
          (async () => {
            try {
              const transfers = await transfersFrom(grounding, chainId, getAddress(rater), BigInt(transfersFromBlock), upTo);
              const labelled: LabelledPayment[] = [];
              if (nablaOn) {
                const vout = await db.select().from(vaultPayments).where(and(eq(vaultPayments.chainId, chainId), eq(vaultPayments.account, rater)));
                // S251 B2: each payment with the rater's label at its own log, as on the rater's own page.
                const label = vout.length ? await labelsAtRows(client, chain as never, rater, asOfBlock, vout) : null;
                for (const v of vout) {
                  if (v.payee === null || v.value === null || v.transferLogIndex === null || v.blockNumber > upTo) continue;
                  const [fact] = vaultPaymentFacts([v], label);
                  labelled.push({ fact: fact!, tx: v.txHash, transferLogIndex: v.transferLogIndex });
                  // The vault's Transfer is sent by the vault; it is the rater's payment (the payer is the account).
                  transfers.push({ chainId, token: getAddress(v.token), from: getAddress(rater), to: getAddress(v.payee), amount: v.value, block: v.blockNumber, tx: v.txHash, logIndex: v.transferLogIndex });
                }
              }
              const out = await db.select().from(externalPayments).where(and(eq(externalPayments.chainId, chainId), eq(externalPayments.payer, rater)));
              const facts = paymentFacts(out, permById);
              out.forEach((p, i) => {
                const t = paymentTransferOf(p, transfers);
                if (t) labelled.push({ fact: facts[i]!, tx: p.txHash, transferLogIndex: t.logIndex });
              });
              return { transfers, labelled };
            } catch (e) {
              return readFailed(`grounding: rater ${rater} transfers on ${chain.name}`, e);
            }
          })(),
        );
      return raters.get(rater)!;
    };
    const blockTimes = new Map<bigint, Promise<bigint>>();
    const lastFeedback = new Map<string, bigint>();
    for (const f of fbsBuilt) {
      const r = lc(f.client);
      if ((lastFeedback.get(r) ?? 0n) < f.blockNumber) lastFeedback.set(r, f.blockNumber);
    }
    for (const f of fbsBuilt) {
      const rater = lc(f.client);
      const data = await raterData(rater, lastFeedback.get(rater)!);
      let payments: ReturnType<typeof groundingTransfers> | { error: string };
      if ("error" in data) payments = data;
      else {
        try {
          const prior = data.transfers.filter((t) => t.block <= f.blockNumber);
          // R-S214-5: the mint block skips the ownerOf calls that can only revert (src/api/grounding-rpc.ts bindingAt).
          const { bound: candidates, mintBlock } = await boundHistoryAndMint(grounding, registry, f.agentId, BigInt(transfersFromBlock), f.blockNumber);
          const found = groundingTransfers(prior, await bindingsAtTransferBlocks(grounding, registry, f.agentId, prior, candidates, mintBlock), data.labelled, paymentTokensOf(chain.usdc));
          // S251 B6: a direct transfer's citation carries its block's time, like every indexed one.
          payments = { ...found, payments: await withPaymentTimes(grounding, found.payments, blockTimes) };
        } catch (e) {
          payments = readFailed(`grounding: identity ${f.agentId} bindings on ${chain.name}`, e);
        }
      }
      const walletAtFeedback = await walletAt(grounding, registry, f.agentId, f.blockNumber).catch((e) => readFailed(`grounding: identity ${f.agentId} wallet at ${f.blockNumber} on ${chain.name}`, e));
      groundingIds.push(f.id);
      groundingFacts.push(
        groundingFact({
          subject,
          feedback: f,
          payments,
          transfersRange: { from: transfersFromBlock, to: f.blockNumber },
          walletAtFeedback,
          raterController: await controllerOf(rater, f.blockNumber),
          subjectController: await controllerOf(a, f.blockNumber),
        }),
      );
    }
    notes.push(FEEDBACK_URI_NOT_READ, NATIVE_NOT_READ);
    for (const g of groundingFacts) {
      const t = g.terms as { grounding: string; reason?: string };
      if (t.grounding !== "grounded") notes.push(`${GROUNDING_SOURCE} at block ${g.cite.block} tx ${g.cite.tx} log ${g.cite.logIndex}: ${t.grounding}${t.reason ? ` (${t.reason})` : ""}`);
    }
  }

  // P4 (S257): the terms of the grants and delegations this answer builds, in force at the read block (src/api/permission-terms.ts).
  const termsCtx = await termsContextOf(
    chain,
    client,
    { number: asOfBlock, time: BigInt(indexed!.timestamp) },
    page ? onPage("record_entries", records) : records,
    page ? onPage("external_permissions", perms) : perms,
  );
  let facts: Fact[];
  if (page) {
    // S256: the page's facts, by the same builders as the full list, keyed by their row and put in the walk's order.
    const built = new Map<string, Fact>();
    const put = (t: ReadTable, rows: { id: string }[], fs: Fact[]) => {
      if (fs.length !== rows.length) throw new Error(`${t}: ${fs.length} facts from ${rows.length} rows`);
      rows.forEach((r, i) => built.set(`${t}:${r.id}`, fs[i]!));
    };
    const pr = onPage("record_entries", records);
    put("record_entries", pr, recordFacts(pr, nablaAt ?? nabla, hasNabla(chain) ? await resolveCites(chainId, pr, checkedCiteEmitters(chain)) : new Map(), termsCtx));
    const pv = onPage("vault_payments", vpay);
    put("vault_payments", pv, vaultPaymentFacts(pv, nablaAt ?? nabla));
    const pp = onPage("external_permissions", perms);
    put("external_permissions", pp, permissionFacts(pp, termsCtx));
    const pe = onPage("external_permission_events", permEvents);
    put("external_permission_events", pe, permissionEventFacts(pe, await eventPermissionsOf(pe, perms), termsCtx));
    const py = onPage("external_payments", pays);
    put("external_payments", py, paymentFacts(py, permById));
    const pd = onPage("external_redemptions", reds);
    put("external_redemptions", pd, redemptionFacts(pd));
    const pc = onPage("credit_line_events", credit);
    put("credit_line_events", pc, creditLineFacts(pc));
    const pl = onPage("rail_settlements", rails);
    put("rail_settlements", pl, railFacts(pl));
    put("feedbacks", groundingIds.map((id) => ({ id })), groundingFacts);
    facts = inPageOrder(page.rows, built);
  } else {
    facts = [
      ...recordFacts(records, nablaAt ?? nabla, hasNabla(chain) ? await resolveCites(chainId, records, checkedCiteEmitters(chain)) : new Map(), termsCtx),
      ...vaultPaymentFacts(vpay, nablaAt ?? nabla),
      ...permissionFacts(perms, termsCtx),
      ...permissionEventFacts(permEvents, new Map(perms.map((p) => [p.id, p])), termsCtx),
      ...paymentFacts(pays, permById),
      ...redemptionFacts(reds),
      ...creditLineFacts(credit),
      ...railFacts(rails),
      ...groundingFacts,
    ].sort((x, y) => (BigInt(x.cite.block) === BigInt(y.cite.block) ? x.cite.logIndex - y.cite.logIndex : BigInt(x.cite.block) < BigInt(y.cite.block) ? -1 : 1));
  }

  const range = (from: number | null) => ({ from, to: asOfBlock });
  // S240: the record sources are noted one per source (./record-coverage), so the merged "record" note below is
  // suppressed and the per-source notes take its place, first among the NablaZ notes.
  const nablaIndexed = hasNabla(chain) && sourcesOn().has("nabla");
  const emitters = large && full && !acct0 ? await db.selectDistinct({ emitter: recordEntries.emitter }).from(recordEntries).where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.subject, a))) : records;
  // Read only when a V3 note can be written: the subject has no V3 entry (one eth_getCode, cached per bound).
  const v3Deployment = full && nablaIndexed && chain.nabla.NablaRecordV3 && !emitters.some((r) => lc(r.emitter) === lc(chain.nabla.NablaRecordV3!)) ? await v3DeploymentAt(chain, asOfBlock) : undefined;
  const recordNotes = nablaIndexed && full
    ? recordCoverageNotes(
        emitters,
        recordSources({
          NablaRecord: chain.nabla.NablaRecord!,
          NablaRecordV2: chain.nabla.NablaRecordV2,
          v1From: nablaStart(chain),
          v2From: recordV2Start(chain),
          to: asOfBlock,
          NablaRecordV3: chain.nabla.NablaRecordV3,
          v3From: recordV3Start(chain),
          v3Deployment: v3Deployment,
        }),
      )
    : [];
  // Facts by source: from the rows read, or, when only a page's were, from the totals.
  const heldBy = (n: number, ...sources: string[]) => (large ? sources.reduce((sum, k) => sum + (x.totals?.bySource[k] ?? 0), 0) : n);
  notes.push(
    ...recordNotes,
    ...(!full ? [] : large && x.totals === null ? [READ_SOURCES_NOT_CHECKED] : emptySourceNotes({
      chainId,
      hasNabla: hasNabla(chain),
      indexed: sourcesOn(),
      lenders: chain.external.creditLineLenders.length,
      absent: new Set(
        (
          [
            ["spm", "SpendPermissionManager"],
            ["dm", "DelegationManager"],
            ["agent_wallet", "IdentityRegistry"],
            ["feedback", "ReputationRegistry"],
            ["rail", "Eip3009Rail"],
          ] as const
        )
          .filter(([, source]) => !hasExternal(chain, source))
          .map(([key]) => key),
      ),
      counts: {
        record: nablaIndexed ? 1 : heldBy(records.length, "nablaz:record"), // per source in recordNotes
        vault_payment: heldBy(vpay.length, "nablaz:vault_payment"),
        spm: heldBy(perms.filter((p) => p.source === "spm").length + pays.filter((p) => p.source === "spm").length, "coinbase:spend_permission", "coinbase:spend_permission_payment"),
        dm: heldBy(reds.length, "metamask:redemption"),
        credit: heldBy(credit.length, "agent_credit_lines"),
        agent_wallet: agentIds.length,
        feedback: heldBy(fbs.length, "erc8004:feedback_grounding"),
        rail: heldBy(rails.length, "eip3009:authorized_transfer"),
      },
      ranges: {
        record: range(nablaStart(chain)),
        vault_payment: range(nablaStart(chain)),
        spm: range(externalStart(chain, "SpendPermissionManager")),
        dm: range(externalStart(chain, "DelegationManager")),
        credit: range(externalStart(chain, "creditLineLenders")),
        agent_wallet: range(externalStart(chain, "IdentityRegistry")),
        feedback: range(externalStart(chain, "ReputationRegistry")),
        rail: range(externalStart(chain, "Eip3009Rail")),
      },
    })),
    ...notDeterminableNotes(facts),
  );
  if (x.totals === null) notes.push(noTotalsNote(x));
  if (large && full) notes.push(READ_C_SHARE_NOT_COMPUTED);

  // R-S190-3: per token, the payment facts in this read labelled (c), over all payment facts.
  // A first page's cShare is the whole read's: every payment fact, built for it (each later page carries none).
  const cShareOut = full && !large ? { chainId, asOfBlock: asOfBlock.toString(), byToken: cShare(page ? [...vaultPaymentFacts(vpay, nablaAt ?? nabla), ...paymentFacts(pays, permById)] : facts) } : null;
  const epochOut = full ? authorityEpochView(epochRows) : null;
  const subjectLevel = { selfDealing: selfDealingOut, exposure: exposureOut, cShare: cShareOut, ...(epochOut ? { authorityEpoch: epochOut } : {}) };
  // No limit: today's answer, unchanged, with totals last. A page: totals first, then its facts, next and groups, the
  // subject-level blocks on a first page only, and the notes (the page's own on a later page).
  // NablaZ's own subjects (src/api/own-subject.ts): the label beside `subject`, and on a fact that names one as another
  // party; any other answer unchanged.
  const served = withUtc(withOwnParties(chainId, facts, subject));
  const out0 = page
    ? { ...partOf(x, `/read/${chainId}/${subject}`), subject, chainId, asOfBlock, totals: x.totals, facts: served, ...pageFields(x), ...(full ? subjectLevel : {}), notes }
    : { subject, chainId, asOfBlock, facts: served, ...subjectLevel, notes, totals: x.totals };
  const out = withOwnSubject(chainId, out0);
  if (datedRequested(c.req.header(SERVE_HEADER))) {
    // R-S245-1: dated by the indexed block this whole read was taken at (asOfBlock's own timestamp), never the clock.
    const when = servedAsOf([indexed!]);
    if (when === null) return c.json({ ready: false }, 503);
    return c.body(json(datedBody(out, when)), 200, { "content-type": "application/json", ...datedHeaders(when) });
  }
  return c.body(json(out), 200, {
    "content-type": "application/json",
  });
});

// S261: SAVED READ v0 (src/api/saved-read.ts): POST /saved-read freezes one read from this app's own GET /read answers
// (full, dated, per network); GET /saved-read/<id> serves the frozen bytes. Off unless NABLAZ_SAVED_READ=on.
const savedReadLimit = savedReadLimiter();
const savedReadPlace = savedReadPlaces();
/** The UTC day whose "no room left" alert was sent. */
let dayFullTold = "";
// Its own write connection, opened by the first save only; null when none is set.
const savedReads = savedReadStore();
// the storage size, read hourly on the hosted reader (Postgres only), served on /metrics/reader, sent to Sentry once a UTC day.
let savedReadStorage: SavedReadStorage | null = null;
if (process.env.DATABASE_URL) {
  let reportedDay = "";
  const readStorage = async () => {
    if (!savedReadEnabled()) return; // off: the table may not be there, and nothing asks the database for it
    try {
      savedReadStorage = await readSavedReadStorage(rowsOf);
      const day = savedReadStorage.at.slice(0, 10);
      if (!("missing" in savedReadStorage) && day !== reportedDay) {
        reportedDay = day;
        await reportSavedReadStorage(savedReadStorage);
      }
    } catch {
      // A failed size read leaves the last one; it never touches serving.
    }
  };
  setTimeout(readStorage, 60_000).unref();
  setInterval(readStorage, 3_600_000).unref();
}
app.post(
  "/saved-read",
  async (c, next) => {
    if (!savedReadEnabled()) return c.json({ ready: false }, 503);
    const wait = savedReadLimit.take(c.req.header(CLIENT_IP_HEADER) || NO_CLIENT_IP, Date.now());
    if (wait !== null) return c.json({ error: SAVED_READ_RATE_LIMITED }, 429, { "retry-after": String(wait) });
    await next();
  },
  bodyLimit({ maxSize: SAVED_READ_MAX_BODY, onError: (c) => c.json({ error: SAVED_READ_BODY_TOO_LARGE }, 413) }),
  async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "the body must be JSON" }, 400);
  }
  const q = parseSavedReadRequest(raw);
  if ("error" in q) return c.json({ error: q.error }, 400);
  const param = subjectParam(q.subject);
  if (param === null) return c.json({ error: "not an address or a 32-byte subject id" }, 400);
  const subject = param.form === "key-or-set" ? lc(param.id) : lc(param.address);
  // One entry: its own network only. Checked before any read, as is the write connection.
  const chains = networksToRead(q, enabledChains().filter((ch) => (param.form === "key-or-set" ? hasNabla(ch) : true)));
  if (chains.length === 0) return c.json({ error: NETWORK_NOT_READ }, 404);
  if (savedReads === null) return c.json({ error: WRITE_NOT_SET_UP }, 503);
  // Taken once the request is known to be good, so a slow or a bad one holds no place.
  const giveBack = savedReadPlace.take();
  if (giveBack === null) return c.json({ error: SAVED_READ_BUSY }, 429, { "retry-after": String(SAVED_READ_BUSY_RETRY_SECONDS) });
  try {
  // GET /read below loads the subject's whole record. Its size is counted first, under a time limit, so a record of
  // hundreds of thousands of facts is refused before it is loaded.
  let held = 0;
  for (const ch of chains) {
    const { totals } = await readExtras(param.form === "key-or-set" ? { door: "key", chainId: ch.chainId, subject } : { door: "address", chainId: ch.chainId, subject, feedbackAgentIds: null }, null);
    held += totals === null ? Infinity : totals.facts;
    if (held > SAVED_READ_MAX_FACTS) return c.json({ error: SAVED_READ_RECORD_TOO_LARGE }, 413);
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  let part = false;
  const networks: NetworkRead[] = await Promise.all(
    chains.map(async (ch): Promise<NetworkRead> => {
      const r = await app.request(new URL(`/read/${ch.chainId}/${subject}`, c.req.url).toString(), { headers: { [SERVE_HEADER]: SERVE_DATED } });
      const text = await r.text();
      if (r.status !== 200) return { chainId: ch.chainId, name: ch.name, ok: false, reason: `GET /read answered ${r.status}: ${text.slice(0, 300)}` };
      const b = JSON.parse(text) as { partial?: boolean; asOf?: string; asOfBlock: string; facts: Fact[]; exposure?: unknown; notes?: string[]; signers?: unknown; authorityEpoch?: unknown; ownSubject?: unknown };
      // A page is not the record (src/api/read-page.ts partFields): nothing is ever saved from one.
      if (b.partial === true) part = true;
      const time = typeof b.asOf === "string" ? epochOfUtc(b.asOf) : null;
      if (time === null) return { chainId: ch.chainId, name: ch.name, ok: false, reason: "GET /read gave no checkpoint time" };
      return { chainId: ch.chainId, name: ch.name, ok: true, checkpoint: { block: String(b.asOfBlock), time: time.toString() }, body: { facts: b.facts, exposure: b.exposure, notes: b.notes, signers: b.signers, authorityEpoch: b.authorityEpoch, ownSubject: b.ownSubject } };
    }),
  );
  if (part) return c.json({ error: SAVED_READ_RECORD_TOO_LARGE }, 413);
  const writerLast = async (chainId: number, record: string, writer: string) => {
    const [r] = await db
      .select()
      .from(recordEntries)
      .where(and(eq(recordEntries.chainId, chainId), eq(recordEntries.emitter, record as Hex), eq(recordEntries.writer, writer as Hex)))
      .orderBy(desc(recordEntries.blockNumber), desc(recordEntries.logIndex))
      .limit(1);
    if (!r) return null;
    return { cite: { chainId, block: String(r.blockNumber), time: String(r.blockTimestamp), tx: r.txHash, logIndex: r.logIndex }, seq: String(r.seq), subject: lc(r.subject) };
  };
  const built = await buildSavedRead({ request: { ...q, subject }, now, networks, writerLast });
  if ("error" in built) return c.json({ error: built.error }, built.status);
  const bytes = jcs(built.doc);
  if (Buffer.byteLength(bytes, "utf8") > SAVED_READ_MAX_BYTES) return c.json({ error: SAVED_READ_TOO_LARGE }, 413);
  const id = savedReadId(bytes);
  try {
    if ((await savedReads.save(id, bytes, c.req.header(CLIENT_IP_HEADER) || NO_CLIENT_IP)) !== bytes) return c.json({ error: "saved read: the stored bytes differ from the frozen bytes" }, 500);
  } catch (e) {
    if (isMissingRelation(e)) return c.json({ error: STORAGE_MISSING }, 503);
    if (e instanceof SavedReadRoleError) {
      console.error(`saved read refused: ${e.message}`);
      return c.json({ error: WRITE_NOT_SET_UP }, 503);
    }
    if (e instanceof SavedReadDayFullError) {
      const nowMs = Date.now();
      const day = new Date(nowMs).toISOString().slice(0, 10);
      if (dayFullTold !== day) {
        dayFullTold = day;
        // Not awaited: the answer does not wait for Sentry. One that was not taken is tried again at the next refusal.
        void reportSavedReadDayFull(day).then((sent) => {
          if (!sent) dayFullTold = "";
        });
      }
      return c.json({ error: SAVED_READ_DAY_FULL }, 429, { "retry-after": String(secondsToNextUtcDay(nowMs)) });
    }
    if (e instanceof SavedReadShareFullError) return c.json({ error: SAVED_READ_SHARE_FULL }, 429, { "retry-after": String(secondsToNextUtcDay(Date.now())) });
    // A driver's message can name the database's address: only its code goes to the log.
    console.error(`saved read: the write failed (${String((e as { code?: unknown } | null)?.code ?? "no code")})`);
    return c.json({ error: SAVE_FAILED }, 503);
  }
  return c.json({ id, url: `${SAVED_READ_URL}${id}` }, 201);
  } finally {
    giveBack();
  }
  },
);

app.get("/saved-read/:id", async (c) => {
  if (!savedReadEnabled()) return c.json({ ready: false }, 503);
  const id = c.req.param("id");
  if (!SAVED_READ_ID.test(id)) return c.json({ error: "not a saved read id (64 lowercase hex)" }, 400);
  let rows: { body: string }[];
  try {
    rows = (await db.execute(sql`select body from public.nablaz_saved_reads where id = ${id}`)).rows as { body: string }[];
  } catch (e) {
    if (isMissingRelation(e)) return c.json({ error: STORAGE_MISSING }, 503);
    throw e;
  }
  if (!rows[0]) return c.json({ error: "no saved read with this id" }, 404);
  // Content-addressed: the bytes served hash to the id, or nothing is served.
  if (savedReadId(rows[0].body) !== id) return c.json({ error: "saved read: the stored bytes do not hash to the id" }, 500);
  return c.body(rows[0].body, 200, { "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" });
});

export default app;
