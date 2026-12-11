# Record V3 reader: reindex and cutover runbook (S250)

**Status: NOT EXECUTED.** Nothing below has run. Every act waits for its own word. The vehicle is #65 (stacked on #64),
build id `cc5e732db6` at #65's head, and it is a **full reindex**: it moves Ponder's build id, so the build indexes into
a new schema from scratch, never a resume (`hosted-read.md`, "Resuming a schema").

The order of record (record-v3.md §R3-8): **the reader serves both emitters before V3 takes writes.** The V3 deploy
(Ledger acts L1–L3) can land before this reindex finishes. Entries written onchain before the cutover are not lost: the
V3 build indexes V3 from its start block. They are only not yet served on `read.nablaz.io`. The hosted write door
(R-S250-1, the off-chain launch cap) stays closed to V3 until step 9 here passes.

Standing rules this runbook keeps:

- **S244: a backfill never shares the serving database.** The V3 build runs on its own Fly app AND its own Postgres
  cluster. It never connects to the serving cluster, and does not even read from it (the RPC cache comes from the
  off-platform dump, step 3).
- **CLAUDE.md:** any expectation mismatch in front of an act STOPS the pass and is reported. No gate is relaxed in the
  same pass.
- R-S208-1: no duration is carried as a constant. The figures in "Duration" are measured points used to plan; the
  dispatch-time estimate is computed per chain.

## 0. What is serving today, and what this does not touch

- `read.nablaz.io` → CNAME `nablaz-reader-next.fly.dev`. Cut S249 (Dec 10, T4.3), build `d34ee21008`, on the serving
  Postgres cluster `nablaz-reader-db`. Re-read all of it at dispatch: `flyctl status -a nablaz-reader-next`, the
  CNAME (`resolveCname('read.nablaz.io')`), and `_ponder_meta` `build_id` of its schema.
- `nablaz-reader` (the old app) is stopped and held (S249 T5), its schema `deployment-01m89nandm6z68gdjf7nfbbb9k`
  kept as its rollback (T6b not yet run). Nothing here touches it.
- `nablaz-reader-next` keeps serving V2 (and v1, the external sources) untouched for the whole backfill. Its image,
  its machine env, its schema and its database are not changed by any step before step 9. It has no V3 source (its
  build predates #65), so `/read` on `read.nablaz.io` says nothing about V3 until the cutover.

## 1. What must be known first

| # | Fact | Where it comes from | Gate |
|---|---|---|---|
| K1 | The V3 record address | the deploy: L2's CREATE2 lands at `0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8` (deploy sheet §3; reproduced independently S250 from a local build of `b537f8b`, init-code hash `0xc51e980f…e1f0e28d`) | the reader's configured address (`src/chains.ts`) equals it; else STOP |
| K2 | The record's runtime code | `cast codehash 0xCB8f…7fF8` after L2 | equals `0x242d6c0277f504a37b6509b34f6d0f9dc729a44bbcd89b192910b21eb4dcbf6e` (sheet §4); else STOP |
| K3 | The V3 start block | Path A or Path B below | `startBlock` ≤ L2's block number |
| K4 | The build id of the commit to deploy | `node scripts/bid.mjs <commit>` (packages/reader, the ten RPC names set to any URL) | equals that commit's `build-id.test.ts` pin |
| K5 | The commit to deploy | main after #64 and #65 merge (each on its own word), or #65's head on the word | its checks green |
| K6 | The newest off-platform dump | the backup host's `$BACKUP_DIR` (`hosted-read.md`, "Database backup") | dated within 48 h and `pg_restore --list <dump> \| grep ponder_rpc_cache_1` lists the schema; else STOP (see step 3's fallback) |

**K3, the start block. Two paths; the CTO picks.**

- **Path B (the plain one): start = the deploy block.** After L2 lands, set `RECORD_V3_PLACEHOLDER.startBlock` to L2's
  block and `deployed: true` in `src/chains.ts`, re-pin the build id (one commit, it moves the id), and start the
  build. The reindex starts only after tonight's deploy, so the cutover is about a day and a half after it (Duration).
