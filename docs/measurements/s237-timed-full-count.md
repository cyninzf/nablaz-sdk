# S237: the timed full count

What the full, unchunked counts cost at today's scale, measured once. GET /count (S236,
`packages/reader/src/api/count.ts`) counts feed items in one-day chunks through a settled cutoff. This measures the
same feed population counted whole, one statement per table and no cutoff, and the facts population of S233.

Re-run: `node docs/measurements/s237-timed-full-count.mjs` from the repo root (`--plan` for settings and plans only).
The method, the plan gate and the `/ready` gate are in the script header. The raw output is beside this file, in
`s237/`, with the console's private Fly network address redacted:

- `plan-2026-12-02.txt`: the Phase 1 plan-only run.
- `run-attempt1-2026-12-02.txt`: attempt 1, stopped by the `/ready` gate.
- `logs-after-attempt1-2026-12-02.txt`: the reader's last 100 log lines, read right after attempt 1 stopped.
- `run-attempt2-2026-12-02.txt`: attempt 2, the measurement.

**The measurement's moment is the snapshot, 2026-12-02T14:46:13Z** (attempt 2).

## Method

- **Access.** A throwaway Fly console with the app's `DATABASE_URL` (runbook `docs/runbooks/hosted-read.md`,
  "Ephemeral console with the app's DATABASE_URL", R-S194-7), the `s233-record-size.mjs` form. The live
  deployment schema `deployment-01m89nandm6z68gdjf7nfbbb9k` is read from the `reader` views. After each console,
  exactly one machine remained (`850dd3a4113e78`, started).
