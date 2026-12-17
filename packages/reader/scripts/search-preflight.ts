// S254 record search: the gate before NABLAZ_SEARCH=on (runbook record-v3-reindex.md, K2), as a script. Read-only:
// one READ ONLY transaction, rolled back; no write of any kind.
//
// (0) Refusals (S255). Each undated amount or prefix search (scripts/search-cases.ts refusedCases) must be refused at
//     the door with WINDOW_REQUIRED, so it is never planned or run. FAIL otherwise.
// (a) Plans. For each representative search (scripts/search-cases.ts searchCases), every chain's statement, exactly as
//     src/api/search.ts writes it, is EXPLAINed (plain EXPLAIN). FAIL if any plan has a sequential scan on a searched
//     table (src/api/search.ts SEARCH_TABLES). S255: FAIL too on an index scan on a searched table whose index
//     condition is chain_id alone or absent, when that table has rows on that chain (it can read every row of the chain
//     under an index's name: with rail_settlements' time and amount indexes dropped, the planner walked (chain_id,
//     final_receiver) on chain_id, and the Seq Scan rule passed); on a chain with no rows in the table it is only noted.
//     Each case prints the planner's estimate of the rows its scans read.
// (b) Hex order. The prefix match is the range [prefix, prefix + 1) (src/api/search.ts prefixRange), which is right
//     only if the party columns' collation orders lowercase hex strings byte by byte. It reads the collation of every
//     party column and the database's default, then, under each collation in use, checks that a set of lowercase hex
//     strings sorts as under "C" and that every string starting with a prefix lies in its range (a row the range missed
//     would never be found; one it admits without the prefix is dropped by the statement's exact starts-with check).
//     FAIL on any difference.
// (c) Timed worst cases (S255; only with --timed). Each runs as GET /search runs it, a statement per chain under SET
//     LOCAL statement_timeout = SEARCH_TIMEOUT_MS, through EXPLAIN (ANALYZE): it executes the statement (a SELECT, in
//     the READ ONLY transaction) and prints its time, its plan and the rows its scans examined (returned plus removed by
//     a filter). The cases come from the data, over the latest 31 days the index holds: an amount ($1.00-$1.25) on every
//     chain; the 6-character prefix of the busiest party address; the 31-day window alone on every chain; $0.01 USDC on
//     Base; and the most common exact USDC amount of Base's earliest 31 days, searched in its latest 31 (a common amount
//     that sits early). FAIL if a statement reaches SEARCH_TIMEOUT_MS or a case's statements together reach
//     SEARCH_DEADLINE_MS. S255 round 2: the prefix case is the busiest 6-hex prefix over every party column of every
//     searched table and chain together (not the busiest single address's); added: the most common non-USDC token
//     alone, USDC with the dates, and an amount with that prefix. Each statement prints the rows examined per arm (each
//     scan node), and the output says what the timing leaves out.
// (d) The route (S255 round 2; only with --timed: it executes searches). GET /search's own handler and adapters
//     (src/api/search-route.ts, what src/api/index.ts mounts), on a separate connection whose every transaction is READ
//     ONLY (default_transaction_read_only), with each chain's provider from its RPC variable (src/chains.ts rpcEnv; the
//     URL is never printed): one indexed account's own entry, one vault payment, one V3 self-statement, one withheld key
//     or set subject, and one empty window, each picked from the data. FAIL on any 5xx (and on a case with no RPC
//     variable for its chain); a case the data has no example of is a NOTE. S257 (the third check): a 200 is not a pass.
//     Each picked row (chain, tx, log index) must be in its answer, from its table's source, naming its subject, with
//     the label its row requires (scripts/search-preflight-facts.ts): a V3 self-statement exactly "(f) self-statement —
//     written by <writer> about itself" from NablaRecordV3; an account's own entry or vault payment a NablaZ label (a)-(d),
//     never (e), (f) or none. With no V3 self-statement on record the line reads "V3 entry: not yet on record — not
//     checked", never a silent pass.
//
// Usage, from packages/reader:
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-preflight.ts [schema] [--timed]
// --timed (c, d) needs the ten RPC variables of src/chains.ts for (d)'s labels (bid.mjs's note shows how to set them).
// The database is DATABASE_URL from the environment: a Postgres URL (the `pg` driver), or `pglite:<dir>` for an
// on-disk PGlite test database (PGlite does not enforce statement_timeout: there a case's time is measured, not
// bounded). The URL is never printed. schema: where the searched tables or views are; default `reader` (the served
// views). Exit 0 on PASS, 1 on FAIL, 2 on a usage or connection error.

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { createPublicClient } from "viem";
import * as S from "../ponder.schema.ts";
import { enabledChains } from "../src/chains.ts";
import { boundedHttp, redacting } from "../src/rpc.ts";
import { STANDARD_TOKENS } from "../src/standard-tokens.ts";
import { NOTHING_FOUND, SEARCH_DEADLINE_MS, SEARCH_TABLES, SEARCH_TABLE_NAMES, SEARCH_TIMEOUT_HEADER, SEARCH_TIMEOUT_MS, WINDOW_REQUIRED, parseSearch, searchGate, searchSql, type SearchQuery } from "../src/api/search.ts";
import { searchHandler } from "../src/api/search-route.ts";
import { SERVED_CHAINS, refusedCases, searchCases } from "./search-cases.ts";
import { checkFact, type PickedFact } from "./search-preflight-facts.ts";

