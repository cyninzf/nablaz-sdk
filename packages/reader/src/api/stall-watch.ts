// S259 B2 (CTO rulings S259 #4): the stall alarm on the COMMITTED checkpoint, and the dead-man's switch.
//
// What it watches: each chain's latest committed checkpoint in Ponder's _ponder_checkpoint (written in the same
// transaction as a batch's rows, so it moves only when indexing really commits), never the admin heartbeat
// (_ponder_meta heartbeat_at, which Ponder's own timer keeps writing while indexing is frozen: Dec 17-18 on V3).
//
// STALL: for more than STALL_MS no chain's committed checkpoint has moved, while the reader is not caught up (Ponder
// not ready, or some chain's checkpoint more than CAUGHT_UP_SECONDS behind its head's timestamp). Then:
//   1. one Sentry event (when SENTRY_DSN is set) and one log line;
//   2. if fewer than STALL_RESTART_CAP restarts were already made for this same set of checkpoints within
//      STALL_WINDOW_MS, the restart is recorded and the process exits STALL_EXIT_CODE: scripts/reader-start.sh exits
//      non-zero and Fly restarts the machine, which resumes from the checkpoint on the same build;
//   3. otherwise it stays up and alarms again every STALL_REALARM_MS (and its check-ins say "error").
// The restarts are recorded in the database (public.nablaz_stall_restarts), because a Fly machine's root filesystem is
// reset on restart (S259 A1: the probe log was gone) and a restart cap kept in memory would reset with it.
//
// THE DEAD-MAN'S SWITCH (CTO ruling: no HTTP uptime monitor on V3 while autostart is on, since a request would
// restart a stopped machine and hide it): a Sentry cron monitor, upserted by its own check-ins. A check-in "ok" is
// sent at most every CHECKIN_MS while a checkpoint moved since the last one, or while the reader is caught up. A
// stopped, crashed, frozen or looping machine sends none, so Sentry alarms after the monitor's schedule plus its
// margin. Nothing can leave the machine down unannounced: Fly's own cap (restart on-failure, max_retries 10) stops
// the machine silently, and this monitor is what then speaks.
//
// N, K and the window (S259 B2, named for the CTO):
//   STALL_MS 20 min: over six V3 batches (one committed batch every ~3 min 13 s, S258; 3-4 min on 2026-12-19, S259 A3),
//     over Ponder's own retries of a failed batch (RETRY_COUNT 9, 125 ms x 2^i backoff, each attempt re-running the
//     batch), and over a silently dropped connection's own recovery (TCP keepAlive about 12 min with S259 B3, or the
//     kernel's retransmission timeout, about 15 min): the stall alarm is the backstop, not the first responder.
//   STALL_RESTART_CAP 3 in STALL_WINDOW_MS 6 h: one hour of restarts at one checkpoint is enough to tell a stuck
//     batch from a stuck process; 3 stays far under Fly's max_retries 10, leaving 7 for other exits (the Alchemy cap
//     exits of 2026-12-19 used all 10 in 21 minutes). After the cap: up, alarming, never silent.
// In src/api/, which Ponder leaves out of the build id.

/** No chain's committed checkpoint moved for longer than this, while not caught up: a stall. */
export const STALL_MS = 20 * 60_000;
/** How often the checkpoints are read. */
export const STALL_SAMPLE_MS = 30_000;
/** Restarts allowed for one set of checkpoints within STALL_WINDOW_MS; after that the process stays up and alarms. */
export const STALL_RESTART_CAP = 3;
export const STALL_WINDOW_MS = 6 * 3_600_000;
/** While stalled and up (cap reached), the alarm repeats this often. */
export const STALL_REALARM_MS = 30 * 60_000;
/** Ponder's retryable exit code, as the database watchdog uses (src/api/db-watchdog.ts). */
export const STALL_EXIT_CODE = 75;
/** A chain is caught up when its checkpoint's block timestamp is at most this far behind its head's. */
export const CAUGHT_UP_SECONDS = 300;
/** At most one "ok" check-in per this interval. */
export const CHECKIN_MS = 5 * 60_000;
/** The Sentry cron monitor, upserted with every check-in: expected every 5 min, alarm 15 min after a missed one. */
export const MONITOR_CONFIG = {
  schedule: { type: "interval", value: 5, unit: "minute" },
  checkin_margin: 15,
  max_runtime: 1,
  failure_issue_threshold: 1,
  recovery_threshold: 1,
  timezone: "UTC",
} as const;
/** The monitor's slug: one per Fly app (V3 and the serving app each get their own). */
export const monitorSlug = (app: string | undefined) => (app && /^[a-z0-9-]+$/.test(app) ? app : "nablaz-reader") + "-checkpoint";

