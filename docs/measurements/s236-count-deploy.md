# S236: GET /count resume deploy, 2026-12-01

The record of the deploy that put GET /count (PR #51, squash `4bd91cef8d577a726703c29eb4235d14110c5808`) on
`read.nablaz.io`. The raw captures are beside this file, in `s236/`:

- `explain-2026-12-01.txt`: the EXPLAIN gate output, verbatim. The console's private Fly network address is redacted.
- `deploy-timing-2026-12-01.txt`: the timing extract. These are lines selected by pattern from the
  `scripts/fly-log-poll.mjs` capture (URLs were masked at capture), plus the public `/ready` status changes.

The front's caller log (`caller.log`, outside callers' user-agents) was captured but is not committed: it was not
needed here, and the UA list is populated only under R-S221-1.

## What was deployed

| | |
| --- | --- |
| Commit | `4bd91cef8d577a726703c29eb4235d14110c5808` (main), checked out detached, clean tree |
| Form | resume: `flyctl deploy -a nablaz-reader --ha=false --env READER_SCHEMA=deployment-01m89nandm6z68gdjf7nfbbb9k < /dev/null` (flyctl v0.5.13) |
| Image | `registry.fly.io/nablaz-reader:deployment-01M8SD52GMMTG1X6AW33H57NKX` (release 24) |
| Schema | `deployment-01m89nandm6z68gdjf7nfbbb9k`, the live schema; the `reader` views pointed at it before and after |
| Build id | both sides recomputed at deploy time: the schema's `_ponder_meta` `build_id` `fe32cfae51` (throwaway console, read-only), `scripts/bid.mjs 4bd91ce` `fe32cfae51` |

## EXPLAIN gate (before the deploy)

`node scripts/explain.mjs`, 2026-12-01 18:04Z, on the live schema: **verdict PASS**, and one machine
(`850dd3a4113e78`) remained after the console. GET /count's statements, new at S236:

- `external_payments` (~5.08M rows): the one-day chunk count is an Index Only Scan on `external_payments_feed`
  (~14.7k rows estimated). The oldest-item probe is a `Limit 1` on the same index. PASS.
- `external_permissions` (~2.98M rows): the same shapes on `external_permissions_feed` (~7.8k rows estimated). PASS.
- `record_entries` (~4 rows) and `vault_payments` (~1): a small-table Seq Scan, the planner's cost choice. NOTE
  (R-S217-1).

The feed, `?at` and tx-door plans were unchanged: every table of a million rows or more PASSes through its own index.

## Machine env