- **Session.** As connected, the console's session read `statement_timeout` 0 (no limit), `lock_timeout` 0,
  `idle_in_transaction_session_timeout` 0, `max_parallel_workers_per_gather` 2 and `work_mem` 64MB, on Postgres
  17.11. This is the console's own connection; the reader's read-only pool sets its own 30 s (runbook, Ponder pool
  timeouts). The run used one transaction, `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, with
  `SET LOCAL statement_timeout = '300s'` and `SET LOCAL max_parallel_workers_per_gather = 0` (R-S204-2). Every
  figure comes from one snapshot, and nothing could be written. The cluster's settings were not touched.
- **The bound is a gate.** A statement reaching 300 s would have failed and stopped the run. None came close: the
  slowest took 51.20 s.
- **Populations.** Each population is pulled separately, one statement per table. There are no joins, no CTEs, no
  DISTINCT and no function on an indexed column (the S234 no-join law).
  - **facts**: `count(*)` on each of the 18 onchain tables of `packages/reader/ponder.schema.ts`, the S233 population.
  - **feed items, full history**: GET /count's shapes (`countSql`) with no range, so no settled cutoff. Counts are
    per chain on `external_permissions`, `vault_payments` and `external_payments`, and per chain and `kind_name` on
    `record_entries` (`ACCOUNT_OPENED`, `GRANT_SET`). The kinds follow `src/api/feed.ts`: account, grant (GRANT_SET
    plus external_permissions) and payment (vault_payments plus external_payments).
  - **unsettled feed items**: the same feed shapes over `block_timestamp >= cutoff`. The cutoff follows the S236 rule:
    the earliest chain's indexed block timestamp (`_ponder_checkpoint`) minus 3600 s. This is the moving now-edge
    that GET /count does not yet include.
- **Order.** Statements ran one at a time: the facts pass first, then feed, then unsettled.

## The now-edge: what a full count can and cannot claim

A full count has no settled cutoff. It counts every row indexed at the snapshot, up to each chain's indexed head.
At 14:46:13Z the heads were 2026-12-02T14:46:05Z on all five chains (10, 137, 8453, 42161 and 59144). Rows within
the reorg window of those heads can still be reverted, and new rows land every second. So the full figure is exact
**for this snapshot**, not a settled fact. The unsettled population sizes the moving part: **1,097 feed items**
(0.013% of the total) sat at or after the S236-rule cutoff of 2026-12-02T13:46:05Z. The settled part, through that
cutoff, is 8,187,708. That figure is what GET /count would have counted for the same cutoff at this snapshot.

## Figures (snapshot 2026-12-02T14:46:13Z)

### Totals

| population | count |
|---|---:|
| **facts**, all 18 tables, all chains | **16,694,047** |
| **feed items**, full history (no cutoff, to the indexed heads) | **8,188,805** |
| feed `payment` (vault_payments + external_payments) | 5,165,159 |
| feed `grant` (GRANT_SET + external_permissions) | 3,023,645 |
| feed `account` (ACCOUNT_OPENED) | 1 |
| **unsettled feed items** (`block_timestamp >=` 2026-12-02T13:46:05Z) | **1,097** (grant 459, payment 638) |
| settled feed items (full − unsettled) | 8,187,708 |

### Feed items per chain (full history)

| population: feed items | 10 | 137 | 8453 | 42161 | 59144 |
|---|---:|---:|---:|---:|---:|
| total | 15,225 | 3,007,368 | 2,976,901 | 2,160,798 | 28,513 |
| grant | 8,749 | 1,082,658 | 1,045,861 | 870,939 | 15,438 |
| payment | 6,476 | 1,924,710 | 1,931,040 | 1,289,858 | 13,075 |
| account | 0 | 0 | 0 | 1 | 0 |
| unsettled (≥ cutoff) | 0 | 365 | 359 | 369 | 4 |

### Per-statement wall time and plan

Wall time is the client's elapsed time around each statement. Plans are plain EXPLAIN (no ANALYZE), read in the
same session just before the run. The facts pass was **cold**: it was the first read of each table in this session.
The feed pass was **warm**: `external_permissions` and `external_payments` had just been scanned by the facts pass
through the same `*_feed` indexes. The warm pass was **not measurably faster** (84.54 s against 84.88 s for those two
tables). Why the cache did not help is not established here. One plausible reason is that the index scans are larger
than what stays in shared buffers alongside the reader's own load, but nothing measured that.

| population · table | count | wall | plan |
|---|---:|---:|---|
| facts · external_permissions | 3,023,644 | **50.82 s** | Aggregate ← Index Only Scan `external_permissions_feed` |
| facts · external_payments | 5,165,158 | **34.06 s** | Aggregate ← Index Only Scan `external_payments_feed` |
| facts · external_redemptions | 3,085,693 | **46.56 s** | Aggregate ← Index Only Scan `external_redemptions_chain_id_delegate_index` |
| facts · agent_wallets | 2,371,536 | 10.99 s | Aggregate ← Index Only Scan `agent_wallets_chain_id_agent_id_index` |
| facts · agent_owners | 2,360,200 | 10.26 s | Aggregate ← Index Only Scan `agent_owners_chain_id_agent_id_index` |
| facts · feedbacks | 687,803 | 1.73 s | Aggregate ← Index Only Scan `feedbacks_chain_id_client_index` |
| facts · record_entries | 4 | 0.00 s | Aggregate ← Seq Scan |
| facts · implementation_history | 2 | 0.00 s | Aggregate ← Seq Scan |
| facts · accounts, grants, vaults, vault_fundings, vault_payments, counterparties, factory_accounts | 1 each | 0.00 s | Aggregate ← Seq Scan |
| facts · obligation_pairs, consent_events, credit_line_events | 0 | 0.00 s | Aggregate ← Seq Scan |
| **facts, all 18** | **16,694,047** | **154.4 s** | |
| feed · external_permissions (warm) | 3,023,644 | **51.20 s** | HashAggregate by chain ← Index Only Scan `external_permissions_feed` |
| feed · external_payments (warm) | 5,165,158 | **33.34 s** | HashAggregate by chain ← Index Only Scan `external_payments_feed` |
| feed · record_entries | 2 | 0.01 s | HashAggregate ← Seq Scan |
| feed · vault_payments | 1 | 0.00 s | HashAggregate ← Seq Scan |
| **feed items, full** | **8,188,805** | **84.6 s** | |
| unsettled · external_permissions | 459 | 0.02 s | HashAggregate ← Index Only Scan `external_permissions_feed` (range) |
| unsettled · external_payments | 638 | 0.00 s | HashAggregate ← Index Only Scan `external_payments_feed` (range) |
| unsettled · record_entries, vault_payments | 0 | ≤ 0.01 s | HashAggregate ← Seq Scan |
| **unsettled** | **1,097** | **0.0 s** | |

The statements ran from 14:46:14Z to 14:50:14Z, **239.0 s** of statement wall time in total. Every plan passed the
gate: each node was a scan of the statement's own table, or an aggregate over it.

`external_permissions` (3.0M rows) took longer than `external_payments` (5.2M rows), both cold and warm. The plans
do not say why: they are plain EXPLAIN, so they show no heap fetches or buffers. Not established.

## What this sizes

- **A full feed count costs about 85 s, every time.** That is two index-only scans of 51 s and 33 s, and the warm
  re-run was no faster. That is roughly 3× the read-only pool's 30 s `statement_timeout`, and it ran on a separate
  session. So a full count cannot be served per request, and cannot run from the reader's own read-only pool at all.
  GET /count's design stands: a chunked baseline, then increments of about a minute of chain time. The S236 baseline
  of about 8.17M items finished within 10m32s, as an upper bound inside the head gate (`s236-count-deploy.md`, Gaps).
- **For the homepage live-count wire.** The figure to wire is GET /count's `live` total, served from memory with
  `max-age=60`. A full count is a 1.5-minute (feed) or 2.5-minute (facts) background job. It is not a request-path
  number.
- **The facts population** (all 18 tables) costs 154 s cold. Three tables of about 3M rows each take 35–51 s.

## Dated series

| source | moment | population | figure |
|---|---|---|---:|
| S233, `docs/measurements/s233-record-size.md` | snapshot 2026-11-26T21:53:50Z | facts, 18 tables | 16,505,801 |
| S233, same | same | feed items, full (no cutoff) | 8,057,797 |
| S236 GET /count `live`, `docs/measurements/s236-count-deploy.md` (Post-checks) | settled cutoff 2026-12-01T18:13:33Z (countedAt 19:13:48Z) | feed items, settled | 8,168,653 |
| S237, this document | snapshot 2026-12-02T14:46:13Z | facts, 18 tables | 16,694,047 |
| S237, this document | same | feed items, full (no cutoff) | 8,188,805 |
| S237, this document | settled cutoff 2026-12-02T13:46:05Z | feed items, settled (full − unsettled) | 8,187,708 |

Growth, comparing like populations:

- **Facts, S233 → S237**: +188,246 in 5.703 days, about **33,000 a day**. S233 measured 49,736 a day over the last
  30 days and 52,833 over the last 7. The S233 rates are by block time over windows before its snapshot. This is a
  difference of two snapshots, so the two are not the same measure.
- **Feed items, full, S233 → S237**: +131,008 in 5.703 days, about **22,970 a day**. S233 measured 28,375 a day over
  the last 30 days.
- **Feed items, settled, S236 → S237**: +19,055 between the two cutoffs (19.54 h of chain time), about **23,400 a
  day**. S236 itself measured about 23k a day against S233.

## /ready events during the run

The `/ready` gate read `https://read.nablaz.io/ready` with `x-nablaz-caller: se` before each statement, 5 s into it
and every 20 s after, and after it. The Codespace also read it before and after each console.

