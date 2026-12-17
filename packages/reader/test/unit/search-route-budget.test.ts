// S255 round 2, item 2: one budget per request, through GET /search's handler and its own adapters
// (src/api/search-route.ts, the code src/api/index.ts mounts), over PGlite, with a short deadline so the cases run in
// well under a second each. The slot is taken at admission, before any awaited work; the deadline starts there and
// covers the checkpoint read, the statements and the enrichment; every database read runs under a statement limit no
// longer than the time left. In each case the caller gets the marked refusal within the limit, and the slot is free
// only once the work has stopped.
//
// What PGlite cannot prove (docs/reader/search.md, "What is measured where"): it does not enforce statement_timeout
// (measured S255: a 200 ms limit, a 113 s statement, no cancel). So the slow statement below is Postgres's behaviour
// played by the test (stmtSim): it reads the limit the route set with SET LOCAL in that transaction and cancels the
// statement with 57014 when the limit runs out, never sooner. That the route sets the limit, sets it no longer than the
// time left, and turns the cancel into the marked refusal with the slot released is proven here; that Postgres cancels
// the real statement at that limit, and how long the cancel takes on the replacement database, is measured there
// (scripts/search-preflight.ts --timed).

import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import * as S from "../../ponder.schema.ts";
import { enabledChains } from "../../src/chains";
import { SEARCH_TIMEOUT_HEADER, searchGate } from "../../src/api/search";
import { searchHandler, type SearchReads, type SearchRouteDeps } from "../../src/api/search-route";
import { CURRENT_ACCOUNT_IMPL_LINEAGE } from "../../src/labels";
import { SCHEMA, addr, hash, insert, openTestDb, vaultPaymentRow, type TestDb } from "./search-db";

const AS_OF = 600_000_000;
const DEADLINE_MS = 400;
const SLACK_MS = 150; // timers and PGlite round trips
const DAY = BigInt(Date.parse("2026-06-10T12:00:00Z") / 1000);
const ACCT = addr(0xb0d6);

let t: TestDb;
beforeAll(async () => {
  t = await openTestDb();
  await insert(t, "vault_payments", [vaultPaymentRow({ chainId: 42161, block: 500n, ts: DAY, tx: hash(0x5001), log: 0 }, { account: ACCT })]);
  const evidence = { chainId: 42161, blockNumber: 10n, blockTimestamp: DAY - 1000n, txHash: hash(0x5100), logIndex: 0, reproduce: "x", reproduceGetLogs: "x" };
  await t.db.insert(S.accounts).values({ id: `42161-${ACCT}`, ...evidence, account: ACCT, accountId: hash(1), owner: addr(9), viaFactory: true, viaRegistry: false });
  await t.db.insert(S.implementationHistory).values({ id: "up", ...evidence, account: ACCT, source: "Upgraded", implementation: CURRENT_ACCOUNT_IMPL_LINEAGE[CURRENT_ACCOUNT_IMPL_LINEAGE.length - 1]!.toLowerCase() });
}, 60_000);
afterAll(() => t?.close());

const STATUS = Object.fromEntries(enabledChains().map((c) => [c.name, { number: AS_OF, timestamp: 1_800_000_000 }]));
const CANCEL = () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });

/**
 * Postgres's statement limit, played on PGlite: in each transaction, the last SET LOCAL statement_timeout is the limit;
 * a select whose SQL matches `slow` takes forever and is cancelled (57014) when that limit runs out. With no limit set
 * it is never cancelled (the test then fails by its own timeout: a statement with no limit is the bug).
 */
