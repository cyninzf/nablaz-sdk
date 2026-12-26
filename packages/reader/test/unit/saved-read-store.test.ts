// The saved read's write connection (src/api/saved-read-store.ts) on Postgres itself (PGlite): the role the migration
// creates can add a saved read and nothing else; a role that can do more is refused before anything is written.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("pg", async () => (await import("./saved-read-pg.ts")).fakePg(() => db));

import { POOL_LIMITS, SAVED_READ_DB_ENV, SAVED_READ_ROLE, SavedReadRoleError, roleProblem, savedReadStore } from "../../src/api/saved-read-store.ts";
import { SAVED_READ_APP_ENV, SAVED_READ_ENV, networksToRead, savedReadEnabled } from "../../src/api/saved-read.ts";
import { asOperator, opened, readOnly, role } from "./saved-read-pg.ts";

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
    expect(POOL_LIMITS.max).toBe(2);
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