const SERVED = [...SERVED_CHAINS];

/**
 * Index scans on a searched table that bound nothing but the chain: the node's own "Index Cond" is absent or names
 * chain_id alone. Index names here start with their table's name (ponder.schema.ts), which is how a Bitmap Index Scan,
 * whose line does not name the table, is tied to one.
 */
export function chainWide(plan: string, searched: Set<string>): string[] {
  const lines = plan.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /(?:Index Scan(?: Backward)?|Index Only Scan(?: Backward)?) using ([A-Za-z0-9_]+) on "?([A-Za-z0-9_]+)"?|Bitmap Index Scan on ([A-Za-z0-9_]+)/.exec(lines[i]!);
    if (!m) continue;
    const index = m[1] ?? m[3]!;
    const table = m[2] ?? [...searched].find((t) => index.startsWith(`${t}_`));
    if (!table || !searched.has(table)) continue;
    let cond: string | null = null;
    for (let j = i + 1; j < lines.length && !lines[j]!.includes("->"); j++) {
      const c = /Index Cond: (.*)$/.exec(lines[j]!);
      if (c) cond = c[1]!;
    }
    const bounded = cond !== null && cond.replace(/\(?chain_id = \d+\)?/g, "").replace(/block_number <= '\d+'::numeric\(78,0\)/g, "").match(/[a-z_]+ (?:>=|<=|<|>|=|IS)/);
    if (!bounded) out.push(`${index} on ${table} bounded by ${cond === null ? "nothing" : "chain_id only"}`);
  }
  return out;
}

/** The table each chain-wide finding of chainWide names. */
export const tableOfFinding = (finding: string) => /^[A-Za-z0-9_]+ on ([A-Za-z0-9_]+) bounded/.exec(finding)?.[1] ?? null;

/**
 * The rows a plan's scans on the searched tables read: from plain EXPLAIN, each scan node's estimated rows; from
 * EXPLAIN (ANALYZE), each scan node's actual rows plus the rows its filter and recheck removed, times its loops.
 */
export function rowsExamined(plan: string, searched: Set<string>): number {
  const lines = plan.split("\n");
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const scan = /(?:Seq Scan|Index Scan(?: Backward)?|Index Only Scan(?: Backward)?|Bitmap Heap Scan) (?:using [A-Za-z0-9_]+ )?on "?([A-Za-z0-9_]+)"?/.exec(l);
    if (!scan || !searched.has(scan[1]!)) continue;
    const actual = /actual (?:time=[\d.]+\.\.[\d.]+ )?rows=([\d.]+) loops=(\d+)/.exec(l);
    if (actual) {
      let removed = 0;
      for (let j = i + 1; j < lines.length && !lines[j]!.includes("->"); j++) {
        const r = /Rows Removed by (?:Filter|Index Recheck): (\d+)/.exec(lines[j]!);
        if (r) removed += Number(r[1]);
      }
      // PostgreSQL prints a node's rows and removed rows per loop (rounded mean).
      n += (Number(actual[1]) + removed) * Number(actual[2]);
    } else {
      const est = / rows=(\d+) /.exec(l);
      if (est) n += Number(est[1]);
    }
  }
  return n;
}
/**
 * S255 round 2: rowsExamined per scan node of a searched table (each arm of the UNION ALL has its own), as
 * "<node> on <index or table>: <rows>", in plan order.
 */
export function rowsByScan(plan: string, searched: Set<string>): string[] {
  const lines = plan.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const scan = /(Seq Scan|Index Scan(?: Backward)?|Index Only Scan(?: Backward)?|Bitmap Heap Scan) (?:using ([A-Za-z0-9_]+) )?on "?([A-Za-z0-9_]+)"?/.exec(lines[i]!);
    if (!scan || !searched.has(scan[3]!)) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j]!.includes("->")) j++;
    out.push(`${scan[1]} ${scan[2] ?? scan[3]}: ${rowsExamined(lines.slice(i, j).join("\n"), searched)}`);
  }
  return out;
}

/** Above every chain's head, so every row qualifies, as at the head (scripts/explain.mjs does the same). */
const AS_OF = 10n ** 12n;

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

