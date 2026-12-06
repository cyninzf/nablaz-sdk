// R-S245-1 (S245): DATED READS, the degraded mode of the public read doors. The law moved from "say nothing when stale"
// to "NEVER CLAIM CURRENT WHEN STALE": a reader whose index WAS current and has fallen behind the head gate
// (src/api/head.ts, GET /ready/head) may answer GET /read/:chainId/:address, GET /feed and GET /count from its last
// settled checkpoint instead of 503, and every such answer says so:
//
//   body (the contract):  top level  "current": false  and  "asOf": "<YYYY-MM-DDTHH:MM:SSZ>", first in the object, the
//                         rest of the body unchanged;
//   headers (code-only clients, never the contract):  nablaz-current: false  and  nablaz-as-of: <the same asOf>;
//   cache-control: no-store (no cache may hold a dated answer past the reader's recovery).
//
// asOf is COMPUTED from the data's own checkpoint, never the clock and never asserted: the indexed block timestamp the
// answer was read at (Ponder's /status, the same read that sets asOfBlock), for /feed the earliest of the served
// chains' (everything at or before it is indexed on every chain), for /count the live count's own cutoff (every item
// before it is counted). The S244 /count answer (a "live" block counted through a cutoff ~84 min behind, nothing
// saying so) is the counterexample.
//
// Which reader may date (DATABLE): Ponder's own /ready is 200 (is_ready = 1: the backfill reached the head once, and it
// persists across restarts, so a reader that WAS current) AND every enabled chain has a checkpoint in /status; the
// head gate's only failure is then frontier-lag (or a stalled or unread head). Anything else (a fresh deploy
// mid-backfill, an index rebuilding after a crash, /status unreadable) stays 503 {"ready":false}: nothing to date.
// GET /ready and /ready/head are unchanged: same status, same body. The cutover gate is untouched (DNS moves on true
// readiness only); this is never a tolerance edit.
//
// The wire, loopback only (the reader listens on 127.0.0.1; only the front reaches it):
//   - /ready/head's 503, when datable, carries GATE_HEADER: GATE_DATED. The front's public /ready never relays it.
//   - The front, on that answer, relays the read with SERVE_HEADER: SERVE_DATED; the reader's handler then labels the
//     answer from the checkpoint it read at. Without SERVE_HEADER every handler answers byte for byte as before.
// The front's copies of these names: packages/mcp/src/server.ts (a test there holds them equal).

import type { IndexedBlock } from "./head";
import type { LiveCount } from "./count";
import { utcOf } from "./utc";

/** On a loopback /ready/head 503: the reader is datable (above). */
export const GATE_HEADER = "x-nablaz-gate";
export const GATE_DATED = "dated";
/** On the front's loopback relay of a read: answer dated, from the checkpoint read at. */
export const SERVE_HEADER = "x-nablaz-serve";
export const SERVE_DATED = "dated";
/** Response headers of a dated answer (L4: the body is the contract, these are its echo). */
export const CURRENT_HEADER = "nablaz-current";
export const AS_OF_HEADER = "nablaz-as-of";
export const DATED_CACHE_CONTROL = "no-store";

/** The top-level staleness members of a dated body, in this order, before the answer's own members. */
export type Dated = { current: false; asOf: string };

/** DATABLE (above): Ponder ready and a checkpoint on every enabled chain. */
export function datable(ponderReady: boolean, status: Record<string, IndexedBlock> | null, chainNames: string[]): boolean {
  return ponderReady && status !== null && chainNames.length > 0 && chainNames.every((n) => status[n] !== undefined);
}

/**
 * The served checkpoint's time: the earliest indexed block timestamp of the chains the answer was read at, as UTC.
 * Null when any is missing or not a valid time: then there is nothing to date and the answer is 503.
 */
export function servedAsOf(indexed: (IndexedBlock | undefined)[]): string | null {
  if (!indexed.length || indexed.some((b) => b === undefined)) return null;
  return utcOf(Math.min(...indexed.map((b) => b!.timestamp)));
}

/** The front asked for a dated answer. */
export const datedRequested = (serveHeader: string | undefined | null) => serveHeader === SERVE_DATED;

/** The dated headers (content-type is the handler's). */
export const datedHeaders = (asOf: string): Record<string, string> => ({
  "cache-control": DATED_CACHE_CONTROL,
  [CURRENT_HEADER]: "false",
  [AS_OF_HEADER]: asOf,
});

/** A dated answer: current:false and asOf first, the body's own members after, unchanged. */
export function datedBody<T extends object>(body: T, asOf: string): Dated & T {
  return { current: false, asOf, ...body };
}

/**
 * GET /count dated: only a counted live population has a checkpoint to date (its cutoff). A warming count has
 * none: null, and the door answers 503 {"ready":false}.
 */
export function datedCountAsOf(live: LiveCount): string | null {
  return live.ready ? live.asOf.cutoffUtc : null;
}