function stmtSim(slow: RegExp) {
  const seen = { limits: [] as number[], cancelled: [] as { at: number; limit: number }[], slowStarted: 0, open: 0 };
  const transaction = <X>(fn: (tx: SearchReads) => Promise<X>): Promise<X> => {
    seen.open++;
    return t.db.transaction((tx: any) => {
      let limit: number | null = null;
      const watch = (b: any): any =>
        new Proxy(b, {
          get(target, prop) {
            const v = Reflect.get(target, prop);
            if (prop === "then")
              return (ok: any, no: any) => {
                if (!slow.test(target.toSQL().sql)) return target.then(ok, no);
                seen.slowStarted++;
                if (limit === null) return new Promise(() => {}).then(ok, no);
                const l = limit;
                return new Promise((_, rej) => setTimeout(() => (seen.cancelled.push({ at: Date.now(), limit: l }), rej(CANCEL())), l)).then(ok, no);
              };
            if (typeof v !== "function") return v;
            return (...a: unknown[]) => {
              const out = v.apply(target, a);
              return out && typeof out === "object" && typeof out.toSQL === "function" ? watch(out) : out;
            };
          },
        });
      const reads = {
        select: (...a: unknown[]) => watch(tx.select(...a)),
        execute: (q: any) => {
          const m = /set local statement_timeout = (\d+)/.exec(t.db.dialect.sqlToQuery(q).sql);
          if (m) seen.limits.push((limit = Number(m[1])));
          return tx.execute(q);
        },
      };
      return fn(reads as SearchReads);
    }).finally(() => seen.open--);
  };
  return { seen, transaction };
}

function route(over: Partial<SearchRouteDeps> & { gate: ReturnType<typeof searchGate> }) {
  const app = new Hono();
  app.get(
    "/search",
    searchHandler({
      enabled: () => true,
      chains: () => enabledChains(),
      schema: () => SCHEMA,
      status: async () => STATUS,
      transaction: (fn) => t.db.transaction(fn),
      tables: S,
      client: () => ({ getCode: async () => "0x6000" as Hex }),
      deadlineMs: DEADLINE_MS,
      ...over,
    }),
  );
  return app;
}
const ask = async (app: Hono) => {
  const s = Date.now();
  const r = await app.request("http://reader.test/search?chain=42161&from=2026-06-10&to=2026-06-10");
  return { status: r.status, mark: r.headers.get(SEARCH_TIMEOUT_HEADER), body: await r.json(), ms: Date.now() - s };
};
const until = async (f: () => boolean, ms = 1_000) => {
  for (const s = Date.now(); !f() && Date.now() - s < ms; ) await new Promise((r) => setTimeout(r, 5));
  return f();
};

