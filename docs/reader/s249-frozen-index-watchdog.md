# Frozen-index watchdog (S249 proposal, RULED S249; replay done S250). Not built, not deployed

**Status:** ruled by the CTO in S249, with the two classes ruled S250 (§6). The replay came first, as ruled, and is done (S250, §5). The in-reader wiring is a separate PR, after the CTO reads the replay. Nothing here runs anywhere yet. It ships with the R-S232-6 reopen pin (`packages/reader/test/unit/head.test.ts`, "R-S232-6 reopen pin (S249)"), which measures the problem it answers: a frozen Linea index reads current for 0-12 s after each observed head advance (13 samples at 1 s), then 503 until the index moves.

## 1. The gap it closes

The readiness gate (`packages/reader/src/api/head.ts`) answers "is the index current against the omnichain frontier". There is one failure it cannot see by design, recorded as an open row since S248:

- **R-S232-6 reopen.** Right after a chain's head advances, the head-advance grace calls a chain current when its index sits exactly on the pre-advance head. A FROZEN index on that block is indistinguishable, at that instant, from a batch that has not logged the next block yet (2026-12-08 01:28:00Z, one sample, live).
- The grace lasts 12 s, and the strict rule and holdGate then take over. The worst case measured in replay is a stopped index reading 503 at most +25 s after the strict rule's sustained 503 (S248 bound).
- What the gate never says is how long the index has not moved at all. `/ready` is a yes/no on lag, sampled. A gate that flaps 200/503 around a frozen index reads as "mostly up" to a 60 s uptime monitor. Sentry 10912822 needs 5 consecutive failures to open an issue.

A watchdog on the index's own progress is independent of the frontier arithmetic, so it catches a freeze whatever the gate's rules do around head advances.

## 2. The rule (S249; two classes ruled S250)

At each sample (the 10 s head refresh), a chain Q is **QUIET** when its head number equals its indexed number (`head_Q == indexed_Q`): it has nothing to index. Quiet is decided over every chain in the sample. Two classes are then told apart, for each chain C.

**FROZEN, the alarm.** Raise ONE alarm when, for more than **180 s** continuously:

1. **The index has not advanced:** C's indexed block number (Ponder checkpoint, the value `/ready/head` reports as `indexed`) is unchanged; AND
2. **There is work it is not doing:** C's head number (the head cache) is greater than C's indexed number throughout, and has advanced at least once inside the window; AND
3. **No chain is quiet** at any sample of the window. A sample where any chain is quiet RESETS C's frozen window.

Clear it when C's indexed number moves again. It is edge-triggered: one alarm per freeze, one clear.

**HELD, a notice, never a page.** Raise ONE notice when, for more than **180 s** continuously, C's indexed number is unchanged, C's head > indexed, AND some other chain is quiet. The notice names the quiet chain(s) seen in the run. Send ONE held-clear when the run ends: the index moves, head <= indexed, or no chain is quiet. It is edge-triggered like the alarm.

**Why two classes (CTO finding, S250).** In a quiet-chain gap, the chains held behind it meet conditions 1 and 2: index unchanged, head > indexed, head advancing. Under the single-class rule, a Linea gap past ~180 s would page all four as frozen. The first replay's margin was 110 s held against 180 s, over two nights only. Telling the classes apart makes that case a notice, never a page.

**What never fires:**
- **A quiet chain.** Its own head equals its index.
- **A chain whose head stops.** Condition 2 fails. This is the stall detector's case (300 s), not this rule's.

### Why 180 s

| Value | Why not |
|---|---|
| 60 s | Below Linea's measured night gaps (up to ~124 s); pages on normal chain behaviour unless condition 2 is perfect. |
| 120 s | Inside the longest measured Linea gap; no margin. |
| **180 s** | Above every measured gap, well under the 300 s stall limit, so it reports a frozen index while the head stall detector stays quiet. |
| 300 s | Same as the stall limit; adds nothing the gate does not already do for a stalled head. |

## 3. Where it would run (the S249 ruling applies)

- **Not in a Codespace.** S249 standing rule: no soak or watch runs in a Codespace (idle auto-stop at 45 min killed the S249 soak twice).
- **RULED (S249): inside the reader, on the background head refresh** that already reads every chain's head every 10 s (`headCache().start`, S246). It already holds both inputs (indexed checkpoints and heads). Its output is a log line and a read-only field on `/ready/head`, plus later a Sentry event (`captureMessage`, fingerprint per chain) on FROZEN only (rollout below). It is never a `/ready` status change. The gate stays the gate.
- **Rollout (ruled S250, for the wiring PR):**
  1. **Log-only for 7 days:** the log line and the read-only `/ready/head` field, for FROZEN and HELD. **No Sentry event.**
  2. **Then the Sentry event, on FROZEN only,** by a separate CTO ruling after reading the 7 days. HELD never pages.
