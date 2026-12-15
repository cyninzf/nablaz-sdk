// GET /search, the route (S255 round 2): the handler and every adapter it reads through, built from what it is given.
// The reader mounts it with Ponder's database and provider clients (src/api/index.ts); the tests mount it over PGlite
// with a counting fake provider (test/unit/search-route*.test.ts); scripts/search-preflight.ts mounts it over the
// replacement database, read only. One code path for all three. Here, beside src/api/search.ts: src/api/** is outside
// Ponder's build id (scripts/bid.mjs).
//
// One budget per request, from admission: the flag and the query are checked (no await); then a slot is taken (at most
// SEARCH_MAX_CONCURRENT at once; one more is refused "busy", never queued) and the deadline (SEARCH_DEADLINE_MS) starts.
// Everything awaited after that runs under it: the checkpoint read (Ponder's /status, aborted at the deadline), the
// search statements, and every enrichment read. Each database read, the enrichment's included, runs in its own
// transaction on one connection under SET LOCAL statement_timeout = min(SEARCH_TIMEOUT_MS, time left) (statementMs);
// each provider read is counted against SEARCH_PROVIDER_CALLS and stops being waited for at the deadline. A statement
// stopped by its limit, or the search past its deadline, is a marked 503 (SEARCH_TIMEOUT_HEADER: timeout or deadline),
// never a 200 with missing data. The slot is released when the work has stopped (its promise settled), not when the
// answer is sent: a statement still running at the deadline holds its slot until Postgres cancels it, which its limit
// makes no later than the deadline. A provider read past the deadline is abandoned (no longer awaited), not aborted:
// viem's getCode takes no signal; it holds no database connection, and ends at the transport's own timeout.
//
// The other 503s carry the same header (SEARCH_UNAVAILABLE): "off" (NABLAZ_SEARCH is not on here) and "not-ready" (no
// checkpoint for a searched chain, or no served schema), each with {"ready":false}.

import type { Context } from "hono";
import { and, eq, inArray, or, sql, type ReadonlyDrizzle } from "ponder";
import type { Address, Hex } from "viem";
import type * as Schema from "../../ponder.schema.ts";
import { hasNabla, type EnabledChain } from "../chains.ts";
import type { IndexedBlock } from "./head.ts";
import { accountHistory, canonicalMandateHashes, codeHash, type CodeReader } from "./label-history.ts";
import type { CiteResolution } from "./read.ts";
import {
  LabelBudgetError,
  SEARCH_DEADLINE_MS,
  SEARCH_PROVIDER_CALLS,
  SEARCH_REFUSALS,
  SEARCH_TIMEOUT_HEADER,
  SEARCH_TIMEOUT_MS,
  SearchDeadlineError,
  enrichSearch,
  parseSearch,
  refusalOf,
  runSearch,
  searchGate,
  statementMs,
  timeoutSql,
  withDeadline,
  type EnrichPrims,
  type SearchQuery,
  type SearchRefusal,
  type SearchTable,
  type SearchTx,
  type SearchUnavailable,
} from "./search.ts";

type Row = Record<string, any>;

/** What the route reads with: Ponder's read-only handle, or a transaction on it (select and raw statements only). */
export type SearchReads = Pick<ReadonlyDrizzle<typeof Schema>, "select" | "execute">;

/** The tables the route reads, from the reader's own ponder:schema (Ponder qualifies them for the served schema). */
export type SearchTables = Pick<
  typeof Schema,
  "accounts" | "implementationHistory" | "recordEntries" | "subjectSigners" | "externalPermissions" | "vaultPayments" | "externalPayments" | "railSettlements" | "externalRedemptions"
>;

export type SearchRouteDeps = {
  /** NABLAZ_SEARCH is "on" (src/api/search.ts searchEnabled). */
  enabled: () => boolean;
  /** The chains served (src/chains.ts enabledChains). */
  chains: () => EnabledChain[];
  /** The served schema's name; undefined: none (not ready). */
  schema: () => string | undefined;
  /** Ponder's /status: each chain's indexed block, by chain name; null when it fails. Must stop at `signal`. */
  status: (origin: string, signal: AbortSignal) => Promise<Record<string, IndexedBlock> | null>;
  /** One transaction (BEGIN, then COMMIT, or ROLLBACK when it throws) on one connection of the read-only pool. */
  transaction: <T>(fn: (tx: SearchReads) => Promise<T>) => Promise<T>;
  tables: SearchTables;
  /** The provider client of a chain (Ponder's publicClients): only getCode is read, for NablaZ labels. */
  client: (chain: EnabledChain) => CodeReader;
  /** The defaults are the reader's: searchGate(), SEARCH_DEADLINE_MS, SEARCH_TIMEOUT_MS, SEARCH_PROVIDER_CALLS. */
  gate?: ReturnType<typeof searchGate>;
  deadlineMs?: number;
  timeoutMs?: number;
  budget?: number;
};

