// The saved read's write connection (src/api/saved-read-store.ts) on Postgres itself (PGlite): the role the migration
// creates can add a saved read and nothing else; a role that can do more is refused before anything is written.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("pg", async () => (await import("./saved-read-pg.ts")).fakePg(() => db));

import { POOL_LIMITS, SAVED_READ_DB_ENV, SAVED_READ_ROLE, SavedReadDayFullError, SavedReadRoleError, SavedReadShareFullError, callerOf, roleProblem, savedReadStore } from "../../src/api/saved-read-store.ts";
import { SAVED_READ_APP_ENV, SAVED_READ_ENV, networksToRead, savedReadEnabled } from "../../src/api/saved-read.ts";
import { asOperator, down, opened, readOnly, role, statements } from "./saved-read-pg.ts";

const MIGRATION = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations/s261-0001-saved-reads.sql"), "utf8");
const URL_SET = { [SAVED_READ_DB_ENV]: "postgres://writer@127.0.0.1:1/db" };
const ID = "a".repeat(64);
const count = async () => (await db.query<{ n: number }>("select count(*)::int as n from public.nablaz_saved_reads")).rows[0]!.n;

beforeAll(async () => {
  db = new PGlite();
  await db.exec("create table public.indexed (id text primary key, n int); create schema live; create table live.rows (id text); create sequence live.ids");
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // run twice: nothing changes
  await readOnly(db);
});
beforeEach(() => {
  role.name = SAVED_READ_ROLE;
});
afterAll(() => db.close());