- The rejected alternative, a Sentry cron or metric monitor fed by that log line, is not used.

## 4. What it is not

- Not a change to `/ready`'s answer, the 15 s tolerance, the 12 s grace, holdGate or the stall detector.
- Not a fix for the R-S232-6 reopen. That instant stays unreadable gate-side (S248). The watchdog bounds how long a freeze can hide to 180 s plus one refresh.
- No automatic action: it never restarts, stops or redeploys anything.
- **Accepted limits (ruled S250):**
  - **A crawling index is not this rule's case.** An index that keeps moving, however slowly, resets the window. Sustained `/ready` 503 covers it (Sentry uptime monitor 10912822).
  - **A restart loop is not this rule's case either.** The index moves or the reader is down, and the same monitor covers it.
  - **A stale head cache can make a chain look quiet,** and a quiet chain turns a real freeze into HELD (a notice) and resets the FROZEN window. A stale head is the 300 s stall detector's case.

## 5. Tests and replay (S250: written and run, two rounds)

**Code:**
- **Function:** `packages/reader/src/api/frozen-index-watch.ts`. `frozenIndexWatch(prev, sample, nowMs)` returns `{state, alarms}`, where alarms are the events `frozen`, `frozen-clear`, `held` and `held-clear`. It is pure and not imported by anything that runs.
- **Tests:** `packages/reader/test/unit/frozen-index-watch.test.ts`. Each case below gives the expected events:

  | Case | Expected |
  |---|---|
  | 200 s freeze, head advancing, no quiet chain | one FROZEN at the first sample past 180 s; one frozen-clear when the index moves |
  | 124 s Linea gap (head and index both still) | nothing |
  | 200 s Linea gap, other chains waiting at Linea's block | nothing on Linea; nothing on the held chains while their wait is under 180 s |
  | **300 s Linea gap** | HELD on the four; no FROZEN, including through the catch-up after Linea's block lands. Replaces round 1's CONSEQUENCE PIN, which paged them. |
  | HELD with more than one quiet chain | names every quiet chain; clears when the index moves |
  | **Real freeze starting during a Linea gap** | FROZEN at 180 s plus one sample after the last quiet sample, not before |
  | Real freeze with no quiet chain | FROZEN, as in round 1 |
  | Stalled head | nothing |
  | **CONDITION-2 GUARD** | fails if "head advanced inside the window" is dropped |

- **Replay:** `docs/measurements/s250-watchdog-replay.mjs` runs over the six captured windows the S247/S248 head-gate replays used, sampled at 10 s. The output is in `docs/measurements/s250-watchdog-replay.md`.

**Round 1 (single class, cc48e19): 0 alarms.**
- The doc's expectation of an alarm on "the known Dec 8 live Linea freeze" was wrong. That instant (01:27–01:28Z, and the 04:03Z case) is an ~18–19 s wait after a ~116–120 s Linea gap. A 180 s rule cannot fire on it by design. It is the R-S232-6 reopen (§4).

**Round 2 (two classes): 0 FROZEN, 0 HELD, as expected.**

| Run | Longest | Where |
|---|---|---|
| Held | 110 s | Dec 8 live, quiet chain Linea |
| Frozen window | 50 s | |

**Reported, not tuned:** the threshold stays 180 s.

## 6. Rulings (CTO, S249 and S250)

- **Rule (S249):** adopted as §2 then stood (single class); refined by the S250 ruling below:
  - 180 s threshold;
  - condition 2 in its "head > indexed AND head advanced at least once inside the window" form;
  - edge-triggered, one alarm and one clear per freeze.
- **Placement:** inside the reader, on the existing 10 s background head refresh (`headCache().start`). Output is a log line, a Sentry `captureMessage` (fingerprint per chain), and a read-only field on `/ready/head`. The Sentry event is staged by the S250 rollout below. It never changes `/ready`'s answer, the 15 s tolerance, the 12 s grace, holdGate or the stall detector.
- **Order:**
  1. Replay over the S247/S248 captures first, and report every firing. Done in S250 (§5): no firing in either round.
  2. Wire it into the reader, in a separate PR, after the CTO reads the replay.
- **S250, after the round 1 replay:**
  - 180 s stands.
  - The two classes, FROZEN and HELD, replace the single-class rule (§2).
  - Rollout is log-only for 7 days, then the Sentry event on FROZEN only, by a separate ruling (§3).
  - The accepted limits are written in §4.
  - The rule stays pure in this PR. The wiring is a separate PR.