/** One reading: each chain's committed block number (null when it has no checkpoint row), and whether caught up. */
export type StallSample = { checkpoints: Record<string, string | null>; caughtUp: boolean };
export type StallState = { key: string | null; movedAt: number; lastAlarmAt: number | null; lastOkAt: number | null };
export type StallAction =
  | { kind: "checkin"; status: "ok" | "error" }
  | { kind: "stall"; key: string; stalledMs: number; checkpoints: Record<string, string | null> };

const keyOf = (c: Record<string, string | null>) => JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k]]));

/**
 * Advances the watch by one sample. A failed read is passed as null: nothing moved, time still passes, so a database
 * that stops answering also ends in a stall (the database watchdog may exit first, src/api/db-watchdog.ts).
 */
export function stallWatch(prev: StallState | null, sample: StallSample | null, now: number): { state: StallState; actions: StallAction[] } {
  const s: StallState = prev ? { ...prev } : { key: null, movedAt: now, lastAlarmAt: null, lastOkAt: null };
  const actions: StallAction[] = [];
  let moved = false;
  if (sample) {
    const key = keyOf(sample.checkpoints);
    if (key !== s.key) {
      moved = s.key !== null;
      s.key = key;
      s.movedAt = now;
    }
    if (sample.caughtUp) s.movedAt = now;
  }
  const healthy = sample !== null && (moved || sample.caughtUp);
  if (healthy) {
    s.lastAlarmAt = null;
    if (s.lastOkAt === null || now - s.lastOkAt >= CHECKIN_MS) {
      s.lastOkAt = now;
      actions.push({ kind: "checkin", status: "ok" });
    }
    return { state: s, actions };
  }
  const stalledMs = now - s.movedAt;
  if (stalledMs > STALL_MS && (s.lastAlarmAt === null || now - s.lastAlarmAt >= STALL_REALARM_MS)) {
    s.lastAlarmAt = now;
    actions.push({ kind: "stall", key: s.key ?? "[]", stalledMs, checkpoints: sample?.checkpoints ?? {} });
    actions.push({ kind: "checkin", status: "error" });
  }
  return { state: s, actions };
}

export type StallDeps = {
  sample: () => Promise<StallSample>;
  /** Restarts already recorded for this key within STALL_WINDOW_MS. */
  restartsFor: (key: string) => Promise<number>;
  recordRestart: (key: string) => Promise<void>;
  report: (message: string, checkpoints: Record<string, string | null>) => Promise<unknown>;
  checkin: (status: "ok" | "error") => Promise<unknown>;
  exit: (code: number) => void;
  log: (m: string) => void;
  now?: () => number;
};

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0];