describe("the write connection", () => {
  it("a read-only session, as the reader's own pool is, cannot save; the write connection can, once, and reads the bytes back", async () => {
    await expect(db.query("insert into public.nablaz_saved_reads (id, body) values ($1, '{}')", [ID])).rejects.toMatchObject({ code: "25006" });
    expect(await count()).toBe(0);
    const s = savedReadStore(URL_SET)!;
    expect(await s.save(ID, '{"a":1}')).toBe('{"a":1}');
    expect(await s.save(ID, '{"a":1}')).toBe('{"a":1}');
    expect(await count()).toBe(1);
    // An id already there keeps its first bytes: the caller sees the difference.
    expect(await s.save(ID, '{"a":2}')).toBe('{"a":1}');
    // The other sessions are still read-only.
    await expect(db.query("insert into public.indexed values ('x', 1)")).rejects.toMatchObject({ code: "25006" });
  });

  it("the role can change nothing else: no other table, no new table or schema, no change to a saved read", async () => {
    const as = (sql: string) =>
      db.transaction(async (t) => {
        await t.exec(`set transaction read write; set local role ${SAVED_READ_ROLE}`);
        await t.exec(sql);
      });
    for (const sql of [
      "insert into public.indexed values ('x', 1)",
      "delete from public.indexed",
      "select * from public.indexed",
      "insert into live.rows values ('x')",
      "select nextval('live.ids')",
      "create table public.mine (id text)",
      "create schema mine",
      "update public.nablaz_saved_reads set body = '{}'",
      "delete from public.nablaz_saved_reads",
      "truncate public.nablaz_saved_reads",
      "drop table public.nablaz_saved_reads",
      "alter table public.nablaz_saved_reads disable trigger all",
    ])
      await expect(as(sql), sql).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|42P01)$/) });
  });

  it("a role that can do more is refused, and nothing is written", async () => {
    const before = await count();
    const refused = async (setup: string, words: RegExp, undo: string) => {
      await asOperator(db, () => db.exec(setup));
      const e = await savedReadStore(URL_SET)!.save("b".repeat(64), "{}").catch((x: unknown) => x);
      expect(e, setup).toBeInstanceOf(SavedReadRoleError);
      expect((e as Error).message).toMatch(words);
      await asOperator(db, () => db.exec(undo));
    };
    const W = SAVED_READ_ROLE;
    await refused(`grant insert on public.indexed to ${W}`, /write to 1 other table/, `revoke insert on public.indexed from ${W}`);
    await refused(`grant update (n) on public.indexed to ${W}`, /write to 1 other table/, `revoke update (n) on public.indexed from ${W}`);
    await refused(`grant create on schema live to ${W}`, /create in 1 schema/, `revoke create on schema live from ${W}`);
    await refused(`grant usage on sequence live.ids to ${W}`, /move 1 sequence/, `revoke usage on sequence live.ids from ${W}`);
    await refused(`grant delete on public.nablaz_saved_reads to ${W}`, /change or remove a saved read/, `revoke delete on public.nablaz_saved_reads from ${W}`);
    await refused(`create role other; grant other to ${W}`, /belongs to another role/, `revoke other from ${W}; drop role other`);
    await refused(`revoke insert on public.nablaz_saved_reads from ${W}`, /may not add/, `grant insert on public.nablaz_saved_reads to ${W}`);
    role.name = "postgres"; // the reader's own kind of role: owner of everything
    await expect(savedReadStore(URL_SET)!.save("b".repeat(64), "{}")).rejects.toThrow(/administrator/);
    expect(await count()).toBe(before);
    role.name = W;
    expect(await savedReadStore(URL_SET)!.save("b".repeat(64), "{}")).toBe("{}");
  });

  it("reads a saved copy back on the same connection: the bytes, none for an id not there, and an error, not an empty answer, when the database is down", async () => {
    const s = savedReadStore(URL_SET)!;
    await s.save(ID, '{"a":1}');
    expect(await s.read("select body from public.nablaz_saved_reads where id = $1", [ID])).toEqual([{ body: '{"a":1}' }]);
    expect(await s.read("select body from public.nablaz_saved_reads where id = $1", ["9".repeat(64)])).toEqual([]);
    down.on = true;
    try {
      await expect(s.read("select 1")).rejects.toMatchObject({ code: "ECONNREFUSED" });
    } finally {
      down.on = false;
    }
  });

  it("rights that could not be read are not taken as none", () => {
    expect(roleProblem(undefined)).toMatch(/could not be read/);
    expect(roleProblem({ may_save: true } as never)).toMatch(/can do more/);
  });

  it("no setting, no store; a store opens no connection before the first save, and DATABASE_URL is never used", async () => {
    expect(savedReadStore({ DATABASE_URL: "postgres://owner@127.0.0.1:1/db" })).toBeNull();
    const [pools, connects] = [opened.pools.length, opened.connects];
    const s = savedReadStore({ ...URL_SET, DATABASE_URL: "postgres://owner@127.0.0.1:1/db" })!;
    expect([opened.pools.length, opened.connects]).toEqual([pools, connects]);
    await s.save(ID, '{"a":1}');
    expect(opened.pools.at(-1)).toMatchObject({ connectionString: URL_SET[SAVED_READ_DB_ENV], ...POOL_LIMITS });
    // Two saves, and one to open a copy meanwhile. The role allows three such readers and one more.
    expect(POOL_LIMITS.max).toBe(3);
    expect(MIGRATION).toMatch(/connection limit 10;/);
  });
});