### Attempt 1: stopped (14:40:41Z snapshot)

The run stopped six statements into the facts pass. All six were 1-row or empty tables, each taking 0.00 s, so no
large scan had started.

| statement | `/ready` before | `/ready` after |
|---|---|---|
| (Codespace, before the console) | 14:40:16Z 200 | |
| (in-console, before the run) | 14:40:42Z 200 | |
| facts · record_entries (4) | 14:40:42Z 200 | 14:40:47Z 200 |
| facts · obligation_pairs (0) | 14:40:47Z 200 | 14:40:52Z 200 |
| facts · consent_events (0) | 14:40:52Z 200 | 14:40:57Z 200 |
| facts · accounts (1) | 14:40:57Z 200 | 14:41:02Z 200 |
| facts · grants (1) | 14:41:02Z 200 | 14:41:07Z 200 |
| facts · vaults (1) | 14:41:07Z 200 | **14:41:12Z 503** → STOP |
| (Codespace, after the console) | | 14:41:12.9Z **503** |
| (manual read) | | 14:41:20Z 200; `/live` 200 |

- **Duration.** The 503 lasted **at most about 8 s by these samples**.
- **Machine.** The machine did not restart: same image, last updated 2026-12-01T18:25:30Z.
- **Timing defect in attempt 1.** That version of the script waited out the watcher's 5 s sleep before its "after"
  reading, so each "after" in attempt 1 is about 5 s after its statement ended. This was fixed for attempt 2: the
  sleep is cut short.
- **Likely cause, not proven: the head-gate flap class** (runbook "GET /ready is index readiness": B1, R-S232-2,
  R-S232-6), not load from this run. Three things point that way. The statements around it were trivial. The
  reader's log shows a catch-up burst at **14:41:16–17Z**: dozens of blocks indexed across all five chains within
  about a second (`s237/logs-after-attempt1-2026-12-02.txt`). And `/ready` 503s whenever a chain's indexed block is
  more than 15 s behind the frontier. The log window starts at 14:41:16Z, so it does not reach 14:41:12Z itself.
