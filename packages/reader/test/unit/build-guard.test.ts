// The spend guard's counting (lib/build-guard.ts), over the real SQL of its store on PGlite. The whole start script with
// the guard, a real Postgres and a counted provider is test/unit/build-stop.test.ts.

import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BuildStop, Guard, MAX_STARTS_WITHOUT_PROGRESS, RESERVE_UNITS, UNIT_COST, checkLegs, databaseStore, methodsOf, parseBudget, type Store } from "../../lib/build-guard.ts";

const SCHEMA = "deployment-01test";
let pg: PGlite;
let store: Store;
beforeAll(async () => {
  pg = new PGlite();
  await pg.waitReady;
}, 60_000);
beforeEach(async () => {
  await pg.exec(`drop schema if exists nablaz_build cascade; drop schema if exists "${SCHEMA}" cascade`);
  store = databaseStore((sql, v) => pg.query(sql, v as never) as never, SCHEMA);
});
const stored = async () => Number((await pg.query<{ reserved: string }>("select reserved::text from nablaz_build.spend")).rows[0]!.reserved);
const open = async (budget: number, s = store) => {
  const g = new Guard(s, budget);
  await g.open();
  return g;
};
const LOGS = UNIT_COST.eth_getLogs!;

describe("the count", () => {
  it("adds the price of each method, a batch included, and never lets a request past the budget", async () => {
    const g = await open(150);
    await g.charge(["eth_getLogs"]);
    await g.charge(["eth_getCode", "eth_blockNumber"]);
    expect(g.summary()).toContain("counted 90 of 150 units");
    await g.charge(["eth_getLogs"]); // exactly the budget
    await expect(g.charge(["eth_blockNumber"])).rejects.toThrow("the budget is reached");
    // It has ended: a free request is refused too.
    await expect(g.charge(["eth_chainId"])).rejects.toBeInstanceOf(BuildStop);
  });

  it("many requests at once: the ones let through never add up to more than the budget", async () => {
    const g = await open(LOGS * 25);
    const r = await Promise.allSettled(Array.from({ length: 200 }, () => g.charge(["eth_getLogs"])));
    expect(r.filter((x) => x.status === "fulfilled").length).toBeLessThanOrEqual(25);
    expect(await stored()).toBe(LOGS * 25);
  });

  it("the stored total is never below what was let through, at every request, and at most one reserve above", async () => {
    const g = await open(10_000_000);
    for (let i = 1; i <= 2_500; i++) {
      await g.charge(["eth_getLogs"]);
      if (i % 50 === 0 || i < 3) {
        const s = await stored();
        expect(s).toBeGreaterThanOrEqual(i * LOGS);
        expect(s).toBeLessThanOrEqual(i * LOGS + RESERVE_UNITS);
      }
    }
  });

  it("a planned stop stores the exact total, and the next start goes on from it", async () => {
    const g = await open(1_000_000);
    await g.charge(["eth_getLogs"]);
    await g.close();
    expect(await stored()).toBe(LOGS);
    expect((await open(1_000_000)).summary()).toContain("counted 60 of 1000000 units (eth_getLogs 1)");
  });

  it("after a hard stop the next start counts from the stored total, so the total can only be too high", async () => {
    await (await open(1_000_000)).charge(["eth_getLogs"]);
    expect((await open(1_000_000)).summary()).toContain(`counted ${LOGS + RESERVE_UNITS} of`);
  });
});

describe("it stops when it cannot count", () => {
  it.each([undefined, "", "abc", "1.5", "-1", "1e6", " 5"])("a budget of %j", (raw) => expect(() => parseBudget(raw)).toThrow(BuildStop));
  it.each(["not json", "{}", "[{\"method\":1}]", "null"])("a body it cannot read: %s", (body) => expect(() => methodsOf(body)).toThrow(BuildStop));
  it.each(["eth_getProof", "constructor", "toString"])("a method with no known price: %s", async (m) => {
    const g = await open(1_000_000);
    await expect(g.charge([m])).rejects.toThrow("has no known price");
    await expect(g.charge(["eth_chainId"])).rejects.toBeInstanceOf(BuildStop);
  });
  it("a database that cannot be read or written at the start", async () => {
    await expect(open(1_000_000, { ...store, load: async () => Promise.reject(new Error("postgres://secret")) })).rejects.toThrow("the count could not be read or saved");
  });
  it("a second writer on the same total, even one that saves the same number", async () => {
    const a = await open(100_000_000);
    const b = await open(100_000_000);
    await b.charge(["eth_getLogs"]);
    await expect(a.charge(["eth_getLogs"])).rejects.toThrow("the count could not be read or saved");
  }, 30_000);
  it("a save that failed once, or that failed after it was stored, does not stop it and is not counted twice", async () => {
    for (const storedFirst of [false, true]) {
      let failed = false;
      const g = await open(100_000_000, {
        ...store,
        save: async (p, n) => {
          if (!failed && n.reserved > 1_000) {
            failed = true;
            if (storedFirst) await store.save(p, n);
            throw new Error("connection lost");
          }
          await store.save(p, n);
        },
      });
      await g.charge(["eth_getLogs"]);
      await g.close();
      expect(failed).toBe(true);
    }
    expect(await stored()).toBe(2 * LOGS);
  });
  it("the metered provider on a leg that is not counted", () => {
    const metered = { A: "https://arb.metered.example/k" };
    expect(() => checkLegs(metered, { B: "https://base.metered.example/k" })).toThrow("B uses the metered provider");
    expect(() => checkLegs(metered, { B: "https://base.other.test/k" })).not.toThrow();
    expect(() => checkLegs(metered, { B: "" })).toThrow("not a URL");
  });
});

describe("starts without progress", () => {
  const at = async (c: string) => {
    await pg.exec(`create schema if not exists "${SCHEMA}"; create table if not exists "${SCHEMA}"._ponder_checkpoint (chain_id bigint primary key, safe_checkpoint text); insert into "${SCHEMA}"._ponder_checkpoint values (1, '${c}') on conflict (chain_id) do update set safe_checkpoint = excluded.safe_checkpoint`);
  };
  it("stops after three in a row on one checkpoint; a start after that gets its own three", async () => {
    await at("10");
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < MAX_STARTS_WITHOUT_PROGRESS; i++) await open(1_000);
      await expect(open(1_000)).rejects.toThrow("3 starts in a row made no progress");
    }
  });
  it("progress between starts resets the count", async () => {
    for (let i = 0; i < 8; i++) {
      await at(String(i));
      await open(1_000);
      await open(1_000);
    }
  });
});