type RouteDb = Awaited<ReturnType<typeof routeDb>>;
async function connect(): Promise<{ q: Q; close: () => Promise<void>; kind: string; route: () => Promise<RouteDb> }> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("search-preflight: DATABASE_URL is not set");
    process.exit(2);
  }
  if (url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(url.slice("pglite:".length));
    // PGlite's query() types its parameters as any[]: the unknown[] here goes in as given.
    const params = (p?: unknown[]): any[] | undefined => p;
    return { q: async (sql, p) => (await db.query<Record<string, unknown>>(sql, params(p))).rows, close: () => db.close(), kind: "PGlite", route: () => routeDb({ pglite: db }) };
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const req = createRequire(realpathSync(path.join(root, "node_modules", "ponder", "package.json")));
  const pg = req("pg") as { Client: new (o: object) => { connect(): Promise<void>; query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } };
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (e) {
    // The driver's message can carry the host; only its class is printed.
    console.error(`search-preflight: connection failed (${(e as Error)?.name ?? "error"})`);
    process.exit(2);
  }
  return { q: async (sql, params) => (await client.query(sql, params)).rows, close: () => client.end(), kind: "Postgres", route: () => routeDb({ url }) };
}

/**
 * (d)'s database: drizzle as the reader's (Ponder's drizzle-orm, snake_case), every transaction READ ONLY and the
 * searched schema first on the search path (the route's tables are unqualified, as Ponder's are under its views).
 */
async function routeDb(o: { url: string } | { pglite: unknown }): Promise<{ transaction: <T>(fn: (tx: any) => Promise<T>) => Promise<T>; close: () => Promise<void> }> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const req = createRequire(realpathSync(path.join(root, "node_modules", "ponder", "package.json")));
  if ("pglite" in o) {
    const pg = o.pglite as { exec(s: string): Promise<unknown> };
    await pg.exec(`set default_transaction_read_only = on; set search_path to "${schema}"`);
    const { drizzle } = (await import(req.resolve("drizzle-orm/pglite"))) as { drizzle: (c: unknown, x: object) => any };
    const db = drizzle(pg, { casing: "snake_case" });
    return { transaction: (fn) => db.transaction(fn), close: async () => {} };
  }
  const pg = req("pg") as { Pool: new (x: object) => { end(): Promise<void> } };
  const pool = new pg.Pool({ connectionString: o.url, max: 2, options: `-c default_transaction_read_only=on -c search_path=${schema}` });
  const { drizzle } = (await import(req.resolve("drizzle-orm/node-postgres"))) as { drizzle: (c: unknown, x: object) => any };
  const db = drizzle(pool, { casing: "snake_case" });
  return { transaction: (fn) => db.transaction(fn), close: () => pool.end() };
}

const args = process.argv.slice(2);
const timed = args.includes("--timed");
const schema = args.filter((a) => !a.startsWith("--"))[0] ?? "reader";
if (!/^[A-Za-z0-9_-]+$/.test(schema) || args.some((a) => a.startsWith("--") && a !== "--timed")) {
  console.error("search-preflight: usage: search-preflight.ts [schema] [--timed]");
  process.exit(2);
}