describe("the daily total of new bytes, over all callers", () => {
  const id = (n: number) => String(n).padStart(64, "0");
  const doc = (n: number) => JSON.stringify("x".repeat(n - 2));
  const today = async () => Number((await db.query<{ n: string }>("select coalesce(sum(octet_length(body)), 0)::text as n from public.nablaz_saved_reads where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'")).rows[0]!.n);
  beforeEach(() => asOperator(db, () => db.exec("truncate public.nablaz_saved_reads")));

  it("is counted in the database, so a restart does not forget it; over it nothing is written, and what is saved stays readable", async () => {
    expect(await savedReadStore(URL_SET, 100)!.save(id(1), doc(60))).toBe(doc(60));
    // A new store is what a restart leaves: it knows nothing but what the database says.
    const after = savedReadStore(URL_SET, 100)!;
    await expect(after.save(id(2), doc(41))).rejects.toBeInstanceOf(SavedReadDayFullError);
    expect(await count()).toBe(1);
    // Exactly at the total is inside it; one byte more is not.
    expect(await after.save(id(3), doc(40))).toBe(doc(40));
    await expect(after.save(id(4), "1")).rejects.toBeInstanceOf(SavedReadDayFullError);
    expect(await today()).toBe(100);
    // Bytes already there are not new ones.
    expect(await after.save(id(1), doc(60))).toBe(doc(60));
  });

  it("counts bytes, not characters", async () => {
    await expect(savedReadStore(URL_SET, 100)!.save(id(1), JSON.stringify("é".repeat(60)))).rejects.toBeInstanceOf(SavedReadDayFullError);
  });

  it("each address has a share of its own, counted in the database: a restart does not forget it, and another address can still save", async () => {
    const one = "203.0.113.1";
    expect(await savedReadStore(URL_SET, 1000, 100)!.save(id(1), doc(60), one)).toBe(doc(60));
    const after = savedReadStore(URL_SET, 1000, 100)!;
    await expect(after.save(id(2), doc(41), one)).rejects.toBeInstanceOf(SavedReadShareFullError);
    expect(await count()).toBe(1);
    expect(await after.save(id(3), doc(40), one)).toBe(doc(40));
    await expect(after.save(id(4), "1", one)).rejects.toBeInstanceOf(SavedReadShareFullError);
    // Bytes already there are not new ones, whoever asks; another address has its own share.
    expect(await after.save(id(1), doc(60), one)).toBe(doc(60));
    expect(await after.save(id(5), doc(100), "203.0.113.2")).toBe(doc(100));
    // The day's total still holds over every address, and is the reason given when both are reached.
    await expect(savedReadStore(URL_SET, 200, 100)!.save(id(6), "1", one)).rejects.toBeInstanceOf(SavedReadDayFullError);
  });

  it("a visitor of the site has a share of its own, whatever address the site calls from", async () => {
    const s = savedReadStore(URL_SET, 1000, 100)!;
    const [a, b] = [`visitor-${"a".repeat(64)}`, `visitor-${"b".repeat(64)}`];
    await s.save(id(1), doc(100), a);
    await expect(s.save(id(2), "1", a)).rejects.toBeInstanceOf(SavedReadShareFullError);
    expect(await s.save(id(3), doc(100), b)).toBe(doc(100));
  });

  it("an address's share starts again with each UTC day", async () => {
    const s = savedReadStore(URL_SET, 1000, 100)!;
    await s.save(id(1), doc(100), "203.0.113.1");
    await asOperator(db, () => db.exec("alter table public.nablaz_saved_reads disable trigger all; update public.nablaz_saved_reads set created_at = created_at - interval '1 day'; alter table public.nablaz_saved_reads enable trigger all"));
    expect(await s.save(id(2), doc(100), "203.0.113.1")).toBe(doc(100));
  });

  it("the address itself is never stored: a keyed hash that changes each day stands for it", async () => {
    await savedReadStore(URL_SET)!.save(id(1), "1", "203.0.113.1");
    const { rows } = await db.query<Record<string, unknown>>("select * from public.nablaz_saved_reads");
    expect(JSON.stringify(rows)).not.toContain("203.0.113");
    expect(rows[0]!.caller).toMatch(/^[0-9a-f]{64}$/);
    const day = (d: string) => Date.parse(`${d}T12:00:00Z`);
    const k = callerOf("secret", "203.0.113.1", day("2026-12-20"));
    expect(callerOf("secret", "203.0.113.1", day("2026-12-20"))).toBe(k);
    expect(callerOf("secret", "203.0.113.1", day("2026-12-21"))).not.toBe(k);
    expect(callerOf("other", "203.0.113.1", day("2026-12-20"))).not.toBe(k);
    expect(callerOf("secret", "203.0.113.2", day("2026-12-20"))).not.toBe(k);
  });

  it("one IPv6 network (/64) is one address, as one connection is given all of it", () => {
    const k = (ip: string) => callerOf("secret", ip, 0);
    expect(k("2001:db8:1:2::1")).toBe(k("2001:0DB8:1:2:ffff:0:0:9"));
    expect(k("2001:db8:1:2::1")).not.toBe(k("2001:db8:1:3::1"));
    expect(k("2001:db8::1")).toBe(k("2001:db8:0:0:5::"));
    expect(k("::ffff:203.0.113.1")).toBe(k("203.0.113.1"));
    expect(k("::ffff:203.0.113.1")).not.toBe(k("::ffff:203.0.113.2"));
  });

  it("starts again with each UTC day", async () => {
    await asOperator(db, () => db.query("insert into public.nablaz_saved_reads (id, body, created_at) values ($1, $2, date_trunc('day', now() at time zone 'utc') at time zone 'utc' - interval '1 second')", [id(9), doc(100)]));
    expect(await savedReadStore(URL_SET, 100)!.save(id(1), doc(100))).toBe(doc(100));
  });

  it("two saves at the same moment cannot both take the last of it: the count is made under a lock, before the write", async () => {
    const asked: string[] = [];
    const s = savedReadStore(URL_SET, 100)!;
    statements.seen = asked;
    try {
      const r = await Promise.allSettled([s.save(id(1), doc(60)), s.save(id(2), doc(60))]);
      expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    } finally {
      statements.seen = null;
    }
    const at = (w: RegExp) => asked.findIndex((q) => w.test(q));
    expect(at(/pg_advisory_xact_lock/)).toBeGreaterThan(-1);
    expect(at(/pg_advisory_xact_lock/)).toBeLessThan(at(/octet_length/));
    expect(at(/octet_length/)).toBeLessThan(at(/^insert/));
    expect(await today()).toBe(60);
  });

  it("the migration gives the count an index to read, so it never scans every saved read", async () => {
    const { rows } = await db.query<{ indexdef: string }>("select indexdef from pg_indexes where tablename = 'nablaz_saved_reads'");
    expect(rows.map((r) => r.indexdef).join("\n")).toMatch(/\(created_at\)/);
  });
});