describe("2. one budget per request, from admission (S255 round 2)", () => {
  it("as built: a normal search through the handler answers 200 and frees its slot", async () => {
    const gate = searchGate();
    const r = await ask(route({ gate }));
    expect([r.status, r.body.facts.length]).toEqual([200, 1]);
    expect(gate.running).toBe(0);
  });

  // S257: on fake timers. The route arms two timers at one deadline (the checkpoint read's abort, then the answer's
  // deadline), each from its own Date.now(): on a slow runner the clock could tick between them, the answer's timer fired
  // first, and "aborted" was read before the abort ran (CI, 7ab9f74: 411 ms, expected false to be true). With the clock
  // and timers faked, time moves by exactly the deadline and both fire at it, in the order the route armed them. No
  // database read happens in this case (the checkpoint read is the stub below), so nothing else depends on real time.
  it("a slow checkpoint read: the slot is taken before it, it is aborted at the deadline, the caller gets the marked deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const gate = searchGate();
      let aborted = false;
      let heldDuring = -1;
      const app = route({
        gate,
        status: (_o, signal) => {
          heldDuring = gate.running;
          return new Promise((_, rej) => signal.addEventListener("abort", () => ((aborted = true), rej(signal.reason))));
        },
      });
      const pending = ask(app);
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
      expect([aborted, gate.running]).toEqual([false, 1]); // nothing stopped before the deadline
      await vi.advanceTimersByTimeAsync(1);
      const r = await pending;
      expect([r.status, r.mark, r.body.reason]).toEqual([503, "deadline", "deadline"]);
      expect(r.ms).toBe(DEADLINE_MS); // answered at the deadline, not after it
      expect(heldDuring).toBe(1); // the slot was held while the checkpoint was read
      expect(aborted).toBe(true); // the read itself was stopped, not left running
      expect(gate.running).toBe(0); // and its slot is free once it stopped
    } finally {
      vi.useRealTimers();
    }
  });

  it("a slow enrichment query: it runs under a limit no longer than SEARCH_TIMEOUT_MS; cancelled, it is the marked timeout, never a 200", async () => {
    const gate = searchGate();
    const sim = stmtSim(/from "implementation_history"/);
    const app = route({ gate, transaction: sim.transaction, deadlineMs: 2_000, timeoutMs: 200 });
    const r = await ask(app);
    expect([r.status, r.mark]).toEqual([503, "timeout"]);
    expect(sim.seen.slowStarted).toBe(1);
    expect(sim.seen.cancelled).toHaveLength(1);
    expect(sim.seen.cancelled[0]!.limit).toBeLessThanOrEqual(200);
    expect(r.ms).toBeLessThan(200 + SLACK_MS * 2);
    // The slot is free: the cancelled statement was the last work, and the answer came from its cancel.
    expect(gate.running).toBe(0);
    // Every statement of the search, the enrichment's included, ran under a limit.
    expect(sim.seen.limits.length).toBeGreaterThanOrEqual(4);
    expect(sim.seen.limits.every((l) => l > 0 && l <= 200)).toBe(true);
  });

  it("a slow enrichment query near the deadline: its limit is the time left, so it is cancelled by the deadline and the slot is then free", async () => {
    const gate = searchGate();
    const sim = stmtSim(/from "implementation_history"/);
    const app = route({ gate, transaction: sim.transaction, deadlineMs: DEADLINE_MS, timeoutMs: 3_000 });
    const s = Date.now();
    const r = await ask(app);
    expect(r.status).toBe(503);
    expect(["deadline", "timeout"]).toContain(r.mark);
    expect(r.ms).toBeLessThan(DEADLINE_MS + SLACK_MS);
    expect(await until(() => sim.seen.cancelled.length === 1 && gate.running === 0)).toBe(true);
    // Its limit was the time left (less than the deadline), not SEARCH_TIMEOUT_MS, and it ended by the deadline.
    expect(sim.seen.cancelled[0]!.limit).toBeLessThan(DEADLINE_MS);
    expect(sim.seen.cancelled[0]!.at - s).toBeLessThan(DEADLINE_MS + SLACK_MS);
  });

  it("a blocked provider: the label read is not waited for past the deadline; marked deadline, slot free, no database connection held", async () => {
    const gate = searchGate();
    let asked = 0;
    const sim = stmtSim(/^$/);
    let openWhileAsked = -1;
    const app = route({ gate, transaction: sim.transaction, client: () => ({ getCode: () => ((asked++, (openWhileAsked = sim.seen.open)), new Promise<Hex | undefined>(() => {})) }) });
    const r = await ask(app);
    expect(openWhileAsked).toBe(0); // no transaction, so no connection, is held while the provider is read
    expect([r.status, r.mark]).toEqual([503, "deadline"]);
    expect(r.ms).toBeLessThan(DEADLINE_MS + SLACK_MS);
    expect(asked).toBeGreaterThan(0);
    expect(await until(() => gate.running === 0)).toBe(true);
  });

  it("busy: with every slot taken, one more is refused at once, marked, with nothing read", async () => {
    const gate = searchGate(1);
    const leave = gate.tryEnter()!;
    let read = false;
    const r = await ask(route({ gate, status: async () => ((read = true), STATUS) }));
    leave();
    expect([r.status, r.mark, read]).toEqual([503, "busy", false]);
  });

  it("no checkpoint for a searched chain: {\"ready\":false} marked not-ready, the slot freed", async () => {
    const gate = searchGate();
    const r = await ask(route({ gate, status: async () => null }));
    expect([r.status, r.mark, r.body]).toEqual([503, "not-ready", { ready: false }]);
    expect(gate.running).toBe(0);
  });
});
