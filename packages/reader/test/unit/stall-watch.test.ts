// S259 B2: the stall alarm on the committed checkpoint and the Sentry cron check-ins (src/api/stall-watch.ts).
// Pure rule first, then one tick of the running watch with every side effect recorded, then the restart record's SQL
// on PGlite, then the envelopes Sentry receives.

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  CAUGHT_UP_SECONDS,
  CHECKIN_MS,
  MONITOR_CONFIG,
  STALL_COUNT_SQL,
  STALL_EXIT_CODE,
  STALL_INSERT_SQL,
  STALL_MS,
  STALL_REALARM_MS,
  STALL_RESTART_CAP,
  STALL_TABLE_SQL,
  STALL_WINDOW_MS,
  caughtUp,
  checkinEnvelope,
  monitorSlug,
  stallEventEnvelope,
  stallTick,
  stallWatch,
  type StallDeps,
  type StallSample,
  type StallState,
} from "../../src/api/stall-watch.ts";

const MIN = 60_000;
const at = (base: Record<string, string | null>, caught = false): StallSample => ({ checkpoints: base, caughtUp: caught });
const CP = { base: "50259047", arbitrum: "496827426" };
const CP2 = { base: "50268408", arbitrum: "496827426" };

/** Feeds samples every 30 s from t=0; returns every action with its time. */
function run(samples: (t: number) => StallSample | null, untilMs: number) {
  let s: StallState | null = null;
  const out: { t: number; kind: string; status?: string; stalledMs?: number }[] = [];
  for (let t = 0; t <= untilMs; t += 30_000) {
    const r = stallWatch(s, samples(t), t);
    s = r.state;
    for (const a of r.actions) out.push(a.kind === "checkin" ? { t, kind: a.kind, status: a.status } : { t, kind: a.kind, stalledMs: a.stalledMs });
  }
  return out;
}

describe("the rule (N = 20 min, re-alarm 30 min)", () => {
  it("N, K and the window are the values named for the CTO", () => {
    expect([STALL_MS, STALL_RESTART_CAP, STALL_WINDOW_MS, STALL_REALARM_MS, STALL_EXIT_CODE, CAUGHT_UP_SECONDS, CHECKIN_MS]).toEqual([20 * MIN, 3, 6 * 60 * MIN, 30 * MIN, 75, 300, 5 * MIN]);
  });

  it("a checkpoint that moves every 3 min (a V3 batch) never stalls, and checks in ok at most every 5 min", () => {
    const out = run((t) => at({ base: String(50259047 + Math.floor(t / (3 * MIN))), arbitrum: "1" }), 120 * MIN);
    expect(out.filter((a) => a.kind === "stall")).toEqual([]);
    const oks = out.filter((a) => a.status === "ok").map((a) => a.t);
    expect(oks.length).toBeGreaterThan(15);
    for (let i = 1; i < oks.length; i++) expect(oks[i]! - oks[i - 1]!).toBeGreaterThanOrEqual(CHECKIN_MS);
    expect(out.filter((a) => a.status === "error")).toEqual([]);
  });

  it("no chain moves while not caught up: nothing at exactly 20 min, the alarm at the next sample, then every 30 min", () => {
    const out = run(() => at(CP), 90 * MIN);
    const stalls = out.filter((a) => a.kind === "stall");
    expect(stalls.map((a) => a.t)).toEqual([20 * MIN + 30_000, 50 * MIN + 30_000, 80 * MIN + 30_000]);
    expect(out.filter((a) => a.status === "error").map((a) => a.t)).toEqual(stalls.map((a) => a.t));
    // Never an ok check-in while stalled: Sentry's monitor sees no "ok" (the dead-man's switch).
    expect(out.filter((a) => a.status === "ok")).toEqual([]);
  });

  it("one chain moving is movement: no stall (the rule is NO chain moves)", () => {
    const out = run((t) => at(t >= 15 * MIN ? CP2 : CP), 34 * MIN);
    expect(out.filter((a) => a.kind === "stall")).toEqual([]);
    const late = run((t) => at(t >= 15 * MIN ? CP2 : CP), 36 * MIN).filter((a) => a.kind === "stall");
    expect(late.map((a) => a.t)).toEqual([35 * MIN + 30_000]);
  });

  it("caught up: unchanged checkpoints for hours never stall, and keep checking in ok", () => {
    const out = run(() => at(CP, true), 6 * 60 * MIN);
    expect(out.filter((a) => a.kind === "stall")).toEqual([]);
    expect(out.filter((a) => a.status === "ok").length).toBe(6 * 12 + 1);
  });

  it("a failed checkpoint read is not movement: a database that stops answering also ends in the alarm", () => {
    const out = run((t) => (t === 0 ? at(CP) : null), 25 * MIN);
    expect(out.filter((a) => a.kind === "stall").map((a) => a.t)).toEqual([20 * MIN + 30_000]);
  });

  it("the stall clears on the first move: ok check-in again, and a later stall alarms afresh", () => {
    const out = run((t) => at(t >= 30 * MIN && t < 31 * MIN ? CP2 : t >= 31 * MIN ? CP : CP), 60 * MIN);
    const kinds = out.map((a) => a.t + ":" + (a.status ?? a.kind));
    expect(kinds).toContain(20 * MIN + 30_000 + ":stall");
    expect(kinds).toContain(30 * MIN + ":ok");
    expect(kinds).toContain(51 * MIN + 30_000 + ":stall");
  });
});