/** One tick of the running watch; resolves to the new state. Never throws. */
export async function stallTick(prev: StallState | null, d: StallDeps): Promise<StallState> {
  const now = (d.now ?? Date.now)();
  const sample = await d.sample().catch((e) => {
    d.log("stall watch: checkpoint read failed: " + firstLine(e));
    return null;
  });
  const { state, actions } = stallWatch(prev, sample, now);
  for (const a of actions) {
    if (a.kind === "checkin") {
      await d.checkin(a.status).catch(() => {});
      continue;
    }
    const minutes = Math.round(a.stalledMs / 60_000);
    const head = "stall watch: no chain's committed checkpoint moved for " + minutes + " min while not caught up; checkpoints " + JSON.stringify(a.checkpoints) + "; ";
    let before: number;
    try {
      before = await d.restartsFor(a.key);
    } catch (e) {
      // The record cannot be read (the database may be the problem): restart anyway. Fly's own cap bounds it, and a
      // machine Fly stops is announced by the cron monitor's missed check-ins.
      before = 0;
      d.log("stall watch: restart record unreadable (" + firstLine(e) + "); counting this as the first");
    }
    if (before < STALL_RESTART_CAP) {
      const line = head + "restart " + (before + 1) + " of " + STALL_RESTART_CAP + " for these checkpoints in " + STALL_WINDOW_MS / 3_600_000 + " h; exiting " + STALL_EXIT_CODE;
      d.log(line);
      await d.recordRestart(a.key).catch((e) => d.log("stall watch: restart not recorded (" + firstLine(e) + ")"));
      await d.report(line, a.checkpoints).catch(() => {});
      d.exit(STALL_EXIT_CODE);
      return state;
    }
    const line = head + before + " restarts for these checkpoints in the last " + STALL_WINDOW_MS / 3_600_000 + " h already (cap " + STALL_RESTART_CAP + "); staying up and alarming every " + STALL_REALARM_MS / 60_000 + " min";
    d.log(line);
    await d.report(line, a.checkpoints).catch(() => {});
  }
  return state;
}

/** Runs stallTick every STALL_SAMPLE_MS (unref'd); returns the stop function. */
export function startStallWatch(d: StallDeps, every = STALL_SAMPLE_MS): () => void {
  let state: StallState | null = null;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void stallTick(state, d)
      .then((s) => (state = s))
      .finally(() => (busy = false));
  }, every);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Caught up: Ponder ready, and each chain's checkpoint timestamp within CAUGHT_UP_SECONDS of its head's. */
export function caughtUp(ready: boolean, chains: { checkpointTs: bigint | null; headTs: bigint | null }[]): boolean {
  if (!ready) return false;
  return chains.every((c) => c.checkpointTs !== null && c.headTs !== null && c.headTs - c.checkpointTs <= BigInt(CAUGHT_UP_SECONDS));
}

// ── persistence: public.nablaz_stall_restarts, one row per stall exit ──
export const STALL_TABLE_SQL =
  "create table if not exists public.nablaz_stall_restarts (id bigserial primary key, app text not null, checkpoints text not null, at timestamptz not null default now())";
export const STALL_COUNT_SQL =
  "select count(*)::int as n from public.nablaz_stall_restarts where app = $1 and checkpoints = $2 and at > now() - ($3::int * interval '1 millisecond')";
export const STALL_INSERT_SQL = "insert into public.nablaz_stall_restarts (app, checkpoints) values ($1, $2)";

// ── Sentry envelopes (no SDK; the envelope endpoint src/r11-report.ts uses) ──
export function checkinEnvelope(slug: string, status: "ok" | "error", checkInId: string, environment: string, sentAt = new Date().toISOString()) {
  return [
    JSON.stringify({ sent_at: sentAt }),
    JSON.stringify({ type: "check_in" }),
    JSON.stringify({ check_in_id: checkInId, monitor_slug: slug, status, environment, monitor_config: MONITOR_CONFIG }),
  ].join("\n");
}

export function stallEventEnvelope(message: string, checkpoints: Record<string, string | null>, app: string, eventId: string, sentAt = new Date().toISOString()) {
  return [
    JSON.stringify({ event_id: eventId, sent_at: sentAt }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      event_id: eventId,
      level: "error",
      platform: "node",
      logger: "stall-watch",
      message: { formatted: message },
      fingerprint: ["reader-stall", app],
      tags: { rule: "stall", app },
      extra: { checkpoints },
    }),
  ].join("\n");
}
