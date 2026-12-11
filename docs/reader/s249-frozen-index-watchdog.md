# Frozen-index watchdog (S249 proposal, RULED S249; replay done S250). Not built, not deployed

**Status:** ruled by the CTO in S249 (§6). The replay came first, as ruled, and is done (S250, §5). The in-reader wiring is a separate PR, after the CTO reads the replay. Nothing here runs anywhere yet. It ships with the R-S232-6 reopen pin (`packages/reader/test/unit/head.test.ts`, "R-S232-6 reopen pin (S249)"), which measures the problem it answers: a frozen Linea index reads current for 0-12 s after each observed head advance (13 samples at 1 s), then 503 until the index moves.

## 1. The gap it closes

The readiness gate (`packages/reader/src/api/head.ts`) answers "is the index current against the omnichain frontier". There is one failure it cannot see by design, recorded as an open row since S248:

- **R-S232-6 reopen.** Right after a chain's head advances, the head-advance grace calls a chain current when its index sits exactly on the pre-advance head. A FROZEN index on that block is indistinguishable, at that instant, from a batch that has not logged the next block yet (2026-12-08 01:28:00Z, one sample, live).
- The grace lasts 12 s, and the strict rule and holdGate then take over. The worst case measured in replay is a stopped index reading 503 at most +25 s after the strict rule's sustained 503 (S248 bound).
- What the gate never says is how long the index has not moved at all. `/ready` is a yes/no on lag, sampled. A gate that flaps 200/503 around a frozen index reads as "mostly up" to a 60 s uptime monitor. Sentry 10912822 needs 5 consecutive failures to open an issue.

A watchdog on the index's own progress is independent of the frontier arithmetic, so it catches a freeze whatever the gate's rules do around head advances.

## 2. The rule

Raise ONE alarm when, for some chain C, for more than **180 s** of wall time:

1. **The index has not advanced:** C's indexed block number (Ponder checkpoint, the value `/ready/head` reports as `indexed`) is unchanged; AND
2. **There is work it is not doing:** C's head number (the head cache) is greater than C's indexed number throughout, and has advanced at least once inside the window.

A quiet chain never pages: in a Linea gap no new block exists, so Linea's head equals its indexed block and condition 2 is false, however long the gap. The other chains do not page either: they keep indexing (condition 1 is false), or they wait at Linea's block with head > indexed. That is held position, and it ends when Linea's next block lands. A wait longer than 180 s with head > indexed and no progress is exactly a freeze. A chain whose head stops is the stall detector's case (300 s), not this one.

Clear the alarm when C's indexed number moves again. It is edge-triggered: one alarm per freeze, one clear.

### Why 180 s

| Value | Why not |
|---|---|
| 60 s | Below Linea's measured night gaps (up to ~124 s); pages on normal chain behaviour unless condition 2 is perfect. |
| 120 s | Inside the longest measured Linea gap; no margin. |
| **180 s** | Above every measured gap, well under the 300 s stall limit, so it reports a frozen index while the head stall detector stays quiet. |
| 300 s | Same as the stall limit; adds nothing the gate does not already do for a stalled head. |

## 3. Where it would run (the S249 ruling applies)

- **Not in a Codespace.** S249 standing rule: no soak or watch runs in a Codespace (idle auto-stop at 45 min killed the S249 soak twice).
- **RULED (S249): inside the reader, on the background head refresh** that already reads every chain's head every 10 s (`headCache().start`, S246). It already holds both inputs (indexed checkpoints and heads). The alarm would be a log line and a Sentry event (`captureMessage`, fingerprint per chain), plus a read-only field on `/ready/head`. It would not be a `/ready` status change. The gate stays the gate.
- The rejected alternative, a Sentry cron or metric monitor fed by that log line, is not used.

## 4. What it is not

- Not a change to `/ready`'s answer, the 15 s tolerance, the 12 s grace, holdGate or the stall detector.
- Not a fix for the R-S232-6 reopen. That instant stays unreadable gate-side (S248). The watchdog bounds how long a freeze can hide to 180 s plus one refresh.
- No automatic action: it never restarts, stops or redeploys anything.

## 5. Tests and replay (S250: written and run)

A pure function `frozenIndexWatch(prev, sample, nowMs)` → `{state, alarms}`, unit-tested on:
- a 200 s freeze with the chain's head advancing → one alarm at 180 s, one clear when the index moves;
- a 124 s Linea gap (head and index both still) → no alarm;
- a 200 s Linea gap with the other chains waiting at Linea's block → no alarm on Linea (head = indexed); and on the waiting chains no alarm before Linea's block lands, provided waits stay under 180 s. The replay below must show none of them exceeds it;
- a stalled head (stall detector territory) → no watchdog alarm;
- replay over the S247/S248 captures (`/workspaces/s247-capture`, `/workspaces/s248-capture/exact`) → alarm count on the known Dec 8 live Linea freeze and zero elsewhere.

**S250, done.**
- **Function:** `packages/reader/src/api/frozen-index-watch.ts`, pure and not imported by anything that runs.
- **Tests:** `packages/reader/test/unit/frozen-index-watch.test.ts`, covering every case above, plus:
  - a CONDITION-2 GUARD that fails if "head advanced inside the window" is dropped;
  - a CONSEQUENCE PIN: a held wait past 180 s pages the held chains.
- **Replay:** `docs/measurements/s250-watchdog-replay.mjs`, with its output in `docs/measurements/s250-watchdog-replay.md`.
- **Results:**
  - **0 alarms in all six windows.** The longest held wait was 110 s, and the longest Linea wait 50 s.
  - **The expectation above was wrong.** The "known Dec 8 live Linea freeze" (01:27–01:28Z, and the 04:03Z case) is an ~18–19 s wait after a ~116–120 s Linea gap, not a freeze over 180 s. A 180 s rule cannot fire on it by design. That instant is the R-S232-6 reopen (§4).
  - **Reported, not tuned:** the threshold stays 180 s.

## 6. Rulings (CTO, S249)

- **Rule:** adopted as written in §2:
  - 180 s threshold;
  - condition 2 in its "head > indexed AND head advanced at least once inside the window" form;
  - edge-triggered, one alarm and one clear per freeze.
- **Placement:** inside the reader, on the existing 10 s background head refresh (`headCache().start`). Output is a log line, a Sentry `captureMessage` (fingerprint per chain), and a read-only field on `/ready/head`. It never changes `/ready`'s answer, the 15 s tolerance, the 12 s grace, holdGate or the stall detector.
- **Order:**
  1. Replay over the S247/S248 captures first, and report every firing. Done in S250 (§5): no firing.
  2. Wire it into the reader, in a separate PR, after the CTO reads the replay.
