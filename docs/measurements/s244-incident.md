# S244 incident: /ready 503, live index falling behind realtime (2026-12-05)

Read-only throughout: no deploy, restart, stop or console machine. The DB reads ran as short processes on the live
machine over `flyctl ssh console` (no machine created, so the "exactly one machine" check had nothing to verify).
Secrets were checked by name only, and URLs were masked before any line was printed.

## Symptom (CTO read, 2026-12-05 ~15:00Z)

- Public `/ready` 503 `{"ready":false}` throughout 12:57Z–14:57Z (Sentry uptime monitor 10912822, 60 s checks, every
  check failed). There were failures before 12:20Z and one recovery window, 12:42–12:56Z.
- `/live` 200. `/count` 200 with its cutoff ~84 min behind wall clock. `/read` and `/feed` closed to every caller.
- Live app: `nablaz-reader` release 25, build fe32cfae51, machine `850dd3a4113e78`, schema
  `deployment-01m89nandm6z68gdjf7nfbbb9k`. Pre-#57, so it has no `ready/head 503 cause=` line.

## Attribution: `frontier-lag`, all five chains together

The pre-#57 loopback `/ready/head` body names the reason (the front rewrites it to `{"ready":false}`). Read at 15:04:24Z
on the machine:

```
GET /ready 200
GET /ready/head 503 Indexed head is not current: optimism: indexed block 160439484 is 5311 s behind the omnichain
frontier (tolerance 15 s); polygon: … 5310 s …; base: … 5310 s …; arbitrum: … 5311 s …; linea: … 5312 s …
GET /status 200
```

- Ponder's `/ready` returned 200, so the cause is not `ponder-not-ready`.
- `/status` was readable, so it is not `indexed-head-unreadable`.
- Omnichain ordering keeps every chain at one checkpoint (13:35:46Z at 15:04Z), so no single leg lags. By volume,
  Base and Arbitrum carry about 87% of the blocks processed.

## Mechanism: a serial per-block loop slower than block production

Windows of 120 s, measured inside the machine with `docs/measurements/s244-per-block-window.mjs`:

| Window (UTC) | Advance vs realtime | Blocks | Wall ms/block (1) | Busy ms/block (2) | CPU |
| --- | --- | --- | --- | --- | --- |
| 15:06–15:08 | 0.32–0.37x | 460 | 261 | n/a (incident probe) | 9% |
| 15:33–15:35 | 0.48–0.50x | 609 | 197 | mean 194, p50 149, p90 402; duty 94% | 9% |

Over 24.7 min of log capture (15:03–15:28Z, 6,302 blocks), Ponder's own `Indexed block (N ms)` durations sum to 95% of
wall time, at a mean of 193–232 ms per chain. The loop is never idle.

- The five chains together produce about 10 blocks/s. That leaves a per-block budget of about 97 ms (S244 CTO
  threshold).
- The lag grows whenever per-block cost exceeds that budget, and realtime mode has no batch catch-up. Since start
  (2026-12-04T20:27Z) the reader averaged 9.9 checkpoints/s, almost exactly the production rate. It ran at the edge
  of capacity until a modest slowdown tipped it over.
- RPC is cleared: 0 rate-limited answers, 0 new errors in the windows, `eth_getBlockByNumber` 10–43 ms on average.
- The VM is cleared: 92% idle, 0% iowait, 0.6% steal, CPU pressure ~3% (`some`), I/O and memory pressure 0, RSS
  1.96 GB of 4 GB.
- Node is cleared: event-loop lag p99 1.9 ms; GC 312 s over 18.6 h (about 0.5%).

### The half the metrics don't label (S244 member a)

Ponder 0.18.6 `runtime/omnichain.js` runs each realtime block as one transaction. Only some of its steps carry a metric
label (labelled steps are marked †):

1. prefetch
2. `BEGIN`
3. `CREATE TEMP TABLE … ON COMMIT DROP` (DDL)
4. handlers
5. cache flush
6. `commitBlock` (†`commit_block`), one per table, under `Promise.all` on the single transaction connection, so the
   labelled durations overlap
7. †`update_checkpoints`
8. `COMMIT`

The unlabelled statements (`BEGIN`, the temp-table DDL and `COMMIT`) plus the serialised round trips are the half of
the wall time that the labelled metrics did not account for. Measured from the live machine against the same
`DATABASE_URL`:

| Reading | Value |
| --- | --- |
| `select 1` round trip | p50 1.8 ms, mean 5.3 ms, max 59 ms (60 samples) |
| Read-only `begin; select 1; commit` | p50 7.5 ms, **p90 79.6 ms, mean 37.9 ms**, max 135 ms (30 samples) |
| Catalog churn (`pg_class`, `pg_attribute`, `pg_type`, `pg_depend`) | 159 inserts/s and 159 deletes/s, about 37 catalog rows per block: the per-block temp table. It is the 160 deletes/s seen cluster-wide in `pg_stat_database` |
| WAL syncs | 3.9/s, about one per block commit (`synchronous_commit` on, `fdatasync`, no synchronous standby) |
| Postgres load | 25 commits/s, 98.3% buffer hit, 0 temp bytes, 0 deadlocks, no ungranted locks, no blocked pids |

Finding: the cost is intrinsic to the realtime loop's shape: one serial transaction per block, with about 20+ round
trips, a DDL and a durable commit. It is multiplied by a database round-trip latency that is low at the median and
spiky in the tail. Postgres has headroom and nothing is queued (pool queue 0 on all four pools). The loop's ceiling is
set by latency, not throughput.

- -next runs the same loop (same Ponder, same database), so it may inherit the ceiling once it is live. This is the
  reason for the per-block gate member before any DNS act.
- CTO caveat (S244): live's own 18.6 h average was about 101 ms per block (9.9 checkpoints/s) on this same loop and
  database. So 194–261 ms is NOT established as the solo floor. The prime suspect is dual-app catalog churn: both
  apps `CREATE TEMP TABLE` on every block against one shared catalog, which schema-level reads cannot see
  (S197-L5). The gate is therefore measured DUAL, then SOLO (runbook, Cutover tail T3).
- Whether -next's backfill makes the round-trip tail spikier is not measured. Telling apart would take a pause of
  -next, and the ruling was α (no pause).
- Not resolved: `commit_block` is counted about 0.5–0.8 times per block, not once per reorg table (18). It does not
  change the finding.

## -next (nablaz-reader-next) at the time

- Backfill, 77.5–77.9%, indexed to 2026-06-24, served entirely from the RPC cache: 0 live RPC calls in a 6-min window,
  0 errors.
- Its schema writes were 43.9 rows/s, the largest writer, but not shown to starve live.
- Ready ETA 15–30 h. Ponder's own estimate swung 31–306 h within minutes and is not used.

## Disposition (ruled α)

-next runs on untouched, with no pause and no restart of the live machine. The doors reopen at cutover.

## Corrections recorded

- The restart cost quoted in the S244 report (~13 min, "the 2026-11-04 record") was measured with 20 indexes and is
  superseded in this runbook. The figure to plan against for a same-schema restart is 42m42s (S228, 32 indexes). S236
  recorded 55m28s across two restarts, and S242 41m13s. -next has 33 indexes.
- The replaced-schema drop: no single schema is ~81 GB. The four already-replaced schemas total 101.8 GB, the figure of
  record (T6a). Live's 31.7 GB schema drops only after a post-cutover SOLO soak passes (T6b).
- The per-block gate's reading: see the runbook, gate member G2.