const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
const lc = (a: unknown) => String(a).toLowerCase() as Hex;

/** The emitters whose cites the record existence-checked at write (R7): NablaRecordV2 and NablaRecordV3. */
export function checkedCiteEmitters(chain: EnabledChain): Set<string> {
  return new Set([chain.nabla.NablaRecordV2, chain.nabla.NablaRecordV3].filter((x): x is Address => !!x).map(lc));
}

/**
 * R7 for a search (S255): GET /read's cite resolution (src/api/index.ts resolveCites) for `rows`, in one query per
 * chain instead of one per row. Each cited (emitter, subject, seq) of a checked emitter is read together; any other
 * cite is unchecked, as there.
 */
export async function resolveCitesBatched(r: SearchReads, t: Pick<SearchTables, "recordEntries">, chainId: number, rows: Row[], checked: Set<string>) {
  const out = new Map<string, CiteResolution>();
  const wanted = rows.filter((x) => x.citesRecord && x.citesSubject !== null && x.citesSeq !== null);
  const okRows = wanted.filter((x) => checked.has(lc(x.citesRecord)));
  const key = (emitter: unknown, subject: unknown, seq: unknown) => `${lc(emitter)}-${lc(subject)}-${String(seq)}`;
  const E = t.recordEntries;
  const found = okRows.length
    ? await r
        .select()
        .from(E)
        .where(and(eq(E.chainId, chainId), or(...okRows.map((x) => and(eq(E.subject, lc(x.citesSubject)), eq(E.seq, BigInt(x.citesSeq)), eq(E.emitter, lc(x.citesRecord)))))))
    : [];
  const byKey = new Map<string, (typeof found)[number]>();
  for (const e of found) if (!byKey.has(key(e.emitter, e.subject, e.seq))) byKey.set(key(e.emitter, e.subject, e.seq), e);
  for (const x of wanted) {
    const ok = checked.has(lc(x.citesRecord));
    out.set(String(x.id), { checkedAtWrite: ok, entry: ok ? (byKey.get(key(x.citesRecord, x.citesSubject, x.citesSeq)) ?? null) : null });
  }
  return out;
}

/** The rows of a searched table with these ids, read as GET /read reads that table. */
async function rowsById(r: SearchReads, t: SearchTables, table: SearchTable, ids: string[]): Promise<Row[]> {
  switch (table) {
    case "record_entries":
      return await r.select().from(t.recordEntries).where(inArray(t.recordEntries.id, ids));
    case "vault_payments":
      return await r.select().from(t.vaultPayments).where(inArray(t.vaultPayments.id, ids));
    case "external_payments":
      return await r.select().from(t.externalPayments).where(inArray(t.externalPayments.id, ids));
    case "rail_settlements":
      return await r.select().from(t.railSettlements).where(inArray(t.railSettlements.id, ids));
    case "external_redemptions":
      return await r.select().from(t.externalRedemptions).where(inArray(t.externalRedemptions.id, ids));
  }
}

const rowsOf = async (r: SearchReads, text: string): Promise<Record<string, unknown>[]> => (await r.execute(sql.raw(text))).rows;

/**
 * A search's provider reads: each (chain, address, block) read once, every read counted against `budget` as it is
 * made (LabelBudgetError past it, which enrichSearch serves as an unlabelled row, never a 500), and each awaited at most
 * until the deadline.
 */
export function countedProvider(client: (chain: EnabledChain) => CodeReader, budget: number, deadline: number) {
  let calls = 0;
  const cache = new Map<string, Promise<Hex | undefined>>();
  return {
    get calls() {
      return calls;
    },
    of: (chain: EnabledChain): CodeReader => ({
      getCode: (a) => {
        const k = `${chain.chainId}-${lc(a.address)}-${a.blockNumber}`;
        let p = cache.get(k);
        if (!p) {
          if (calls >= budget) return Promise.reject(new LabelBudgetError());
          calls++;
          p = withDeadline(client(chain).getCode(a), deadline);
          cache.set(k, p);
        }
        return p;
      },
    }),
  };
}