const { q, close, kind, route } = await connect();
/** (d)'s cases, picked from the data inside the read-only transaction and run through the route after it. */
const routeCases: [string, Record<string, string>, (body: { facts?: any[]; notes?: string[] }) => string][] = [];
const routeStatus = new Map<number, bigint>();
let fail = false;
const out = (s: string) => console.log(s);
const P = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [v]]));
const t = (name: string) => `"${schema}"."${name}"`;
await q("begin read only");
try {
  await q("set local statement_timeout = 60000");
  out(`search-preflight on ${kind}, schema ${schema} (read only; plain EXPLAIN${timed ? ", then EXPLAIN (ANALYZE) of the timed cases" : ""})`);

  // (0) refusals
  out("\n(0) undated amount or prefix searches are refused");
  for (const [label, params] of refusedCases()) {
    const r = parseSearch(P(params), SERVED);
    const ok = "error" in r && r.error === WINDOW_REQUIRED && r.status === 400;
    if (!ok) fail = true;
    out(`${ok ? "PASS" : "FAIL"}  ${label}: ${"error" in r ? `400 ${r.error}` : "searched"}`);
  }

  // (a) plans
  out("\n(a) plans");
  const searched = new Set<string>(SEARCH_TABLE_NAMES);
  // Whether a searched table has a row on a chain: a chain-wide scan of a populated table fails the gate.
  const populated = new Map<string, boolean>();
  const hasRows = async (table: string, chainId: number) => {
    const k = `${table}-${chainId}`;
    if (!populated.has(k)) populated.set(k, (await q(`select exists (select 1 from ${t(table)} where chain_id = $1) as e`, [chainId]))[0]?.e === true);
    return populated.get(k)!;
  };
  for (const [label, params] of searchCases()) {
    const parsed = parseSearch(P(params), SERVED);
    if ("error" in parsed) throw new Error(`${label}: ${parsed.error}`);
    const seqs: string[] = [];
    const wide: string[] = [];
    const notes: string[] = [];
    const used = new Set<string>();
    let rows = 0;
    for (const chainId of parsed.chains) {
      const sql = searchSql(schema, chainId, AS_OF, parsed);
      if (!sql) continue;
      const plan = (await q(`explain ${sql}`)).map((r) => String(r["QUERY PLAN"])).join("\n");
      for (const m of plan.matchAll(/Seq Scan on "?([A-Za-z0-9_]+)"?/g)) if (searched.has(m[1]!)) seqs.push(`${m[1]} (chain ${chainId})`);
      for (const x of chainWide(plan, searched)) {
        if (await hasRows(tableOfFinding(x)!, chainId)) wide.push(`${x} (chain ${chainId})`);
        else notes.push(`${x} (chain ${chainId}, no rows there)`);
      }
      rows += rowsExamined(plan, searched);
      for (const m of plan.matchAll(/(?:Index Scan(?: Backward)? using|Index Only Scan(?: Backward)? using|Bitmap Index Scan on) ([A-Za-z0-9_]+)/g)) used.add(m[1]!);
    }
    const bad = seqs.length > 0 || wide.length > 0;
    if (bad) fail = true;
    out(`${bad ? "FAIL" : "PASS"}  ${label}`);
    out(`      indexes: ${[...used].sort().join(", ") || "(none)"}; rows the scans read, as estimated: ${rows}`);
    if (seqs.length) out(`      Seq Scan: ${[...new Set(seqs)].join("; ")}`);
    if (wide.length) out(`      bounded by chain_id only, on a populated table: ${[...new Set(wide)].join("; ")}`);
    if (notes.length) out(`NOTE  bounded by chain_id only, on a table with no rows on the chain: ${[...new Set(notes)].join("; ")}`);
  }

  // (b) hex order
  out("\n(b) hex order of the party columns");
  const [db] = await q("select datcollate as collate, datctype as ctype from pg_database where datname = current_database()");
  out(`database default: collate ${db?.collate}, ctype ${db?.ctype}`);
  const sides = [...new Set(Object.values(SEARCH_TABLES).flatMap((t) => [...t.sides]))];
  const cols = await q(
    `select c.relname as rel, a.attname as col, co.collname as coll from pg_attribute a
       join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
       left join pg_collation co on co.oid = a.attcollation
     where n.nspname = $1 and c.relname = any($2) and a.attname = any($3) and a.attnum > 0 and not a.attisdropped
     order by 1, 2`,
    [schema, SEARCH_TABLE_NAMES, sides],
  );
  const want = Object.entries(SEARCH_TABLES).reduce((n, [, t]) => n + t.sides.length, 0);
  if (cols.length !== want) {
    fail = true;
    out(`FAIL  found ${cols.length} of the ${want} party columns in schema ${schema}`);
  }
  const byColl = new Map<string, string[]>();
  for (const c of cols) byColl.set(String(c.coll ?? "default"), [...(byColl.get(String(c.coll ?? "default")) ?? []), `${c.rel}.${c.col}`]);
  for (const [coll, list] of byColl) out(`collation ${coll}: ${list.length} column${list.length === 1 ? "" : "s"}`);

  // Lowercase hex strings: every two-digit "0x.." string, and prefixes of every length of a few addresses, so strings of
  // different lengths that share a prefix are compared too.
  const H = "0123456789abcdef";
  const strings = new Set<string>();
  for (const a of H) for (const b of H) strings.add(`0x${a}${b}`);
  const addrs = ["0x8e65fa412e14c1859a9a278fdefde89a3c15b11c", "0x46414cfb3f27735f2a9824abfb63699bf80ed001", "0xffffff0000000000000000000000000000000000", "0x09af09af09af09af09af09af09af09af09af09af", "0xabcdef0000000000000000000000000000000011", "0xabcdf00000000000000000000000000000000000"];
  for (const a of addrs) for (let n = 3; n <= a.length; n++) strings.add(a.slice(0, n));
  const prefixes = ["0x8e65fa", "0x46414c", "0xabcdef", "0xabcdf0", "0x09af09", "0xffffff", "0x000000", "0x9fffff", "0xa00000"];
  // Every prefix has strings that start with it, of 20 and 32 bytes among them.
  for (const p of prefixes) for (const tail of ["", "0", "f", "0".repeat(34), "f".repeat(34), "9".repeat(58)]) strings.add(p + tail);
  const list = [...strings];
  const hiOf = (p: string) => {
    const d = p.slice(2);
    const n = (BigInt(`0x${d}`) + 1n).toString(16).padStart(d.length, "0");
    return n.length > d.length ? null : `0x${n}`;
  };
  for (const coll of byColl.keys()) {
    const c = coll === "default" ? "" : ` collate "${coll.replaceAll('"', '""')}"`;
    const [order] = await q(
      `select array_agg(s order by s${c}) = array_agg(s order by s collate "C") as same from unnest($1::text[]) s`,
      [list],
    );
    let rangeOk = true;
    for (const p of prefixes) {
      const hi = hiOf(p);
      const [r] = await q(
        `select bool_and((s${c} >= $2) and ($3::text is null or s${c} < $3)) as ok from unnest($1::text[]) s where left(s, length($2)) = $2`,
        [list, p, hi],
      );
      if (r?.ok !== true) rangeOk = false;
    }
    const ok = order?.same === true && rangeOk;
    if (!ok) fail = true;
    out(`${ok ? "PASS" : "FAIL"}  collation ${coll}: ${list.length} hex strings sort as under "C" (${order?.same === true ? "yes" : "no"}); every string starting with one of ${prefixes.length} prefixes lies in its range (${rangeOk ? "yes" : "no"})`);
  }

  // (c) timed worst cases
  if (timed) {
    out(`\n(c) timed worst cases (each statement under ${SEARCH_TIMEOUT_MS} ms; each case's statements together under ${SEARCH_DEADLINE_MS} ms)`);
    out(
      "      the times are each search statement's execution on the server (EXPLAIN ANALYZE's Execution Time) only: they leave out planning, the network round trip, the SET LOCAL before each statement, the reads of the found rows by id, the signer check of key or set subjects, the enrichment reads (accounts, histories, cites, permissions), the provider calls for labels and the answer's assembly; (d) times the whole route",
    );
    const DAY = 86_400;
    const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
    const edge = async (fn: "max" | "min", chains: readonly number[]) => {
      let v: number | null = null;
      for (const c of chains)
        for (const table of SEARCH_TABLE_NAMES) {
          const [r] = await q(`select ${fn}(block_timestamp)::text as v from ${t(table)} where chain_id = $1`, [c]);
          if (r?.v != null) v = v === null ? Number(r.v) : fn === "max" ? Math.max(v, Number(r.v)) : Math.min(v, Number(r.v));
        }
      return v;
    };
    const latest = await edge("max", SERVED);
    if (latest === null) {
      fail = true;
      out("FAIL  no rows in any searched table: nothing to time");
    } else {
      const to = day(latest);
      const from = day(latest - 30 * DAY);
      const W = { from, to };
      const cases: [string, Record<string, string>][] = [
        [`an amount over the latest 31 days (${from}..${to}): $1.00-$1.25, every chain`, { ...W, amountMin: "1", amountMax: "1.25" }],
        [`the 31-day window alone (${from}..${to}), every chain`, { ...W }],
        [`$0.01 USDC on Base over the latest 31 days`, { ...W, chain: "8453", token: "USDC", amountMin: "0.01", amountMax: "0.01" }],
      ];
      // S255 round 2: the busiest 6-hex prefix of the latest 31 days, counted over every party column of every searched
      // table on every chain together (a prefix many addresses share is busier than any one of them).
      const lo = String(latest - 30 * DAY - DAY);
      const prefixes = new Map<string, number>();
      for (const c of SERVED)
        for (const [table, d] of Object.entries(SEARCH_TABLES)) {
          const u = d.sides.map((side) => `select left(${side}, 8) as v from ${t(table)} where chain_id = $1 and block_timestamp >= $2 and ${side} is not null`).join(" union all ");
          for (const r of await q(`select v, count(*)::int as n from (${u}) x group by v`, [c, lo])) prefixes.set(String(r.v), (prefixes.get(String(r.v)) ?? 0) + Number(r.n));
        }
      const busiest = [...prefixes].sort((a, b) => b[1] - a[1])[0];
      if (busiest) {
        cases.push([`the busiest 6-hex prefix over every party column (${busiest[0]}, ${busiest[1]} rows in 31 days), every chain`, { ...W, counterparty: busiest[0] }]);
        cases.push([`an amount with that prefix: $1.00-$1.25 and ${busiest[0]} over the latest 31 days, every chain`, { ...W, amountMin: "1", amountMax: "1.25", counterparty: busiest[0] }]);
      }
      // The most common token of the latest 31 days that is not on the verified-standard list, alone with the dates.
      const listed = new Set(STANDARD_TOKENS.map((e) => e.token.toLowerCase()));
      let other: { c: number; token: string; n: number } | null = null;
      for (const c of SERVED)
        for (const [table, d] of Object.entries(SEARCH_TABLES)) {
          if (!d.token) continue;
          for (const r of await q(`select ${d.token} as v, count(*)::int as n from ${t(table)} where chain_id = $1 and block_timestamp >= $2 group by 1 order by 2 desc limit 3`, [c, lo]))
            if (!listed.has(String(r.v).toLowerCase()) && (!other || Number(r.n) > other.n)) other = { c, token: String(r.v).toLowerCase(), n: Number(r.n) };
        }
      if (other) cases.push([`the most common non-USDC token (${other.token} on chain ${other.c}, ${other.n} rows in 31 days) with the dates`, { ...W, chain: String(other.c), token: other.token }]);
      else out("NOTE  no token off the verified-standard list in the latest 31 days: the non-USDC token case is skipped");
      cases.push([`USDC with the dates (${from}..${to}), every chain it is listed on`, { ...W, token: "USDC" }]);
      // A common amount that sits early: Base USDC's most common exact amount in its earliest 31 days, in its latest 31.
      const usdc = parseSearch(P({ ...W, chain: "8453", token: "USDC" }), SERVED) as SearchQuery;
      const baseUsdc = usdc.tokens?.get(8453)?.[0];
      const first = await edge("min", [8453]);
      if (baseUsdc && first !== null) {
        let common: { a: bigint; n: number } | null = null;
        for (const [table, d] of Object.entries(SEARCH_TABLES)) {
          if (!d.token || !d.amount) continue;
          const [r] = await q(
            `select ${d.amount}::text as a, count(*)::int as n from ${t(table)} where chain_id = 8453 and ${d.token} = $1 and block_timestamp between $2 and $3 group by 1 order by 2 desc limit 1`,
            [baseUsdc, String(first), String(first + 31 * DAY)],
          );
          if (r && (!common || Number(r.n) > common.n)) common = { a: BigInt(String(r.a)), n: Number(r.n) };
        }
        if (common) {
          const dollars = `${common.a / 1_000_000n}.${(common.a % 1_000_000n).toString().padStart(6, "0")}`;
          cases.push([`Base USDC's most common amount of its earliest 31 days ($${dollars}, ${common.n} rows from ${day(first)}), over the latest 31`, { ...W, chain: "8453", token: "USDC", amountMin: dollars, amountMax: dollars }]);
        }
      }
      for (const [label, params] of cases) {
        const parsed = parseSearch(P(params), SERVED);
        if ("error" in parsed) {
          fail = true;
          out(`FAIL  ${label}: refused, ${parsed.error}`);
          continue;
        }
        let total = 0;
        let rows = 0;
        let slowest = 0;
        const lines: string[] = [];
        let stopped: number | null = null;
        for (const chainId of parsed.chains) {
          const sql = searchSql(schema, chainId, AS_OF, parsed);
          if (!sql) continue;
          await q("savepoint timed");
          await q(`set local statement_timeout = ${SEARCH_TIMEOUT_MS}`);
          const s0 = performance.now();
          try {
            const plan = (await q(`explain (analyze, timing off) ${sql}`)).map((r) => String(r["QUERY PLAN"]));
            const ms = performance.now() - s0;
            const exec = Number(/Execution Time: ([\d.]+) ms/.exec(plan.join("\n"))?.[1] ?? ms);
            const r = rowsExamined(plan.join("\n"), searched);
            total += exec;
            rows += r;
            slowest = Math.max(slowest, exec);
            lines.push(`      chain ${chainId}: ${exec.toFixed(1)} ms, ${r} rows examined; per arm: ${rowsByScan(plan.join("\n"), searched).join(" | ") || "(no scan)"}`);
            await q("release savepoint timed");
          } catch (e) {
            await q("rollback to savepoint timed");
            stopped = chainId;
            lines.push(`      chain ${chainId}: stopped (${(e as { code?: string }).code === "57014" ? `past ${SEARCH_TIMEOUT_MS} ms` : (e as Error).name})`);
          }
        }
        await q("set local statement_timeout = 60000");
        const bad = stopped !== null || slowest >= SEARCH_TIMEOUT_MS || total >= SEARCH_DEADLINE_MS;
        if (bad) fail = true;
        out(`${bad ? "FAIL" : "PASS"}  ${label}: ${total.toFixed(1)} ms in all, slowest statement ${slowest.toFixed(1)} ms, ${rows} rows examined`);
        for (const l of lines) out(l);
      }
    }

    // (d)'s cases, from the data (read here, in the READ ONLY transaction; run through the route after it).
    const dayOf = (ts: unknown) => new Date(Number(ts) * 1000).toISOString().slice(0, 10);
    const facts = (b: { facts?: unknown[] }) => `${b.facts?.length ?? 0} facts`;
    // S257 (the third check): each picked row is looked for in the answer by chain, tx and log index, then its source and
    // label are checked (scripts/search-preflight-facts.ts); a 200 alone passes nothing.
    const fact = (p: PickedFact) => (b: { facts?: any[] }) => { const v = checkFact(b, p); return v.startsWith("FAIL") ? v : `${facts(b)}; ${v}`; };
    // An indexed account's own entry: of the 500 newest accounts, the newest entry one wrote about itself (not V3, not
    // authority-ignored), found by the (chain_id, subject, seq) index.
    const [own] = await q(
      `select a.chain_id::int as c, a.account as a, x.block_timestamp::text as ts, x.tx_hash as tx, x.log_index::int as l from (select chain_id, account from ${t("accounts")} order by block_timestamp desc limit 500) a
         cross join lateral (select block_timestamp, tx_hash, log_index from ${t("record_entries")} r where r.chain_id = a.chain_id and r.subject = a.account and r.writer = a.account
           and r.evidence_digest is null and not r.authority_ignored order by r.seq desc limit 1) x order by x.block_timestamp desc limit 1`,
    );
    if (own) routeCases.push([`an indexed account's own entry (chain ${own.c}, ${String(own.a).slice(0, 10)}..., ${dayOf(own.ts)})`, { chain: String(own.c), from: dayOf(own.ts), to: dayOf(own.ts), counterparty: String(own.a) }, fact({ chainId: Number(own.c), tx: String(own.tx), logIndex: Number(own.l), source: "nablaz:record", subject: String(own.a), expect: "nablaz-label" })]);
    else out("NOTE  (d) no indexed account with an entry about itself among the 500 newest accounts: that case is skipped");
    let vp: Record<string, unknown> | undefined;
    for (const c of SERVED) if (!vp) [vp] = await q(`select chain_id::int as c, account as a, block_timestamp::text as ts, tx_hash as tx, log_index::int as l from ${t("vault_payments")} where chain_id = $1 order by block_timestamp desc limit 1`, [c]);
    if (vp) routeCases.push([`a vault payment (chain ${vp.c}, ${String(vp.a).slice(0, 10)}..., ${dayOf(vp.ts)})`, { chain: String(vp.c), from: dayOf(vp.ts), to: dayOf(vp.ts), counterparty: String(vp.a) }, fact({ chainId: Number(vp.c), tx: String(vp.tx), logIndex: Number(vp.l), source: "nablaz:vault_payment", expect: "nablaz-label" })]);
    else out("NOTE  (d) no vault payment: that case is skipped");
    // A V3 self-statement (writer = subject on NablaRecordV3, the class an off-chain writer's own entry is in): the newest
    // on record, any age. Until V3 holds one the line says so; it never passes silently.
    let v3: Record<string, unknown> | undefined;
    for (const c of SERVED)
      if (!v3) [v3] = await q(`select chain_id::int as c, subject as s, writer as w, emitter as e, tx_hash as tx, log_index::int as l, block_timestamp::text as ts from ${t("record_entries")} where chain_id = $1 and evidence_digest is not null and writer = subject order by block_timestamp desc, block_number desc, log_index desc limit 1`, [c]);
    const v3Emitter = v3 ? enabledChains().find((ch) => ch.chainId === Number(v3!.c))?.nabla.NablaRecordV3 : undefined;
    if (v3 && v3Emitter)
      routeCases.push([
        `a V3 entry, a self-statement (chain ${v3.c}, ${String(v3.s).slice(0, 10)}..., ${dayOf(v3.ts)})`,
        { chain: String(v3.c), from: dayOf(v3.ts), to: dayOf(v3.ts), counterparty: String(v3.s) },
        fact({ chainId: Number(v3.c), tx: String(v3.tx), logIndex: Number(v3.l), source: "nablaz:record", subject: String(v3.s), expect: "v3-self-statement", writer: String(v3.w), emitter: v3Emitter }),
      ]);
    else if (v3) {
      fail = true;
      out(`FAIL  (d) a V3 self-statement on chain ${v3.c}, where this build configures no NablaRecordV3`);
    } else out("V3 entry: not yet on record — not checked");
    const [bad] = await q(`select chain_id::int as c, subject as s from ${t("subject_signers")} where event = 'GENESIS' and id_matches is distinct from true limit 1`);
    const [badRow] = bad ? await q(`select block_timestamp::text as ts from ${t("record_entries")} where chain_id = $1 and subject = $2 order by seq desc limit 1`, [bad.c, bad.s]) : [];
    if (bad && badRow)
      routeCases.push([
        `a withheld key or set subject (chain ${bad.c}, ${String(bad.s).slice(0, 10)}..., ${dayOf(badRow.ts)})`,
        { chain: String(bad.c), from: dayOf(badRow.ts), to: dayOf(badRow.ts), counterparty: String(bad.s) },
        (b) => ((b.notes ?? []).some((n) => n.startsWith(`withheld: a fact about key or set subject ${bad.c}-${bad.s}`)) ? `${facts(b)}, withheld as GET /read refuses it` : "FAIL: its facts were not withheld"),
      ]);
    else out("NOTE  (d) no key or set subject whose genesis does not match its id: the withheld case is skipped");
    routeCases.push(["an empty window (2020-01-01), every chain", { from: "2020-01-01", to: "2020-01-01" }, (b) => ((b.facts?.length ?? 0) === 0 && (b.notes ?? []).includes(NOTHING_FOUND) ? "nothing found, as expected" : "FAIL: not an empty answer")]);
    // Each chain's indexed block, as the route's checkpoint: Ponder's own _ponder_checkpoint when the schema has it,
    // else the newest searched row's block.
    await q("savepoint cp");
    try {
      for (const r of await q(`select chain_id::int as c, latest_checkpoint as cp from "${schema}"._ponder_checkpoint`)) routeStatus.set(Number(r.c), BigInt(String(r.cp).slice(26, 42)));
      await q("release savepoint cp");
    } catch {
      await q("rollback to savepoint cp");
    }
    for (const c of SERVED)
      if (!routeStatus.has(c))
        for (const table of SEARCH_TABLE_NAMES) {
          const [r] = await q(`select block_number::text as b from ${t(table)} where chain_id = $1 order by block_timestamp desc limit 1`, [c]);
          if (r && BigInt(String(r.b)) > (routeStatus.get(c) ?? -1n)) routeStatus.set(c, BigInt(String(r.b)));
        }
  }
} finally {
  await q("rollback").catch(() => {});
}