| When | `config.env` (Fly-set `FLY_PROCESS_GROUP`, `PRIMARY_REGION` and `fly.toml`'s `PORT` omitted) |
| --- | --- |
| Before the deploy (read at deploy time) | `NABLAZ_FEED=on`, `NABLAZ_TX=on`, `READER_SCHEMA=deployment-01m89nandm6z68gdjf7nfbbb9k` |
| After the deploy | `READER_SCHEMA=deployment-01m89nandm6z68gdjf7nfbbb9k` **only**: `NABLAZ_FEED` and `NABLAZ_TX` were dropped |
| After the restore (`machine update`, 18:25:27Z) | `NABLAZ_FEED=on`, `NABLAZ_TX=on`, `READER_SCHEMA=deployment-01m89nandm6z68gdjf7nfbbb9k`, equal to before |

The R-S222-9 post-deploy verify caught the drop. The front's start line read `GET /feed and /count off, GET
/read/:chainId/tx off`. The pass stopped and reported. On the word, the env was restored in the carry-all form,
every value passed explicitly:

```
~/.fly/bin/flyctl machine update 850dd3a4113e78 -a nablaz-reader --env NABLAZ_FEED=on --env NABLAZ_TX=on --env READER_SCHEMA=deployment-01m89nandm6z68gdjf7nfbbb9k --yes < /dev/null
```

Then the front read `GET /feed and /count on, GET /read/:chainId/tx on`. The guest block (performance, 1 CPU,
4096 MB), the image and the schema were unchanged throughout. One machine.

## Timing: two restarts, one window

| UTC | Event |
| --- | --- |
| 18:16:28 | `flyctl deploy` starts (build on Depot, push, rolling update) |
| 18:18:04 | the old process exits; the machine restarts on the new image |
| 18:18:08 | the front starts with the feed, `/count` and the tx door **off** (env dropped) |
| 18:18:18 | `flyctl deploy` exits 0 |
| 18:18:19 | first public non-200 (`/ready` 502, then 503 from 18:18:49) |
| 18:18:26 | `Detected crash recovery build_id=fe32cfae51` |
| (after the deploy) | the env drop is caught by the post-deploy verify; the pass stops and reports |
| 18:25:27 | restore: `machine update`, carry-all env; exit 0 at 18:25:34 |
| 18:25:51 | `Detected crash recovery build_id=fe32cfae51` (the second restart; the first rebuild is discarded) |
| 18:27:29 | `Completed backfill indexing across all chains (7s)` |
| 19:03:15 | `Created database indexes count=32 (35m 46s)` |
| 19:03:16 | `Created database views schema=reader count=18`; Ponder's own `/ready` 200 |
| 19:13:47 | first public `/ready` 200 (head gate, B1: 10m31s after Ponder's `/ready`) |

Window: public `/ready` was non-200 from 18:18:19Z to 19:13:47Z, **55m28s** (30 s polling: the edge is at or
before 19:13:47Z; the ready-watch's own sample read it at 19:14:03Z). Of that, about 7 minutes (18:18 to 18:25) was the
first restart's rebuild, discarded by the second restart. Without the env drop, the window would have been one
rebuild plus the head gate: about 48 minutes from 18:18 by the second restart's own figures (index rebuild 35m46s,
then 10m31s of head gate). Compare S228's 42m42s and S232's 40m45s with the same 32 indexes.

## Post-checks

SE, after the public `/ready` 200:

- `/ready` 200, `/feed?limit=1` 200, the TEST-account `/read/42161/0x8E65…b11c` 200, the tx door with a synthetic
  hash 404 (it is not in the record; the door is on).
- GET /count: HTTP 200, `cache-control: public, max-age=60` (as ruled). `live.ready: true` already at the
  `/ready` edge: 8,168,653 feed items (account 1, grant 3,015,423, payment 5,153,229) through the cutoff
  2026-12-01T18:13:33Z, `countedAt` 19:13:48Z. Per chain: 137 2,999,924; 8453 2,971,140; 42161 2,154,013; 59144
  28,444; 10 15,132. `dated` was served verbatim (16,505,801 facts, 8,057,797 feed items, as of
  2026-11-26T21:53:50Z).
- Refresh: 64 s later the cutoff was 18:14:37Z and the total 8,168,687 (+34). The captured log has no `count:`
  line, so no chunk failed and nothing was logged as uncounted.
- Against S233: +110,856 feed items over about 4.85 days (about 23k a day, against S233's last-30-day 28,375 a day): the same
  order.

CTO, independent pass (reported by the CTO, not re-observed here): GET /count counted through the cutoff
2026-12-01T18:16:35Z; cache headers as ruled; the `dated` block verbatim.

## Gaps, stated

- **The warm-up duration is not measured.** The counter logs no line when its baseline completes. It could start
  only once Ponder's `is_ready` was 1 and the four `*_feed` indexes existed (19:03:16Z), and it was counted by the
  first `/count` read at 19:13:48Z. So the baseline of about 8.17M feed items took at most 10m32s and is hidden
  inside the head-gate window. Its true duration is somewhere in that interval.
- **The env drop is observed once and not explained.** Releases 21 to 23 (2026-11-26) left `NABLAZ_FEED` and `NABLAZ_TX` in
  place: both were present when this deploy read the machine. How those deploys were invoked is not recorded. The
  runbook now treats carry-over as never guaranteed (step 6a).
