// Saved reads: the write connection (src/api/saved-read.ts builds what is written). Ponder serves the API through a
// read-only pool (its sessions refuse INSERT, SQLSTATE 25006), and it stays read-only. Saving has a connection of its
// own, whose Postgres role can add a row to SAVED_READ_TABLE and read it back, and can change nothing else in the
// database (migrations/s261-0001-saved-reads.sql creates the role, without a password; an operator sets one).
//
// The role is checked, not trusted: before each save, on the same connection and in the same transaction, ROLE_SQL reads
// what the role may do. A role that may write anything else (the reader's own, a superuser, one that belongs to another
// role) is refused and nothing is written.
//
// The day's new bytes, over all callers, are counted here, in the same transaction and before the write (DAY_SQL): the
// database holds the count, so a restart does not forget it. Over the total nothing is written. Each address's share of it
// is counted the same way, by a keyed hash of the address that changes each day (callerOf): the address is not stored.
//
// A saved copy is opened over the same connection, so the copies are where this setting points and nowhere else: a reader
// with another index database, given the same setting, saves to and opens from the same table.
//
// The connection is opened by the first save or opening and by nothing else: with saved reads off, none is ever opened.

// @ts-expect-error: pg ships no types; the part used here is typed below (Client, PoolLike).
import pg from "pg";
import { createHmac } from "node:crypto";
import { NO_CLIENT_IP, SAVED_READ_CALLER_DAY_BYTES, SAVED_READ_DAY_BYTES, SAVED_READ_TABLE } from "./saved-read";

/** The write role's connection string. A secret of its own; DATABASE_URL is never used for a save. */
export const SAVED_READ_DB_ENV = "NABLAZ_SAVED_READ_DATABASE_URL";
export const SAVED_READ_ROLE = "nablaz_saved_reads_writer";

export const INSERT_SQL = `insert into ${SAVED_READ_TABLE} (id, body, caller) values ($1, $2, $3) on conflict (id) do nothing`;
export const SELECT_SQL = `select body from ${SAVED_READ_TABLE} where id = $1`;

/** One save at a time from here to its commit, so two cannot both take the last of the day's total. */
export const LOCK_SQL = "select pg_advisory_xact_lock(hashtext('nablaz_saved_reads'))";
/** The bytes saved since 00:00 UTC, by every caller and by this one, and whether this id is there already (saving it again adds none). */
export const DAY_SQL = `select coalesce(sum(octet_length(body)), 0)::text as bytes, coalesce(sum(octet_length(body)) filter (where caller = $2), 0)::text as mine, exists (select 1 from ${SAVED_READ_TABLE} where id = $1) as there
from ${SAVED_READ_TABLE} where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`;

/** One row: what the connected role may do. Every count and flag but may_save must be nought or false. */
export const ROLE_SQL = `select
  has_table_privilege(t.oid, 'INSERT') and has_table_privilege(t.oid, 'SELECT') as may_save,
  has_table_privilege(t.oid, 'UPDATE, DELETE, TRUNCATE, TRIGGER') as may_change_saved,
  (select r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls from pg_roles r where r.rolname = current_user) as elevated,
  (select count(*)::int from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = current_user) as memberships,
  has_database_privilege(current_database(), 'CREATE') as may_create_schema,
  (select count(*)::int from pg_namespace n where n.nspname not like 'pg\\_%' and has_schema_privilege(n.oid, 'CREATE')) as schemas_may_create_in,
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema' and c.oid <> t.oid
      and (has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER') or has_any_column_privilege(c.oid, 'INSERT, UPDATE'))) as other_tables,
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname not like 'pg\\_%' and case when c.relkind = 'S' then has_sequence_privilege(c.oid, 'USAGE, UPDATE') else false end) as sequences
from (select '${SAVED_READ_TABLE}'::regclass::oid as oid) t`;

export type RoleRow = {
  may_save: boolean;
  may_change_saved: boolean;
  elevated: boolean;
  memberships: number;
  may_create_schema: boolean;
  schemas_may_create_in: number;
  other_tables: number;
  sequences: number;
};

/** What stops this role from saving, in words for the server log; null when it may add saved reads and change nothing else. */
export function roleProblem(r: RoleRow | undefined): string | null {
  if (!r) return "the role's rights could not be read";
  const over = [
    r.elevated !== false && "it has an administrator's attribute",
    r.memberships !== 0 && "it belongs to another role",
    r.may_create_schema !== false && "it may create a schema",
    r.schemas_may_create_in !== 0 && `it may create in ${r.schemas_may_create_in} schema(s)`,
    r.other_tables !== 0 && `it may write to ${r.other_tables} other table(s)`,
    r.sequences !== 0 && `it may move ${r.sequences} sequence(s)`,
    r.may_change_saved !== false && "it may change or remove a saved read",
  ].filter((x): x is string => typeof x === "string");
  if (over.length) return `the write role can do more than add a saved read: ${over.join("; ")}`;
  return r.may_save === true ? null : "the write role may not add a saved read";
}

