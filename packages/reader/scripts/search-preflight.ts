// S254 record search: the gate before NABLAZ_SEARCH=on (runbook record-v3-reindex.md, K2), as a script. Read-only:
// one READ ONLY transaction, rolled back; plain EXPLAIN only (never ANALYZE); no write of any kind.
//
// (a) Plans. For each representative search (scripts/search-cases.ts, the searches scripts/search-measure.ts timed),
//     every chain's statement, exactly as src/api/search.ts writes it, is EXPLAINed. FAIL if any plan has a
//     sequential scan on a searched table (src/api/search.ts SEARCH_TABLES). It also prints, as WARN, each index scan on
//     a searched table whose index condition is chain_id alone or absent. Such a scan can read every row of the chain
//     under an index's name: with rail_settlements' time and amount indexes dropped, the planner walked (chain_id,
//     final_receiver) on chain_id, and the Seq Scan rule passed. It is also how the planner reads a chain with no rows
//     in a table, and how it walks a *_feed index for a common amount until it has its 21 rows (S254, a 4M-row test
//     database: both seen, both fast). A WARN does not fail the gate; the CTO rules on it.
// (b) Hex order. The prefix match is the range [prefix, prefix + 1) (src/api/search.ts prefixRange), which is right
//     only if the party columns' collation orders lowercase hex strings byte by byte. It reads the collation of every
//     party column and the database's default, then, under each collation in use, checks that a set of lowercase hex
//     strings sorts as under "C" and that every string starting with a prefix lies in its range (a row the range missed
//     would never be found; one it admits without the prefix is dropped by the statement's exact starts-with check).
//     FAIL on any difference.
//
// Usage, from packages/reader:
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-preflight.ts [schema]
// The database is DATABASE_URL from the environment: a Postgres URL (the `pg` driver), or `pglite:<dir>` for an
// on-disk PGlite test database. The URL is never printed. schema: where the searched tables or views are; default
// `reader` (the served views). Exit 0 on PASS, 1 on FAIL, 2 on a usage or connection error.

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SEARCH_TABLES, SEARCH_TABLE_NAMES, parseSearch, searchSql } from "../src/api/search.ts";
import { searchCases } from "./search-cases.ts";

const SERVED = [42161, 8453, 137, 10, 59144];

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
/** Above every chain's head, so every row qualifies, as at the head (scripts/explain.mjs does the same). */
const AS_OF = 10n ** 12n;

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

async function connect(): Promise<{ q: Q; close: () => Promise<void>; kind: string }> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("search-preflight: DATABASE_URL is not set");
    process.exit(2);
  }
  if (url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(url.slice("pglite:".length));
    return { q: async (sql, params) => (await db.query<Record<string, unknown>>(sql, params as never[])).rows, close: () => db.close(), kind: "PGlite" };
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
  return { q: async (sql, params) => (await client.query(sql, params)).rows, close: () => client.end(), kind: "Postgres" };
}

const schema = process.argv[2] ?? "reader";
if (!/^[A-Za-z0-9_-]+$/.test(schema)) {
  console.error("search-preflight: not a schema name");
  process.exit(2);
}

const { q, close, kind } = await connect();
let fail = false;
const out = (s: string) => console.log(s);
await q("begin read only");
try {
  await q("set local statement_timeout = 60000");
  out(`search-preflight on ${kind}, schema ${schema} (read only; plain EXPLAIN)`);

  // (a) plans
  out("\n(a) plans");
  const searched = new Set<string>(SEARCH_TABLE_NAMES);
  for (const [label, params] of searchCases()) {
    const parsed = parseSearch(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, [v]])), SERVED);
    if ("error" in parsed) throw new Error(`${label}: ${parsed.error}`);
    const seqs: string[] = [];
    const warns: string[] = [];
    const used = new Set<string>();
    for (const chainId of parsed.chains) {
      const sql = searchSql(schema, chainId, AS_OF, parsed);
      if (!sql) continue;
      const plan = (await q(`explain ${sql}`)).map((r) => String(r["QUERY PLAN"])).join("\n");
      for (const m of plan.matchAll(/Seq Scan on "?([A-Za-z0-9_]+)"?/g)) if (searched.has(m[1]!)) seqs.push(`${m[1]} (chain ${chainId})`);
      warns.push(...chainWide(plan, searched).map((x) => `${x} (chain ${chainId})`));
      for (const m of plan.matchAll(/(?:Index Scan(?: Backward)? using|Index Only Scan(?: Backward)? using|Bitmap Index Scan on) ([A-Za-z0-9_]+)/g)) used.add(m[1]!);
    }
    if (seqs.length) fail = true;
    out(`${seqs.length ? "FAIL" : "PASS"}  ${label}`);
    out(`      indexes: ${[...used].sort().join(", ") || "(none)"}`);
    if (seqs.length) out(`      Seq Scan: ${[...new Set(seqs)].join("; ")}`);
    if (warns.length) out(`WARN  index scans bounded by chain_id only: ${[...new Set(warns)].join("; ")}`);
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
} finally {
  await q("rollback").catch(() => {});
  await close();
}
out(`\nsearch-preflight: ${fail ? "FAIL" : "PASS"}`);
process.exit(fail ? 1 : 0);
