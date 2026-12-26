// The indexes a subject's page reads newest first from: for each of the fourteen (table, column) pairs one index of
// (chain_id, column, block_number, log_index), so a search on one column is read in the page's own order with no sort.
// The DDL is the one Ponder builds from ponder.schema.ts (search-db.ts), run on PGlite.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEMA, openTestDb, type TestDb } from "./search-db";

const PAIRS = [
  ["record_entries", "subject"],
  ["vault_payments", "account"],
  ["external_permissions", "subject"],
  ["external_permissions", "grantee"],
  ["external_permission_events", "subject"],
  ["external_permission_events", "grantee"],
  ["external_payments", "payer"],
  ["external_payments", "payee"],
  ["external_redemptions", "root_delegator"],
  ["external_redemptions", "delegator"],
  ["external_redemptions", "delegate"],
  ["credit_line_events", "party"],
  ["rail_settlements", "authorizer"],
  ["feedbacks", "agent_id"],
] as const;

let t: TestDb;
let defs: { tablename: string; indexname: string; indexdef: string }[];
beforeAll(async () => {
  t = await openTestDb();
  defs = (await t.pg.query(`select tablename, indexname, indexdef from pg_indexes where schemaname = '${SCHEMA}'`)).rows as typeof defs;
}, 60_000);
afterAll(async () => void (await t.close()));
const cols = (d: string) => d.slice(d.lastIndexOf("(") + 1, -1).replace(/"/g, "");

describe("the fourteen page indexes", () => {
  for (const [table, column] of PAIRS)
    it(`${table}.${column}: (chain_id, ${column}, block_number, log_index), and the newest rows read from it with no sort`, async () => {
      const mine = defs.filter((d) => d.tablename === table && cols(d.indexdef) === `chain_id, ${column}, block_number, log_index`);
      expect(mine.map((d) => d.indexname)).toEqual([`${table}_${column}`]);
      // The shorter index it stands for is gone: its two columns lead this one.
      expect(defs.filter((d) => d.tablename === table && cols(d.indexdef) === `chain_id, ${column}`)).toEqual([]);
      const value = column === "agent_id" ? "7" : `'0x${"ab".repeat(20)}'`;
      await t.pg.exec("set enable_seqscan = off");
      const plan = ((await t.pg.query(`explain select * from ${table} where chain_id = 42161 and ${column} = ${value} order by block_number desc, log_index desc limit 101`)).rows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]).join("\n");
      expect(plan).toContain(`Index Scan Backward using ${table}_${column} on ${table}`);
      expect(plan).not.toMatch(/Sort/);
    });

  it("record_entries keeps (chain_id, subject, seq): a subject's record is also read by sequence", () => {
    expect(defs.filter((d) => d.tablename === "record_entries" && cols(d.indexdef) === "chain_id, subject, seq").length).toBe(1);
  });

  it("every index name fits Postgres's 63 characters, and none is twice", () => {
    const names = defs.map((d) => d.indexname);
    expect(names.filter((n) => n.length > 63)).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });
});
