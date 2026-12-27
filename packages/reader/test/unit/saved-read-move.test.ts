// Saved copies carried from one database to another (scripts/carry-saved-reads.ts): every copy arrives as it was, a second
// run adds only what is new, nothing is ever changed on either side, and the narrow role is enough on both.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { carrySavedReads, type Db } from "../../scripts/carry-saved-reads.ts";

const MIGRATION = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations/s261-0001-saved-reads.sql"), "utf8");
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
let from: PGlite;
let to: PGlite;
/** A session of the write role. */
const as = (pg: PGlite): Db => ({ query: (sql, values) => pg.transaction(async (t) => (await t.exec("set local role nablaz_saved_reads_writer"), await t.query(sql, values as unknown[]))) as never });
const add = (pg: PGlite, body: string, at: string, id = sha(body)) => pg.query("insert into public.nablaz_saved_reads (id, body, caller, created_at) values ($1, $2, $3, $4::timestamptz)", [id, body, sha(at), at]);
const rows = async (pg: PGlite) => (await pg.query("select id, body, caller, created_at::text as at from public.nablaz_saved_reads order by id")).rows;

beforeAll(async () => {
  [from, to] = [new PGlite(), new PGlite()];
  for (const pg of [from, to]) await pg.exec(MIGRATION);
});
afterAll(() => Promise.all([from.close(), to.close()]));

describe("the move of saved copies", () => {
  it("each copy arrives with its bytes, its time and its day's share; a second run adds nothing, a third only what came since", async () => {
    for (let i = 0; i < 25; i++) await add(from, JSON.stringify({ i, text: "é" }), `2026-12-2${i % 9}T10:00:00.12345${i % 10}Z`);
    // The new database has copies of its own: one made there, one both have.
    await add(to, '{"own":true}', "2026-12-27T11:00:00Z");
    const shared = (await rows(from))[0] as { id: string; body: string; at: string };
    await add(to, shared.body, shared.at);
    const source = await rows(from);
    expect(await carrySavedReads(as(from), as(to), { page: 10 })).toEqual({ from: 25, carried: 24, there: 1, to: 26 });
    const got = await rows(to);
    for (const r of source) expect(got).toContainEqual((r as { id: string }).id === shared.id ? expect.objectContaining({ body: shared.body }) : r);
    expect(got).toHaveLength(26);
    expect(await rows(from)).toEqual(source);
    expect(await carrySavedReads(as(from), as(to))).toEqual({ from: 25, carried: 0, there: 25, to: 26 });
    await add(from, '{"later":1}', "2026-12-27T12:00:00Z");
    expect(await carrySavedReads(as(from), as(to))).toMatchObject({ carried: 1 });
    expect((await rows(to)).slice().filter((r) => got.some((g) => (g as any).id === (r as any).id))).toEqual(got);
  });

  it("a copy whose bytes are not its address's stops the move with an error that names it, on either side", async () => {
    const forged = "f".repeat(64);
    await add(from, "{}", "2026-12-27T13:00:00Z", forged);
    await expect(carrySavedReads(as(from), as(to))).rejects.toThrow(new RegExp(`old database.*${forged}`));
    await expect(carrySavedReads(as(to), as(from))).rejects.toThrow(new RegExp(`new database.*${forged}`));
    expect((await to.query("select 1 from public.nablaz_saved_reads where id = $1", [forged])).rows).toEqual([]);
  });
});