describe("one tick of the running watch", () => {
  function deps(before: number | Error) {
    const calls: string[] = [];
    const d: StallDeps = {
      sample: async () => at(CP),
      restartsFor: async () => {
        if (before instanceof Error) throw before;
        return before;
      },
      recordRestart: async (k) => void calls.push("record " + k),
      report: async (m) => void calls.push("report " + m),
      checkin: async (s) => void calls.push("checkin " + s),
      exit: (c) => void calls.push("exit " + c),
      log: (m) => void calls.push("log " + m),
    };
    return { d, calls };
  }
  const stalled: StallState = { key: JSON.stringify([["arbitrum", "496827426"], ["base", "50259047"]]), movedAt: 0, lastAlarmAt: null, lastOkAt: null };
  const line = "stall watch: no chain's committed checkpoint moved for 21 min while not caught up; checkpoints {\"base\":\"50259047\",\"arbitrum\":\"496827426\"}; ";

  it("under the cap: logs, records the restart, reports, and exits 75", async () => {
    const { d, calls } = deps(1);
    await stallTick(stalled, { ...d, now: () => 21 * MIN });
    expect(calls).toEqual([
      "log " + line + "restart 2 of 3 for these checkpoints in 6 h; exiting 75",
      "record " + stalled.key,
      "report " + line + "restart 2 of 3 for these checkpoints in 6 h; exiting 75",
      "exit 75",
    ]);
  });

  it("at the cap: stays up (no exit, no record), says so, and its check-in says error", async () => {
    const { d, calls } = deps(3);
    await stallTick(stalled, { ...d, now: () => 21 * MIN });
    const stay = line + "3 restarts for these checkpoints in the last 6 h already (cap 3); staying up and alarming every 30 min";
    expect(calls).toEqual(["log " + stay, "report " + stay, "checkin error"]);
  });

  it("the restart record unreadable: restarts anyway, counted as the first", async () => {
    const { d, calls } = deps(new Error("connect ECONNREFUSED"));
    await stallTick(stalled, { ...d, now: () => 21 * MIN });
    expect(calls[0]).toBe("log stall watch: restart record unreadable (connect ECONNREFUSED); counting this as the first");
    expect(calls.at(-1)).toBe("exit 75");
  });
});