/** GET /search's handler (src/api/index.ts mounts it). */
export function searchHandler(d: SearchRouteDeps) {
  const gate = d.gate ?? searchGate();
  const deadlineMs = d.deadlineMs ?? SEARCH_DEADLINE_MS;
  const timeoutMs = d.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const budget = d.budget ?? SEARCH_PROVIDER_CALLS;
  const T = d.tables;

  /** One database read in its own transaction, under a statement limit no longer than the time left. */
  const bounded = <X>(deadline: number, fn: (r: SearchReads) => Promise<X>) =>
    d.transaction(async (tx) => {
      await tx.execute(sql.raw(timeoutSql(statementMs(deadline, timeoutMs))));
      return fn(tx);
    });

  async function search(q: SearchQuery, chains: EnabledChain[], origin: string, deadline: number) {
    const schema = d.schema();
    // The checkpoint read is inside the budget: aborted at the deadline.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new SearchDeadlineError()), Math.max(0, deadline - Date.now()));
    let status: Record<string, IndexedBlock> | null;
    try {
      status = await d.status(origin, ac.signal);
    } finally {
      clearTimeout(timer);
    }
    const searched = chains.filter((ch) => q.chains.includes(ch.chainId));
    if (schema === undefined || !status || searched.some((ch) => status[ch.name] === undefined)) return null;
    const asOf = new Map(searched.map((ch) => [ch.chainId, BigInt(status[ch.name]!.number)]));
    const chainOf = (id: number) => {
      const ch = searched.find((x) => x.chainId === id);
      if (!ch) throw new Error(`chain ${id} is not searched here`);
      return ch;
    };
    const nablaChainOf = (id: number) => {
      const ch = chainOf(id);
      if (!hasNabla(ch)) throw new Error(`chain ${id} carries no NablaZ record`);
      return ch;
    };
    return runSearch(
      q,
      {
        schema,
        asOf,
        transaction: (fn) =>
          d.transaction((tx) => {
            const stx: SearchTx = {
              query: (text) => rowsOf(tx, text),
              rowsById: (table, ids) => rowsById(tx, T, table, ids),
              signerRows: async (chainId, subjects) =>
                await tx.select().from(T.subjectSigners).where(and(eq(T.subjectSigners.chainId, chainId), inArray(T.subjectSigners.subject, subjects))),
            };
            return fn(stx);
          }),
        // As GET /read: labels at each row's own log (S251 B2), V3 cites, a payment with its permission.
        context: (served, dl) => {
          const provider = countedProvider(d.client, budget, dl);
          const prims: EnrichPrims = {
            hasNabla: (id) => hasNabla(chainOf(id)),
            nablaAccounts: (id, as, dl2) =>
              bounded(dl2, async (r) => {
                const found = await r.select({ id: T.accounts.id }).from(T.accounts).where(inArray(T.accounts.id, as.map((a) => `${id}-${a}`)));
                return new Set(found.map((f) => String(f.id).slice(String(id).length + 1)));
              }),
            histories: async (id, as, dl2) => {
              const I = T.implementationHistory;
              const E = T.recordEntries;
              const ups = await bounded(dl2, (r) => r.select().from(I).where(and(eq(I.chainId, id), inArray(I.account, as), eq(I.source, "Upgraded"))));
              const deps = await bounded(dl2, (r) => r.select().from(E).where(and(eq(E.chainId, id), inArray(E.subject, as), eq(E.kindName, "DEPENDENCY_SET"))));
              const chain = nablaChainOf(id);
              return new Map(as.map((a) => [a, accountHistory(chain, ups.filter((u) => lc(u.account) === a), deps.filter((x) => lc(x.subject) === a))]));
            },
            canonical: (id) => canonicalMandateHashes(provider.of(chainOf(id)), nablaChainOf(id), asOf.get(id)!),
            codeHash: (id, address, block) => codeHash(provider.of(chainOf(id)), address, block),
            cites: (id, rs, dl2) => bounded(dl2, (r) => resolveCitesBatched(r, T, id, rs, checkedCiteEmitters(chainOf(id)))),
            permissions: (ids, dl2) => bounded(dl2, async (r) => await r.select().from(T.externalPermissions).where(inArray(T.externalPermissions.id, ids))),
          };
          return enrichSearch(served, prims, dl, budget);
        },
      },
      timeoutMs,
      deadline,
    );
  }

  return async (c: Context) => {
    const mark = (why: SearchRefusal | SearchUnavailable) => ({ [SEARCH_TIMEOUT_HEADER]: why });
    const unavailable = (why: SearchUnavailable) => c.json({ ready: false }, 503, mark(why));
    const refuse = (why: SearchRefusal) => c.json({ error: SEARCH_REFUSALS[why], reason: why }, 503, { ...mark(why), ...(why === "busy" ? { "retry-after": "2" } : {}) });
    if (!d.enabled()) return unavailable("off");
    const chains = d.chains();
    const q = parseSearch(c.req.queries() ?? {}, chains.map((ch) => ch.chainId));
    if ("error" in q) return c.json({ error: q.error }, q.status ?? 400);
    // Admission: a slot before any awaited work, then one deadline for all of it.
    const leave = gate.tryEnter();
    if (!leave) return refuse("busy");
    const deadline = Date.now() + deadlineMs;
    const work = search(q, chains, c.req.url, deadline).finally(leave);
    let body: Awaited<typeof work>;
    try {
      body = await withDeadline(work, deadline);
    } catch (e) {
      const why = refusalOf(e, deadline);
      if (why) return refuse(why);
      throw e;
    }
    if (body === null) return unavailable("not-ready");
    return c.body(json(body), 200, { "content-type": "application/json" });
  };
}