describe("where saving is on", () => {
  it("off unless the flag is on; on a hosted machine, on only in the app the setting names", () => {
    expect(savedReadEnabled({})).toBe(false);
    expect(savedReadEnabled({ [SAVED_READ_ENV]: "true" })).toBe(false);
    expect(savedReadEnabled({ [SAVED_READ_ENV]: "on" })).toBe(true); // not hosted: a developer's own
    const live = { [SAVED_READ_ENV]: "on", [SAVED_READ_APP_ENV]: "reader-one", FLY_APP_NAME: "reader-one" };
    expect(savedReadEnabled(live)).toBe(true);
    expect(savedReadEnabled({ ...live, FLY_APP_NAME: "another-app" })).toBe(false);
    expect(savedReadEnabled({ [SAVED_READ_ENV]: "on", FLY_APP_NAME: "reader-one" })).toBe(false);
  });

  it("an entry reads its own network; a statement reads each", () => {
    const chains = [{ chainId: 42161 }, { chainId: 8453 }, { chainId: 137 }];
    const q = { subject: "0x", from: null, to: null };
    expect(networksToRead({ ...q, kind: "entry", entry: `a:8453:0x${"ab".repeat(32)}:0:nablaz:record` }, chains)).toEqual([{ chainId: 8453 }]);
    expect(networksToRead({ ...q, kind: "entry", entry: `a:10:0x${"ab".repeat(32)}:0:nablaz:record` }, chains)).toEqual([]);
    expect(networksToRead({ ...q, kind: "statement", entry: null }, chains)).toEqual(chains);
  });
});