- **This class is rare residual.** The runbook records the release-21 watch (R-S232-2, before the grace) at 1/31
  non-200. The post-R-S232-6 30-minute public watch read **0/31**: 60 s samples, 2026-11-26 20:03:55Z to 20:33:55Z
  (`/workspaces/captures/s232-deploy2/watch30.txt`, a Codespace capture outside the repo, of the deploy started
  19:23:02Z, after #45 merged). So this is not the old ~2%.

### Gate change between the attempts (by word, not self-relaxed)

After attempt 1 the pass stopped and reported. The gate was then re-specified by word.

- **Cancel stays unconditional.** On any `/ready` non-200, a running statement is cancelled at once
  (`pg_cancel_backend`).
- **Probe.** `/ready` and `/live` are then probed every second for up to 20 s.
- **Resume.** If `/ready` recovers inside 20 s and `/live` stays 200 throughout, the event is classified as the
  head-gate flap class, logged, and the run resumes from the next statement. A cancelled statement re-runs from
  scratch, under a SAVEPOINT so the snapshot holds.
- **Stop.** The run stops for good if `/ready` does not recover, if `/live` goes non-200, or on a second event.
- **Budget.** At most one cancelled-statement re-run.

### Attempt 2: the measurement (14:46:13Z snapshot), zero events

**Every `/ready` reading was 200. No statement was cancelled and nothing was re-run.**

| statement | before | during | after |
|---|---|---|---|
| (Codespace, before the console) | 14:45:58Z 200/125ms | | |
| (in-console, before the run) | 14:46:14Z 200/378ms | | |
| facts · 11 small tables (record_entries … factory_accounts) | 14:46:14Z 200 ×11 (16–28ms) | – | 14:46:14Z 200 ×11 (17–36ms) |
| facts · external_permissions | 14:46:14Z 200/18ms | 14:46:19Z 200/19ms, 14:46:39Z 200/37ms, 14:46:59Z 200/21ms | 14:47:05Z 200/22ms |
| facts · external_payments | 14:47:05Z 200/14ms | 14:47:10Z 200/31ms, 14:47:30Z 200/20ms | 14:47:39Z 200/35ms |
| facts · external_redemptions | 14:47:39Z 200/11ms | 14:47:44Z 200/23ms, 14:48:04Z 200/37ms, 14:48:24Z 200/25ms | 14:48:26Z 200/19ms |
| facts · credit_line_events | 14:48:26Z 200/15ms | – | 14:48:26Z 200/13ms |
| facts · feedbacks | 14:48:26Z 200/24ms | – | 14:48:27Z 200/14ms |
| facts · agent_wallets | 14:48:27Z 200/15ms | 14:48:32Z 200/23ms | 14:48:38Z 200/22ms |
| facts · agent_owners | 14:48:38Z 200/14ms | 14:48:44Z 200/23ms | 14:48:49Z 200/19ms |
| feed · record_entries | 14:48:49Z 200/18ms | – | 14:48:49Z 200/17ms |
| feed · external_permissions | 14:48:49Z 200/12ms | 14:48:54Z 200/38ms, 14:49:14Z 200/21ms, 14:49:34Z 200/20ms | 14:49:40Z 200/28ms |
| feed · vault_payments | 14:49:40Z 200/12ms | – | 14:49:40Z 200/12ms |
| feed · external_payments | 14:49:40Z 200/16ms | 14:49:45Z 200/22ms, 14:50:05Z 200/28ms | 14:50:14Z 200/54ms |
| unsettled · 4 tables | 14:50:14Z 200 ×4 (15–19ms) | – | 14:50:14Z 200 ×4 (14–19ms) |
| (Codespace, after the console) | | | 14:50:15Z 200/39ms |

Around the statements, `/ready` answered in 11–54 ms. The two pre-run reads took 378 ms (the console's first fetch) and
125 ms (from the Codespace). Per-statement readings are in
`s237/run-attempt2-2026-12-02.txt`.

## Gaps, stated

- **One run.** The wall times are a single sample each, so there is no variance.
- **The effect on serving latency beyond `/ready` was not measured.** `/ready` answers from the reader's head cache
  and Ponder's readiness, so it shows readiness, not query latency on `/read` or `/feed` during the scans.
- **No ANALYZE.** The plans are estimates. Buffer hits and heap fetches were not read, so the cold-versus-warm result
  and the `external_permissions`-versus-`external_payments` ordering are observed, not explained.
- **Per-chain facts were not counted.** The facts population is `count(*)` per table. Per-chain splits are given only
  for feed items.
