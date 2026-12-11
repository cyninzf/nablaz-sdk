# S250 frozen-index watchdog replay over the S247/S248 captures

Replay of the ruled watchdog (`packages/reader/src/api/frozen-index-watch.ts`; rule in `docs/reader/s249-frozen-index-watchdog.md` §2) over every captured window the S247/S248 head-gate replays used, sampled at the reader's 10 s background head refresh. Read-only: no network, no live reads. Run on 2026-12-11 (S250) from the old Codespace.

## Result (S250 round 2: the FROZEN and HELD classes)

- **0 FROZEN and 0 HELD in all six windows** (9 h 30 min of windows, 3,423 samples, live and -next). This is the ruled expectation.
- **Longest held run: 110 s** (Dec 8 live, 01:25:50Z, quiet chain Linea), the same 110 s as the class-blind wait in round 1. Margin to 180 s: 70 s.
- **Longest frozen window: 50 s** (Dec 8 live, 01:56:20Z). Any quiet chain resets it, and on these captures Linea is quiet at most samples.
- **Round 1** (first pass, single class, PR #68 at cc48e19) gave 0 alarms. The doc's expectation of an alarm on "the known Dec 8 live Linea freeze" was wrong: that instant is an ~18 s wait after a 116 s Linea gap (§Findings). The round 1 output is kept below. **Reported, not tuned.**
- **Not replayable without live reads:** `/workspaces/s248-capture/{live,next,qn}` (Dec 9 11:59–14:41Z). No block-timestamp file covers that span (Linea and anchors end at 2026-12-09 03:55Z / 05:06Z). They were not replayed.

## How it was run

```
S6=/workspaces/s246-capture S7=/workspaces/s247-capture
node --experimental-strip-types docs/measurements/s250-watchdog-replay.mjs \
  --linea $S7/night2-replay/linea-all.jsonl --anchors $S7/night2-replay/anchors-all.jsonl \
  --exact /workspaces/s248-capture/exact/exact-all.jsonl \
  --window dec8-live,$S6/s246c/live/log.txt,2026-12-08T01:00:00Z,2026-12-08T04:19:00Z \
  --window dec8-next,$S6/s246b/next/log.txt,2026-12-08T01:09:45Z,2026-12-08T04:19:00Z \
  --window dec9-live,$S7/night/live/log.txt,2026-12-09T01:45:30Z,2026-12-09T02:24:40Z \
  --window dec9-next,$S7/night/next/log.txt,2026-12-09T01:45:30Z,2026-12-09T02:24:40Z \
  --window night2-live,$S7/night2/live/log.txt,2026-12-09T03:03:00Z,2026-12-09T03:54:39Z \
  --window night2-next,$S7/night2/next/log.txt,2026-12-09T03:03:00Z,2026-12-09T03:54:39Z
```

**Inputs:**
- **Windows:** the S248 QN replay's windows (`/workspaces/s248-capture/replay-qn/`). The Dec 8 -next restart window (01:09:45–01:23:00Z) and the main window (01:23:30Z on) are joined into one continuous run, so the watch carries state across them.
- **Dec 8 Ponder logs:** these are the S246 captures that the S247/S248 replays read: `s246c/live`, and `s246b/next` for -next.
- **Block timestamps:** `/workspaces/s247-capture/night2-replay/{linea-all,anchors-all}.jsonl` and `/workspaces/s248-capture/exact/exact-all.jsonl`.

**Capture caveat, and why it cannot hide a freeze:** the log poller drops lines, so the capture can show an index standing still when it was moving. That only adds events. A real freeze shows as no lines, which still reads as no progress. So zero events over these captures is an upper bound on what the rule would have raised.

## Output, round 2 (verbatim)

### S250 frozen-index watchdog replay (threshold 180 s, 10 s samples, visibility 1.5 s)

#### Windows

| Window | Ponder log | From | To | Samples | Samples with a head unknown |
|---|---|---|---|---|---|
| dec8-live | `/workspaces/s246-capture/s246c/live/log.txt` | 2026-12-08T01:00:00Z | 2026-12-08T04:19:00Z | 1195 | 0 |
| dec8-next | `/workspaces/s246-capture/s246b/next/log.txt` | 2026-12-08T01:09:45Z | 2026-12-08T04:19:00Z | 1136 | 0 |
| dec9-live | `/workspaces/s247-capture/night/live/log.txt` | 2026-12-09T01:45:30Z | 2026-12-09T02:24:40Z | 236 | 0 |
| dec9-next | `/workspaces/s247-capture/night/next/log.txt` | 2026-12-09T01:45:30Z | 2026-12-09T02:24:40Z | 236 | 0 |
| night2-live | `/workspaces/s247-capture/night2/live/log.txt` | 2026-12-09T03:03:00Z | 2026-12-09T03:54:39Z | 310 | 0 |
| night2-next | `/workspaces/s247-capture/night2/next/log.txt` | 2026-12-09T03:03:00Z | 2026-12-09T03:54:39Z | 310 | 0 |

#### Events (FROZEN = the alarm; HELD = a notice)

| Window | Chain | Class | Run start | Fired | Cleared | Duration | Index at | Quiet chain(s) | Next captured block | Longest log silence in run (all chains) |
|---|---|---|---|---|---|---|---|---|---|---|
| (none) | | | | | | | | | | |

#### Per chain: longest runs that did NOT fire

Frozen window: index unchanged, head > indexed, no chain quiet (reset by any quiet sample). Held run: index unchanged, head > indexed, some other chain quiet. Wait: index unchanged and head > indexed, class-blind (the first-pass measure; held waits then were 110 s at most).

| Window | Chain | Frozen | Held | Longest frozen window | at | Longest held run | at | quiet | Longest wait (class-blind) | at |
|---|---|---|---|---|---|---|---|---|---|---|
| dec8-live | optimism | 0 | 0 | 50 s | 2026-12-08T01:56:20Z | 110 s | 2026-12-08T01:25:50Z | linea | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | polygon | 0 | 0 | 50 s | 2026-12-08T01:56:20Z | 110 s | 2026-12-08T01:25:50Z | linea | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | base | 0 | 0 | 50 s | 2026-12-08T01:56:20Z | 110 s | 2026-12-08T01:25:50Z | linea | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | arbitrum | 0 | 0 | 50 s | 2026-12-08T01:56:20Z | 110 s | 2026-12-08T01:25:50Z | linea | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | linea | 0 | 0 | 50 s | 2026-12-08T01:56:20Z | - |  |  | 50 s | 2026-12-08T01:56:20Z |
| dec8-next | optimism | 0 | 0 | 10 s | 2026-12-08T01:55:45Z | 100 s | 2026-12-08T01:25:55Z | linea | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | polygon | 0 | 0 | 10 s | 2026-12-08T01:55:45Z | 100 s | 2026-12-08T01:25:55Z | linea | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | base | 0 | 0 | 10 s | 2026-12-08T01:55:45Z | 100 s | 2026-12-08T01:25:55Z | linea | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | arbitrum | 0 | 0 | 10 s | 2026-12-08T01:55:45Z | 100 s | 2026-12-08T01:25:55Z | linea | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | linea | 0 | 0 | 40 s | 2026-12-08T04:03:15Z | - |  |  | 40 s | 2026-12-08T04:03:15Z |
| dec9-live | optimism | 0 | 0 | 0 s | 2026-12-09T01:46:30Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | polygon | 0 | 0 | 0 s | 2026-12-09T01:46:30Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | base | 0 | 0 | 0 s | 2026-12-09T01:46:30Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | arbitrum | 0 | 0 | 0 s | 2026-12-09T01:46:30Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | linea | 0 | 0 | 0 s | 2026-12-09T01:46:30Z | - |  |  | 0 s | 2026-12-09T01:46:30Z |
| dec9-next | optimism | 0 | 0 | 0 s | 2026-12-09T01:45:40Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | polygon | 0 | 0 | 10 s | 2026-12-09T02:06:50Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | base | 0 | 0 | 0 s | 2026-12-09T01:45:40Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | arbitrum | 0 | 0 | 0 s | 2026-12-09T01:45:40Z | 60 s | 2026-12-09T02:04:30Z | linea | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | linea | 0 | 0 | 10 s | 2026-12-09T01:55:40Z | - |  |  | 10 s | 2026-12-09T01:55:40Z |
| night2-live | optimism | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-live | polygon | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-live | base | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-live | arbitrum | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-live | linea | 0 | 0 | 10 s | 2026-12-09T03:05:40Z | - |  |  | 10 s | 2026-12-09T03:05:40Z |
| night2-next | optimism | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-next | polygon | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-next | base | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-next | arbitrum | 0 | 0 | 0 s | 2026-12-09T03:04:30Z | 50 s | 2026-12-09T03:04:40Z | linea | 50 s | 2026-12-09T03:04:40Z |
| night2-next | linea | 0 | 0 | 10 s | 2026-12-09T03:05:40Z | - |  |  | 10 s | 2026-12-09T03:05:40Z |

## Output, round 1 (single class, cc48e19; verbatim)

### S250 frozen-index watchdog replay (threshold 180 s, 10 s samples, visibility 1.5 s)

#### Windows

| Window | Ponder log | From | To | Samples | Samples with a head unknown |
|---|---|---|---|---|---|
| dec8-live | `/workspaces/s246-capture/s246c/live/log.txt` | 2026-12-08T01:00:00Z | 2026-12-08T04:19:00Z | 1195 | 0 |
| dec8-next | `/workspaces/s246-capture/s246b/next/log.txt` | 2026-12-08T01:09:45Z | 2026-12-08T04:19:00Z | 1136 | 0 |
| dec9-live | `/workspaces/s247-capture/night/live/log.txt` | 2026-12-09T01:45:30Z | 2026-12-09T02:24:40Z | 236 | 0 |
| dec9-next | `/workspaces/s247-capture/night/next/log.txt` | 2026-12-09T01:45:30Z | 2026-12-09T02:24:40Z | 236 | 0 |
| night2-live | `/workspaces/s247-capture/night2/live/log.txt` | 2026-12-09T03:03:00Z | 2026-12-09T03:54:39Z | 310 | 0 |
| night2-next | `/workspaces/s247-capture/night2/next/log.txt` | 2026-12-09T03:03:00Z | 2026-12-09T03:54:39Z | 310 | 0 |

#### Alarms

| Window | Chain | Run start | Alarm | Clear | Frozen for | Frozen at | Next captured block | Longest log silence in run (all chains) |
|---|---|---|---|---|---|---|---|---|
| (none) | | | | | | | | |

#### Per chain: longest wait that did NOT alarm, and held waits

A wait is a run of samples with the index unchanged and head > indexed. "Held" = a non-Linea wait that began while Linea had nothing to index (Linea head = indexed): the omnichain hold behind a Linea gap.

| Window | Chain | Alarms | Longest non-alarming wait | at | Longest held wait (non-Linea) | at |
|---|---|---|---|---|---|---|
| dec8-live | optimism | 0 | 110 s | 2026-12-08T01:25:50Z | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | polygon | 0 | 110 s | 2026-12-08T01:25:50Z | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | base | 0 | 110 s | 2026-12-08T01:25:50Z | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | arbitrum | 0 | 110 s | 2026-12-08T01:25:50Z | 110 s | 2026-12-08T01:25:50Z |
| dec8-live | linea | 0 | 50 s | 2026-12-08T01:56:20Z | n/a |  |
| dec8-next | optimism | 0 | 100 s | 2026-12-08T01:25:55Z | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | polygon | 0 | 100 s | 2026-12-08T01:25:55Z | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | base | 0 | 100 s | 2026-12-08T01:25:55Z | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | arbitrum | 0 | 100 s | 2026-12-08T01:25:55Z | 100 s | 2026-12-08T01:25:55Z |
| dec8-next | linea | 0 | 40 s | 2026-12-08T04:03:15Z | n/a |  |
| dec9-live | optimism | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | polygon | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | base | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | arbitrum | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-live | linea | 0 | 0 s | 2026-12-09T01:46:30Z | n/a |  |
| dec9-next | optimism | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | polygon | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | base | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | arbitrum | 0 | 60 s | 2026-12-09T02:04:30Z | 60 s | 2026-12-09T02:04:30Z |
| dec9-next | linea | 0 | 10 s | 2026-12-09T01:55:40Z | n/a |  |
| night2-live | optimism | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-live | polygon | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-live | base | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-live | arbitrum | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-live | linea | 0 | 10 s | 2026-12-09T03:05:40Z | n/a |  |
| night2-next | optimism | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-next | polygon | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-next | base | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-next | arbitrum | 0 | 50 s | 2026-12-09T03:04:40Z | 50 s | 2026-12-09T03:04:40Z |
| night2-next | linea | 0 | 10 s | 2026-12-09T03:05:40Z | n/a |  |

## Findings

1. **The Dec 8 live "Linea freeze" is an ~18 s wait, not a freeze the watchdog is for.** Captured Linea index lines (`s246c/live/log.txt`) against Linea block timestamps (`linea-all.jsonl`):

   | Instant | Linea gap before it | Next block on chain | Indexed (Ponder time) | Wait with work waiting |
   |---|---|---|---|---|
   | 01:27–01:28Z (R-S232-6 reopen sample, 01:28:00Z) | 32837042 @ 01:25:43 → 32837043 @ 01:27:39 (116 s) | 01:27:39 | 01:27:57.080 | ~18 s |
   | 04:03Z | 32837852 @ 04:01:13 → 32837853 @ 04:03:13 (120 s) | 04:03:13 | 04:03:32.275 | ~19 s |

   In both, Linea's index was at its head for the whole gap (head = indexed, so condition 2 is false). It then indexed the new block about 18–19 s after it existed. A 180 s rule cannot fire on that, and it is not meant to: that instant is the R-S232-6 reopen, which the doc (§4) already says stays unreadable gate-side. The watchdog bounds how long a real freeze can hide, to 180 s plus one refresh. **§5's expectation of an alarm there was wrong.** The replay's "missed freeze" is a mislabel in the doc, not a fault in the rule.
2. **Held waits stay well under 180 s.** (Round 1 text; in round 2 these are HELD runs, a notice, and none reached 180 s.) The longest held wait on the non-Linea chains was 110 s (Dec 8 live, behind the 116 s Linea gap above), and 100 s on -next. The night windows reached 60 s and 50 s. Round 1's unit tests pinned that a held wait **past** 180 s would page all four held chains ("CONSEQUENCE PIN"). The CTO ruled the two classes (S250), and that test is replaced: a 300 s Linea gap now raises HELD on the four, never FROZEN. The longest Linea gap measured in S247/S248 is about 124 s, so the margin is about 56 s against the worst gap on record. No held wait over 180 s was seen.
3. **No extra alarms.** That includes the Dec 8 -next post-restart catch-up (01:09:45–01:23:00Z), where the index was moving throughout.