describe("the restart record (public.nablaz_stall_restarts)", () => {
  it("counts restarts per app and checkpoints within the window", async () => {
    const db = new PGlite();
    await db.query(STALL_TABLE_SQL);
    await db.query(STALL_TABLE_SQL); // idempotent
    for (let i = 0; i < 3; i++) await db.query(STALL_INSERT_SQL, ["nablaz-reader-v3", "K1"]);
    await db.query(STALL_INSERT_SQL, ["nablaz-reader-next", "K1"]);
    const n = async (app: string, key: string, win: number) => Number(((await db.query(STALL_COUNT_SQL, [app, key, win])).rows[0] as { n: number }).n);
    expect(await n("nablaz-reader-v3", "K1", STALL_WINDOW_MS)).toBe(3);
    expect(await n("nablaz-reader-v3", "K2", STALL_WINDOW_MS)).toBe(0);
    expect(await n("nablaz-reader-next", "K1", STALL_WINDOW_MS)).toBe(1);
    await db.query("update public.nablaz_stall_restarts set at = now() - interval '7 hours' where app = 'nablaz-reader-v3'");
    expect(await n("nablaz-reader-v3", "K1", STALL_WINDOW_MS)).toBe(0);
    await db.close();
  });
});

describe("what Sentry receives", () => {
  it("a check-in upserts the app's cron monitor: every 5 min, alarm 15 min after a missed one", () => {
    const [h, item, body] = checkinEnvelope(monitorSlug("nablaz-reader-v3"), "ok", "a".repeat(32), "nablaz-reader-v3", "2026-12-19T00:00:00.000Z").split("\n").map((l) => JSON.parse(l));
    expect(h).toEqual({ sent_at: "2026-12-19T00:00:00.000Z" });
    expect(item).toEqual({ type: "check_in" });
    expect(body).toEqual({ check_in_id: "a".repeat(32), monitor_slug: "nablaz-reader-v3-checkpoint", status: "ok", environment: "nablaz-reader-v3", monitor_config: MONITOR_CONFIG });
    expect(MONITOR_CONFIG).toMatchObject({ schedule: { type: "interval", value: 5, unit: "minute" }, checkin_margin: 15 });
    expect(monitorSlug(undefined)).toBe("nablaz-reader-checkpoint");
    expect(monitorSlug("Bad Name")).toBe("nablaz-reader-checkpoint");
  });

  it("the stall event: error level, one issue per app, the checkpoints attached, no URL", () => {
    const env = stallEventEnvelope("stall watch: x", { base: "1" }, "nablaz-reader-v3", "b".repeat(32));
    const ev = JSON.parse(env.split("\n")[2]!);
    expect(ev).toMatchObject({ level: "error", logger: "stall-watch", fingerprint: ["reader-stall", "nablaz-reader-v3"], extra: { checkpoints: { base: "1" } } });
    expect(env).not.toMatch(/https?:\/\//);
  });
});

describe("caught up", () => {
  it("needs Ponder ready and every chain within 300 s of its head", () => {
    expect(caughtUp(false, [{ checkpointTs: 100n, headTs: 100n }])).toBe(false);
    expect(caughtUp(true, [{ checkpointTs: 100n, headTs: 400n }])).toBe(true);
    expect(caughtUp(true, [{ checkpointTs: 100n, headTs: 401n }])).toBe(false);
    expect(caughtUp(true, [{ checkpointTs: 100n, headTs: null }])).toBe(false);
    expect(caughtUp(true, [{ checkpointTs: null, headTs: 100n }])).toBe(false);
  });
});

describe("wiring (src/api/index.ts)", () => {
  it("watches _ponder_checkpoint (the committed checkpoint), not the heartbeat", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    const block = src.slice(src.indexOf("// S259 B2:"), src.indexOf("startStallWatch({") + 2000);
    expect(block).toContain("checkpointSql(stallSchema)");
    expect(block).not.toContain("heartbeat");
  });
});