// (d) the route
try {
  if (timed) {
    out("\n(d) the route: GET /search's own handler and adapters (src/api/search-route.ts), every transaction READ ONLY, providers from the RPC variables; FAIL on any 5xx, and on a picked fact missing from its answer or served with another source or label");
    const chains = enabledChains();
    const noRpc = chains.filter((c) => !process.env[c.rpcEnv]).map((c) => c.rpcEnv);
    if (noRpc.length) out(`NOTE  not set: ${noRpc.join(", ")}; a label read on those chains fails, and its case with it`);
    const clients = new Map<number, ReturnType<typeof createPublicClient>>();
    const clientOf = (ch: (typeof chains)[number]) => {
      if (!clients.has(ch.chainId)) {
        const url = process.env[ch.rpcEnv];
        if (!url) throw new Error(`${ch.rpcEnv} is not set`);
        clients.set(ch.chainId, createPublicClient({ transport: redacting(boundedHttp(url), url, "indexer", ch.name) }));
      }
      return clients.get(ch.chainId)!;
    };
    const status = Object.fromEntries(chains.map((ch) => [ch.name, { number: Number(routeStatus.get(ch.chainId) ?? 0n), timestamp: 0 }]));
    out(`checkpoint: ${chains.map((ch) => `${ch.chainId} at ${status[ch.name]!.number}`).join(", ")}`);
    const rdb = await route();
    try {
      const app = new Hono();
      app.get(
        "/search",
        searchHandler({ enabled: () => true, chains: () => chains, schema: () => schema, status: async () => status, transaction: rdb.transaction, tables: S, client: clientOf, gate: searchGate() }),
      );
      for (const [label, params, check] of routeCases) {
        const s0 = performance.now();
        const r = await app.request(`http://preflight/search?${new URLSearchParams(params)}`);
        const ms = (performance.now() - s0).toFixed(0);
        const text = await r.text();
        const mark = r.headers.get(SEARCH_TIMEOUT_HEADER);
        if (r.status >= 500) {
          fail = true;
          out(`FAIL  ${label}: ${r.status}${mark ? ` (${mark})` : " (an internal error: see the lines above)"} in ${ms} ms`);
          continue;
        }
        const verdict = r.status === 200 ? check(JSON.parse(text) as Parameters<typeof check>[0]) : `${r.status} ${text.slice(0, 200)}`;
        const bad = r.status !== 200 || verdict.startsWith("FAIL");
        if (bad) fail = true;
        out(`${bad ? "FAIL" : "PASS"}  ${label}: ${r.status} in ${ms} ms (the whole route: checkpoint given, statements, rows, signer check, enrichment, provider calls); ${verdict}`);
      }
    } finally {
      await rdb.close();
    }
  }
} finally {
  await close();
}
out(`\nsearch-preflight: ${fail ? "FAIL" : "PASS"}`);
process.exit(fail ? 1 : 0);