export class SavedReadRoleError extends Error {}
/** The save would pass the day's total of new bytes; nothing was written. */
export class SavedReadDayFullError extends Error {}

/** The save would pass this address's share of the day; nothing was written. */
export class SavedReadShareFullError extends Error {}

/** An address as a share is counted: an IPv4 address (also when written inside IPv6), or the /64 network of an IPv6 one. */
function shareAddress(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const words = (s: string | undefined) => (s ? s.split(":") : []);
  const [h, t] = [words(head), words(tail)];
  const all = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${all.slice(0, 4).map((w) => w.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Who saved, as the table keeps it: a hash of the address and the UTC day under a secret, so it names no address and links no two days. */
export const callerOf = (secret: string, ip: string, nowMs: number) =>
  createHmac("sha256", secret).update(`${new Date(nowMs).toISOString().slice(0, 10)}:${shareAddress(ip)}`).digest("hex");

type Client = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; release: (destroy?: boolean) => void };
type PoolLike = { connect: () => Promise<Client>; on: (event: "error", f: (e: Error) => void) => unknown };

/** Small on purpose: a save is one short transaction, and the live reader needs the database's connections. */
export const POOL_LIMITS = { max: 3, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000, statement_timeout: 5_000, query_timeout: 6_000 };

export type SavedReadStore = {
  /** Writes the frozen bytes under their id, unless they are there, and returns the bytes the table then holds. `ip`: the caller's address, or a visitor of the site (savedReadCaller), for its share. */
  save: (id: string, body: string, ip?: string) => Promise<string | undefined>;
  /** One read of the table, as the same role. */
  read: (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;
};

/** The store, or null when no write connection is set. Nothing connects until the first save or opening. `dayBytes`: the most new bytes a UTC day takes; `callerBytes`: the most of them from one address. */
export function savedReadStore(env: Record<string, string | undefined> = process.env, dayBytes = SAVED_READ_DAY_BYTES, callerBytes = SAVED_READ_CALLER_DAY_BYTES): SavedReadStore | null {
  const connectionString = env[SAVED_READ_DB_ENV];
  if (!connectionString) return null;
  let pool: PoolLike | null = null;
  const open = () => {
    const p = new pg.Pool({ connectionString, ...POOL_LIMITS, application_name: "nablaz-saved-read" }) as PoolLike;
    // An idle connection that drops is replaced by the next save; without a listener it would end the process.
    p.on("error", () => console.error("saved read: an idle write connection was lost"));
    return p;
  };
  return {
    async read(sql, values = []) {
      const c = await (pool ??= open()).connect();
      let broken = true;
      try {
        const { rows } = await c.query(sql, values);
        broken = false;
        return rows;
      } finally {
        c.release(broken);
      }
    },
    async save(id, body, ip = NO_CLIENT_IP) {
      // The connection string is a secret this reader already holds, and it outlives a restart.
      const caller = callerOf(connectionString, ip, Date.now());
      const c = await (pool ??= open()).connect();
      let broken = true;
      try {
        await c.query("begin read write");
        try {
          const problem = roleProblem((await c.query(ROLE_SQL)).rows[0] as RoleRow | undefined);
          if (problem) throw new SavedReadRoleError(problem);
          await c.query(LOCK_SQL);
          const day = (await c.query(DAY_SQL, [id, caller])).rows[0] as { bytes: string; mine: string; there: boolean };
          const added = day.there ? 0 : Buffer.byteLength(body, "utf8");
          if (added && Number(day.bytes) + added > dayBytes) throw new SavedReadDayFullError("the day's total of new bytes is reached");
          if (added && Number(day.mine) + added > callerBytes) throw new SavedReadShareFullError("this address's share of the day is reached");
          await c.query(INSERT_SQL, [id, body, caller]);
          const back = (await c.query(SELECT_SQL, [id])).rows[0]?.body as string | undefined;
          await c.query("commit");
          broken = false;
          return back;
        } catch (e) {
          await c.query("rollback").then(() => (broken = false), () => {});
          throw e;
        }
      } finally {
        c.release(broken);
      }
    },
  };
}