- **Path A (starts today): start = 531,718,896, already in #65.** A CREATE2 address carries only the code whose init
  code hashes to it, so no log can exist there before L2, and indexing from an earlier block is exact (it scans under
  1 M Arbitrum blocks for one address: cheap). Two facts make it safe: a stranger front-running L2 deploys the same
  code (sheet §5, hazard 2), and before L3 only the Ledger can initialize. **What Path A needs first:** the `deployed`
  flag must leave `src/chains.ts`, because that file is hashed into the build id. Today the flag only drives the
  `/read` note "(placeholder address, not deployed)". Moving it to the API layer (`src/api/`, outside the id; for
  example, the API reads `eth_getCode` at the address at the read's block) makes the build id final BEFORE the deploy.
  That is a code change to #65, not made: it waits for the word. With it, the build indexes today, and the cutover can
  follow tonight's deploy as soon as the cutover gate (step 8) passes. If the deploy does not happen, or `src/record`
  changes again (the address moves), Path A's build is discarded and nothing served changed.

## 2. Where it runs

- **App:** a new Fly app (proposed name `nablaz-reader-v3`; the CTO names it), region `iad`, from the root `Dockerfile`
  and `fly.toml` (one machine, VM size from `fly.toml`, R-S222-9). Same start script, same two doors (reader and MCP
  front).
- **Database:** a new Fly Managed Postgres cluster, its own, sized no smaller than the serving cluster after the S246
  resize (the plan that brought the realtime loop to ~22 ms per block). Its size at the end: the RPC cache (39.0 GB at
  S244, larger now) plus one full schema (the live one was 31.7 GB at S244) plus the views; read
  `pg_database_size` on the serving cluster at dispatch and provision with headroom.
- **RPC:** the same providers and the same ten variables as the serving app. During the overlap both apps poll every
  chain head: realtime polling doubles. The backfill reads the restored cache; only blocks after the dump's date (and
  V3's own range) come from the providers.
- **Secrets on the new app** (S243 form: never machine env): the ten `READER_*_RPC_URL`, `MCP_CLIENT_IP_HEADER`,
  `NABLAZ_FEED=on`, `NABLAZ_TX=on`, and `DATABASE_URL` from attaching the new cluster. Leave `READER_SCHEMA`,
  `READER_START_BLOCK`, `READER_END_BLOCK`, `READER_CHAINS`, `READER_SOURCES`, `READER_EXTERNAL_FROM` unset.

## 3. Steps

Each step names its read-back. A UTC timestamp is recorded at every step. flyctl is 0.5.13 in the Codespace; read
`--help` for each subcommand before its first use (forms change between versions). Commands run from an always-on
host, never a Codespace (S249 rule: a Codespace idle-stops after 45 min and kills pollers and soaks).

1. **Word + commit (K5, K4).** Check out the approved commit detached. Run `bid.mjs` at it; it must equal the pin in
   its `build-id.test.ts`. Path B: this is the commit carrying L2's block (after K1, K2). Path A: the commit with the
   `deployed` flag moved out of `src/chains.ts`.
2. **Create the database.** New MPG cluster (`flyctl mpg create`, form from `--help`). Read-back: the cluster is
   listed and reachable from an ephemeral console. Record its plan and region.
3. **Seed the RPC cache, without touching the serving cluster.** From the backup host:
   `pg_restore --no-owner --schema=ponder_rpc_cache_1 --dbname="$NEW_DATABASE_URL" <newest dump>` (K6).
   Read-back: `ponder_rpc_cache_1` exists on the new cluster, its table row counts equal those listed by
   `pg_restore --list` for the dump, and no other schema was restored. Record the restore's wall time (not measured
   before; it is the first such restore).
   - **Fallback, only on the word:** no usable dump means either a fresh `pg_dump --schema=ponder_rpc_cache_1` from
     the serving cluster (a read, but on the serving database: the S244 rule needs the CTO's ruling for it), or a cold
     start from the providers, which is sized by spend, not time (R-S222-8: never-indexed chains), for all five
     chains. Neither is assumed.
4. **Create the app and set its secrets.** `flyctl apps create <name>`; `flyctl mpg attach <cluster> -a <name>`
   (sets `DATABASE_URL`); `flyctl secrets set … -a <name> --stage` for every secret in §2. Read-back:
   `flyctl secrets list -a <name>` names every one (values never printed).
5. **Deploy.** `~/.fly/bin/flyctl deploy -a <name> --ha=false < /dev/null` from the approved commit. Read-back: one
   machine; `/live` 200; `/ready` 503; the log shows `Started backfill indexing` for each of the five chains with the
   expected ranges, and the schema name; `_ponder_meta` `build_id` equals K4. Start a log capture on the always-on
   host.
6. **Watch the backfill.** Hourly: Ponder's `Updated backfill indexing progress` line, the per-chain indexed blocks
   (`Indexed block chain=… number=…`), RPC errors and the 402/429 detector (`scripts/rpc-limit-detector.mjs`). Add a
   Sentry uptime monitor on `https://<name>.fly.dev/ready` (no alert; as 11217763 for -next) so the READY edge is
   recorded server-side. Ponder's own ETA swings 31–306 h (S244) and is never used.
7. **Ponder ready.** `Created database views` (schema `reader`) then `Started returning 200 responses
   endpoint=/ready`. Then T1's views check and T2's EXPLAIN gate (`hosted-read.md`, Cutover tail), run against the
   NEW cluster's `reader` views: the new app's `DATABASE_URL`, never the serving one.
8. **The cutover gate (T3's two members, on the new app before any DNS act).**
   - G1: `node docs/measurements/s244-soak.mjs https://<name>.fly.dev/ready <dir>` prints `PASS 60 min of 200s`.
   - G2: `node docs/measurements/s244-per-block-window.mjs <name> <log>` inside G1's window: busy ms per block under
     **97 ms**.
   - Because the databases are separate, this is a SOLO measurement for the database by construction (the S244
     dual-app catalog-churn question does not arise); the RPC providers are shared.
   - Plus the V3 checks: `/read/42161/<an address with a V3 entry>` names `NablaRecordV3` `0xCB8f…7fF8` as the
     emitter (Path A: the first V3 entry is after the deploy; until then, the coverage note names V3 with its range);
     the test-account read equals its baseline (`hosted-read.md`, Post-incident rider, against the new host).
   - A miss is a report, never a tolerance edit.
9. **Cutover (T4's form, -next → the new app).**
   - T4.0: `certs add read.nablaz.io -a <name>`, DNS-01 pre-issue while -next holds the hostname; `Issued` before any
     flip (G3 of the S244 pre-ruling: DNS never flips onto a host without an Issued certificate).
   - T4.1 (founder paste): the `_acme-challenge.read` CNAME if the target changed; read back.
   - T4.3 (founder paste, THE CUT): CNAME `read` from `nablaz-reader-next.fly.dev` to `<name>.fly.dev`; read back
     (CNAME, A/AAAA = the new app's `flyctl ips list`, `/ready` 200, `/count` 200, a `/read` with
     `x-nablaz-caller: fixture` seen in the new app's log). `/.well-known/agent-registration.json` byte-identical on
     both hosts before the paste.
   - T4.4: the post-cut soak (`s244-soak.mjs https://read.nablaz.io/ready`) PASS; Sentry 10912822 green.
   - Then the hosted write door may open to V3 (R-S250-1, its own word).
10. **After the cut.**
    - Keep `nablaz-reader-next` RUNNING (not stopped) until a post-cut G1 + G2 pass on the new app: with separate
      databases, two running indexers no longer share a database, so keeping it costs RPC polling only, and the
      rollback is a DNS flip with no crash recovery (vs ~42m42s to restart a stopped app).
    - Then T5's stop-and-hold for -next, on the word.
    - Repoint the consumers of the serving database to the new cluster: the off-platform backup's
      `NABLAZ_READ_DATABASE_URL` (a founder/host act), `scripts/explain.mjs` and `scripts/c-share.ts` (they use the
      app's `DATABASE_URL`). The old cluster keeps the old schemas until the T6 drops, on the word.

**Rollback.** Before step 9: nothing served changed; delete the new app and cluster on the word. After the cut and
while -next runs: flip the CNAME back (its certificate re-checked `Issued` first, G3). After -next is stopped: T5's undo
(crash recovery, ~42m42s, S228).

## 4. Duration

The build is a full reindex of every source on all five chains; V3's own source is a few events and does not move the
total. It is bound by the indexing handlers over the cached logs, not by the RPCs.

Measured full reindexes (the same series `hosted-read.md` keeps; each its own kind):

| When | Wall time to ready | Conditions |
|---|---|---|
| Nov 17 → 19 | 41h33m39s (first public `/ready` 200) | three chains; Polygon 0% cached |
| S230, Nov 25 → 26 | **22h04m44s** (first public `/ready` 200) | five chains, every chain cached, alone on the database |
| S243 -next, Dec 5 → 6 | **≤ 46h51m** to Ponder `/ready` 200 (process start 00:55:14Z Dec 5; `/ready` already 200 at the 23:46:35Z Dec 6 capture, `s246-capture/next-state-1.json`; the exact edge was not captured) | five chains, cached, **sharing the serving database** with live, before the S246 resize; then 0.70x realtime on its head gate (5,697 s behind at 23:46Z), cleared by the resize |

Progress of the S243 -next backfill, Ponder's own figure, read from its log (`captures/s243-next/log.txt`, the S244
captures): 20.3% at start, 50.4% after 5 min, 57.8% at 01:45Z, 77.4% at 14:56Z, 78.4% 16:00Z, 78.7% 17:00Z, 79.7%
18:00Z. The figure is not linear in time: the cached early range goes in minutes, and the tail (most rows: the
external payment and permission tables) runs at under 1% per hour. Use it to see that the build is moving, never to
extrapolate.

**Plan: 24 to 48 h from step 5 to Ponder `/ready`, plus the head gate and step 8's 60-minute soak.** The low end is
S230's solo cached run plus the chains' growth since (Base +9% blocks at S243, the others about +1–2%); the high end is
the S243 point, whose shared database the separate cluster removes. Add the step 3 restore, which has never been
measured. At dispatch, compute it per chain (R-S208-1): each chain's block gap × its observed indexing time per block
from the first hours of step 6; `/ready` flips at the slowest chain.

What that means for tonight: on Path B the V3 build starts after the deploy, so V3 is served about one to two days
after it. On Path A, if the build starts today, the reader can serve V3 shortly after the deploy, once step 8 passes.

## 5. What this runbook does not decide

- Path A or Path B (§1).
- The app and cluster names, and the cluster's plan.
- The fallback in step 3 if no dump is usable.
- When the T6 schema drops and the T7 token prune happen on the old cluster.
- Opening the hosted write door to V3 (R-S250-1): after step 9, on its own word.
