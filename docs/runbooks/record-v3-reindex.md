# Record V3 reader: reindex and cutover runbook (S250)

**Status: STEP 5, BACKFILL RUNNING since 2026-12-16T12:18:05Z (S255); not ready, nothing served from it.** Every act waits for its own word. What has run is
recorded in "Executed" below. The vehicle is #65 (stacked on #64), and it is a **full reindex**: it moves Ponder's
build id, so the build indexes into a new schema from scratch, never a resume (`hosted-read.md`, "Resuming a schema").

**Path A (CTO ruling, S250).** The V3 source starts at block **531,718,896**, not at the deploy block. Only code whose
init code hashes to `0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8` can ever sit there (CREATE2), so no V3 log can exist
at that address before the deploy, and indexing from an earlier block is exact. A stranger front-running L2 deploys the
same code (deploy sheet §5, hazard 2). Before L3 only the Ledger can initialize.

**The build id is final before the deploy: `a4cc8900d3` once #73 (record search, its ten indexes in ponder.schema.ts, nothing else hashed; S255: rail_settlements_intake and rail_settlements_final_receiver carry block_timestamp, was `5f5be4d5d6`) is merged into #65; `b5c52f303f` at #65's head without it (after S254 relay 6, the authorization table; was `7c515e9a9a` after S254 relay 5, the fourth outside check, items 1-7, a schema change: external_redemptions.unflagged_transfers; `9d8b9d54aa` after S254 relay 4, items 1-10; `a989ee0d65` after S254 relay 3: a fault in R11's own code is failure "internal"; `3700c9eacd` after S254 relay 2: R11 records "incomplete" after the transport's retries, the table r11_incomplete, invalid authorizations skipped; `ac93b87e4f` after the S254 R11 follow-up; `77b7d48140` after R11, the verified-account rule, S253; `a27d2cb092` after the second outside re-check: R12-R15; `7230e6136b` after the A1 re-check, before that `cbc7aeba6c`, `bbcbe40a9d`, `1f844477bb`, `1f16b70417`).** Nothing in the hashed sources depends on the
deploy. Whether V3 is deployed at a read's block is read from the chain by the API (`src/api/record-v3-deployment.ts`,
outside the build id): the runtime code hash at the address against the deploy sheet's
`0x242d6c0277f504a37b6509b34f6d0f9dc729a44bbcd89b192910b21eb4dcbf6e`. So the build can start before tonight's deploy,
and the deploy changes no file. **What would still move the id:** any change to the record's code in nablaz-protocol
`src/record` (the CREATE2 address moves with it), or any further change to the reader's hashed sources. Either one
discards a build already running. Nothing served changes in either case.

The order of record (record-v3.md §R3-8): **the reader serves both emitters before V3 takes writes.** Entries written
onchain before the cutover are not lost: the V3 build indexes them from 531,718,896. They are only not yet served on
`read.nablaz.io`. The hosted write door (R-S250-1, the off-chain launch cap) stays closed to V3 until step 9 here passes.

Standing rules this runbook keeps:

- **S244: a backfill never shares the serving database.** The V3 build runs on its own Fly app AND its own Postgres
  cluster. It never connects to the serving cluster. The RPC cache is seeded from a Fly backup (into a new cluster) or
  from the off-platform dump, never by reading the serving database (step 3).
- **CLAUDE.md:** any expectation mismatch in front of an act STOPS the pass and is reported. No gate is relaxed in the
  same pass.
- R-S208-1: no duration is carried as a constant. The figures in "Duration" are measured points used to plan; the
  dispatch-time estimate is computed per chain.

## Executed

| When (UTC) | Act | Record |
|---|---|---|
| 2026-12-12T16:34:07Z | F1 (S-a) restore started, by the founder with `record-v3-fly.sh restore` | from backup `20261212-000047F_20261212-160020I` of `zp2wjrelx350dn4q`; new cluster `nablaz-reader-v3-db` = **`nvwq9oz34g4r3kl1`** |
| 2026-12-16 (S255) | K1: #65 squash-merged to main on the founder's per-SHA word | main `47e44682dd272f069926782f94e36819ce23a6a8` (author Cynxinzf, committer GitHub); tree equals #65's head `eadf2e5d`; K2 `bid.mjs` at it: `a4cc8900d3`, the pin; K3 `0xCB8f…7fF8` from 531,718,896 |
| 2026-12-16T11:49Z | F0, F1 read-back, F2 part 1 (founder) | `fly v0.5.32`; `nablaz-reader-v3-db` ready, plan launch, iad, attached to nothing; `pg_namespace` 436 rows: 6 `deployment-…` schemas, `reader`, `ponder_rpc_cache_1`, `public`, system schemas; no `ponder_sync` |
| 2026-12-16 (S255) | F2 parts 2-3: drop, on the CTO's word | the six `deployment-…` schemas and `reader` dropped (`f2-drop-nvwq9oz34g4r3kl1.sql`); re-read: 3 non-system schemas left (`information_schema`, `ponder_rpc_cache_1`, `public`); database 216.4 GB → 48.5 GB |
| 2026-12-16 (S255) | F3: app, attach, secrets (founder) | `nablaz-reader-v3` created and attached to `nvwq9oz34g4r3kl1`; secrets by `scripts/copy-next-secrets-to-v3.sh` at `5cdd975` (branch `s255/v3-fly-secrets`, unmerged): the 11 names copied from -next by explicit list, `NABLAZ_FEED=on`, `NABLAZ_TX=on`; no `NABLAZ_SEARCH`, no `SENTRY_DSN` (K7 ruled: none while it reindexes, required before the cut) |
| 2026-12-16 (S255) | Step 4: deploy (founder, flyctl v0.5.35) | machine `8e0e0ea7496e28`, image `deployment-01M9ZBYBMT8VHZ0TYW28RR76FK`; `/live` 200, `/ready` 502; Ponder never opened the database: `unsupported startup parameter: statement_timeout` on every query (the pooled URL; below) |
| 2026-12-16 (S255) | DATABASE_URL to the direct host, on the CTO's word | `scripts/probe-db-host.sh` (read-only) then `scripts/fix-v3-database-url.sh`, both at `75f4444` (branch `s255/v3-fly-secrets`, unmerged); digest `feb916f9…` → `01ff60a1…`, host `direct.<cluster>.flympg.net`, bound by `machine update --yes` (the list may still say Staged; the machine uses it) |
| 2026-12-16T12:18:05Z | Step 4 read-back | `Started backfill indexing` on polygon, optimism, base, arbitrum, linea; schema `deployment-01m9zbybmt8vhz0tyw28rr76fk`; `build_id` `a4cc8900d3` (= K2); `/ready` 503 |

- Before it, `record-v3-fly.sh check` and `check <backup>` were GREEN.
- Not yet recorded: the restore's end time, and the new cluster's `storage_used_bytes` (`fly mpg list --org
  nablaz-labs --json`). Both are read at the script's `cluster` step.
- `<NEW_CLUSTER_ID>` below is `nvwq9oz34g4r3kl1`.
- Not recorded in S255: the times of F2's drop, F3, F4 and the deploy; whether F4 (the token) has run.

### Found in S255 (the forms below now carry them)

- **`fly mpg attach` sets the POOLED URL, and Ponder needs the DIRECT host.** Attach writes the cluster's
  `pgbouncer_uri` (`pgbouncer.<cluster>.flympg.net`) unless the API sends a `database_url` (flyctl v0.5.35
  `internal/uiex/mpg/v2/client.go` `AppURI`; Fly's docs: "Both of the attachment options will use the pooled
  connection URL", except the Developer plan). PgBouncer refused the `statement_timeout` startup parameter that
  Ponder's pool sends, so Ponder 0.18.6 (pg 8.23.1, pg-pool 3.14.0, the same lockfile as -next's image) never opened
  the database. The fix is the same credentials on `direct.<cluster>.flympg.net`, built inside the machine and never
  printed (`scripts/fix-v3-database-url.sh`). Any app attached with `fly mpg attach` for Ponder: check the host
  first (`scripts/probe-db-host.sh`, true/false only).
- **`fly ssh console -C` drops backslashes.** flyctl splits the command with shell-word rules, under which a
  backslash inside double quotes is dropped: `/[\r\n]/` reached node as `/[rn]/`. A `-C` string carries no
  backslash; a newline is `String.fromCharCode(10)`.
- **flyctl updated itself mid-run, v0.5.32 → v0.5.35.** The source of every command used here was compared between the
  two tags (S255): no change to their flags or behavior for these uses (`ssh console` no longer starts a stopped
  machine; `mpg list` may print `null` for no attached apps). Every founder shell sets `FLY_NO_UPDATE_CHECK=1`;
  a new version is compared before use, as F0 says.

## 0. What is serving today, and what this does not touch

Read S250 (Dec 11, ~13:50Z), from the Codespace:

- `read.nablaz.io` → CNAME `nablaz-reader-next.fly.dev`, `/ready` 200. App `nablaz-reader-next` (org `nablaz-labs`,
  region `iad`), one machine `8745417c045238` started, build `d34ee21008` (cut S249 Dec 10, T4.3).
- Serving cluster: `nablaz-reader-db`, id `zp2wjrelx350dn4q`, region `iad`, plan **Launch**, 1 replica, **419.2 GB
  used** of 760 GB allocated (`flyctl mpg status`). The S244 figures (RPC cache 39.0 GB, one schema 31.7 GB) are far
  below today's total, which holds both readers' schemas. The split by schema was not read (S250: the catalog read on
  the serving database was not run).
- `nablaz-reader` (the old app) is suspended (S249 T5), its schema kept as its rollback (T6b not yet run).
- Fly keeps its own backups of `zp2wjrelx350dn4q`: hourly, a full one daily at ~00:00Z
  (`flyctl mpg backup list zp2wjrelx350dn4q --all`; newest at the read: `20261211-000158F_20261211-130433I`,
  13:04:33Z, completed).
- Re-read all of it at dispatch.

`nablaz-reader-next` keeps serving V2 (and v1, the external sources) untouched for the whole backfill. Its image,
its machine env, its schema and its database are not changed by any step before step 9. It has no V3 source (its
build predates #65), so `/read` on `read.nablaz.io` says nothing about V3 until the cutover.

## 1. What must be known first

| # | Fact | Where it comes from | Gate |
|---|---|---|---|
| K1 | The commit to deploy | main after #64 and #65 merge (each on its own word), or #65's head on the word | its checks green |
| K2 | Its build id | `node scripts/bid.mjs <commit>` in `packages/reader`, the ten RPC names set to any URL | equals that commit's `build-id.test.ts` pin (`a4cc8900d3` with #73's record-search indexes, S255; `b5c52f303f` at #65's head without them, S254 relay 6). With #73's indexes, `NABLAZ_SEARCH` stays unset at deploy; it is set to `on` only after step 7b's search preflight passes on the new cluster |
| K3 | The V3 address and start block | `src/chains.ts` `RECORD_V3_ARBITRUM` at K1 | `0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8`, 531,718,896; else STOP |
| K4 | The seed for the RPC cache | step 3, S-a or S-b | the source named and its time recorded; else STOP |
| K7 | R11's Sentry report (`SENTRY_DSN` for the reader) | not provisioned, and not now (S254 relay 3); the sender is off without it | the CTO's word at the deploy: deploy with the sender off, or a key provisioned first (not by the SE); else STOP |

After tonight's deploy, before the cutover (step 8), add:

| # | Fact | Where it comes from | Gate |
|---|---|---|---|
| K5 | L2's CREATE2 landed at the configured address | L2's receipt | equals K3's address; else STOP (the build is the wrong one) |
| K6 | The record's runtime code | `cast codehash 0xCB8f…7fF8 --rpc-url $ARB_ONE_RPC_URL` | equals `0x242d6c02…dcbf6e` (sheet §4, the reader's `RECORD_V3_RUNTIME_CODEHASH`); else STOP |

No file changes after the deploy: K5 and K6 are checks, not edits.

## 2. Where it runs

- **App:** `nablaz-reader-v3`, org `nablaz-labs`, region `iad`. Built from the root `Dockerfile` and `fly.toml`
  (`performance-1x`, 4 GB, as -next; R-S222-9), with `-a nablaz-reader-v3` on every command. Same start script, same
  two doors (reader and MCP front).
- **Database:** `nablaz-reader-v3-db`, its own Fly Managed Postgres cluster, org `nablaz-labs`, region `iad`, plan
  **Launch**, as the serving cluster after the S246 resize (the plan that brought the realtime loop to ~22 ms per
  block).
- **RPC:** the same providers and the same ten variables as the serving app. During the overlap both apps poll every
  chain head, so realtime polling doubles. The backfill reads the seeded cache. Only blocks after the seed's time (and
  anything the cache lacks) come from the providers.
- **Secrets on the new app** (S243 form: never machine env): the ten `READER_*_RPC_URL`, `MCP_CLIENT_IP_HEADER`,
  `NABLAZ_FEED=on`, `NABLAZ_TX=on`, and `DATABASE_URL` from attaching the new cluster. Leave `READER_SCHEMA`,
  `READER_START_BLOCK`, `READER_END_BLOCK`, `READER_CHAINS`, `READER_SOURCES`, `READER_EXTERNAL_FROM` unset.

## 3. Steps

Each step names its read-back. A UTC timestamp is recorded at every step. Watches and soaks run from an always-on host,
never a Codespace (S249 rule: a Codespace idle-stops after 45 min and kills pollers and soaks).

1. **Word + commit (K1, K2, K3).** Check out the approved commit detached. Run `bid.mjs` at it; it must equal the pin.
2. **Founder acts F1–F4** (FOUNDER ACTS, below): the cluster, the seed, the app, its secrets, and the token.
3. **Seed check (K4).** On the new cluster only: `ponder_rpc_cache_1` exists. For S-a, every other schema was dropped
   (F2). Record the seed's source (backup id, or dump file name) and its time, and the restore's wall time. It has
   never been measured; this is the first.
4. **Deploy (SE, with the new app's token).**
   `FLY_API_TOKEN=$FLY_API_TOKEN_V3 ~/.fly/bin/flyctl deploy -a nablaz-reader-v3 --ha=false < /dev/null` from the
   approved commit. Read-back:
   - one machine; `/live` 200; `/ready` 503;
   - the log shows `Started backfill indexing` for each of the five chains with the expected ranges (Arbitrum's V3
     from 531,718,896), and the schema name;
   - `_ponder_meta` `build_id` equals K2.
5. **Watch the backfill** (always-on host).
   - Hourly: Ponder's `Updated backfill indexing progress` line, the per-chain indexed blocks
     (`Indexed block chain=… number=…`), RPC errors and the 402/429 detector (`scripts/rpc-limit-detector.mjs`).
   - A Sentry uptime monitor on `https://nablaz-reader-v3.fly.dev/ready` (no alert; as 11217763 for -next) records the
     READY edge server-side.
   - Ponder's own ETA swings 31–306 h (S244) and is never used.
6. **Tonight's deploy lands (L1–L3).** No action on the reader. K5, K6 are read and recorded.
7. **Ponder ready.** `Created database views` (schema `reader`) then `Started returning 200 responses
   endpoint=/ready`. Then T1's views check and T2's EXPLAIN gate (`hosted-read.md`, Cutover tail), run against the
   NEW cluster's `reader` views: the new app's `DATABASE_URL`, never the serving one.
7a. **R11 rows that could not be checked (S254 relay 3).** After step 7 and again after the cut, read the table
   `r11_incomplete`. It has one row per chain, tx and root whose R11 check could not be completed
   (`docs/reader/delegation-attribution-rules.md`, check 5). Read it on the NEW cluster's `reader` views, by its
   ID, read-only:
   ```
   fly mpg connect nvwq9oz34g4r3kl1 --json -c 'select chain_id, failure, read, count(*) from reader.r11_incomplete group by 1, 2, 3 order by 1, 2, 3'
   ```
   The rows themselves, and the redemptions each lowered, which carry `root_check = 'incomplete'`:
   ```
   fly mpg connect nvwq9oz34g4r3kl1 --json -c 'select i.chain_id, i.block_number, i.tx_hash, i.root, i.read, i.failure, r.id from reader.r11_incomplete i join reader.external_redemptions r on r.chain_id = i.chain_id and r.tx_hash = i.tx_hash and r.root_delegator = i.root order by 1, 2'
   ```
   - Expected: no rows. The S254 measurement had none over both windows.
   - `transport`: a read still failed after Ponder's retries and the grounding fallback. The rows are served closed
     (no terms, (c), the lower assignment) and stay so until the next reindex, which re-runs each check. **When to
     reindex:** not for these rows alone. They are fixed by the next reindex that a build id change brings anyway.
     If the count is not zero, the SE reports it to the CTO with the chains and reads, and the CTO rules whether it
     warrants a reindex of its own.
   - `definitive`: the RPC does not support a method, or data did not decode. A reindex on the same RPCs gives the
     same answer. Report it; the remedy is an RPC or code change, then its own reindex.
   - `internal`: a fault in the rule's own code. Report it at once. The fix is a code change, which moves the build
     id and so reindexes.
   - The Sentry report of a `transport` row is off: no `SENTRY_DSN` for the reader (S254 relay 3, a deploy-gate item
     for #65). This table is the record.
7b. **Search preflight, the gate before `NABLAZ_SEARCH=on` (S254, #73; K2).** Only when the deployed commit carries
   #73. After step 7, on the NEW cluster's `reader` views, read-only (one READ ONLY transaction, plain EXPLAIN, never
   ANALYZE, no write), from a throwaway console with the new app's `DATABASE_URL`, never the serving one's:
   ```
   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-preflight.ts reader
   ```
   in `packages/reader`. It (a) plans each search `scripts/search-measure.ts` timed (`scripts/search-cases.ts`), as
   `src/api/search.ts` writes it, and fails on any sequential scan of a searched table; (b) reads the party columns'
   collation and checks that lowercase hex sorts byte by byte under it and that the prefix range equals starts-with.
   - Exit 0, `search-preflight: PASS`: `NABLAZ_SEARCH=on` may be set on the new app (reader and front read the same
     variable), on the CTO's word. Record the output, with every `WARN` line: an index scan bounded by chain_id alone.
     That is a chain with no rows in the table, or a `*_feed` walk the planner chose for a common amount, or a chain-wide
     read under an index's name. The Seq Scan rule cannot tell them apart. The CTO rules on each WARN before the flag.
   - Exit 1, any FAIL: `NABLAZ_SEARCH` stays unset. STOP and report the output; the fix is an index or a collation,
     then its own reindex.
   - Exit 2: no database or no connection. Nothing was checked; `NABLAZ_SEARCH` stays unset.
8. **The cutover gate (T3's two members, on the new app before any DNS act).**
   - G1: `node docs/measurements/s244-soak.mjs https://nablaz-reader-v3.fly.dev/ready <dir>` prints
     `PASS 60 min of 200s`.
   - G2: `node docs/measurements/s244-per-block-window.mjs nablaz-reader-v3 <log>` inside G1's window: busy ms per
     block under **97 ms**. The databases are separate, so this is a SOLO database measurement by construction; the
     RPC providers are shared.
   - V3 checks (K5, K6 first):
     - an address with nothing on V3 gets the note `NablaRecordV3 0xCB8f…7fF8 entries about this address: nothing
       indexed (blocks 531718896..<asOfBlock>)`, with no deployment qualifier;
     - before the deploy the same note reads `(no code at this address at this block: not deployed)`. That is the
       expected pre-deploy wording, not a fault;
     - once any V3 entry exists, `/read/42161/<its subject>` names `NablaRecordV3` `0xCB8f…7fF8` as its emitter.
   - The test-account read equals its baseline (`hosted-read.md`, Post-incident rider, against the new host).
   - A miss is a report, never a tolerance edit.
9. **Cutover (T4's form, -next → the new app).**
   - T4.0: `certs add read.nablaz.io -a nablaz-reader-v3`, DNS-01 pre-issue while -next holds the hostname;
     `Issued` before any flip. G3 of the S244 pre-ruling: DNS never flips onto a host without an Issued certificate.
   - T4.1 (founder paste): the `_acme-challenge.read` CNAME if the target changed; read back.
   - T4.3 (founder paste, THE CUT): CNAME `read` from `nablaz-reader-next.fly.dev` to `nablaz-reader-v3.fly.dev`.
     - Before the paste: `/.well-known/agent-registration.json` byte-identical on both hosts.
     - Read back: the CNAME; A/AAAA equal the new app's `flyctl ips list`; `/ready` 200; `/count` 200; a `/read` with
       `x-nablaz-caller: fixture` seen in the new app's log.
   - T4.4: the post-cut soak (`s244-soak.mjs https://read.nablaz.io/ready`) PASS; Sentry 10912822 green.
   - Then the hosted write door may open to V3 (R-S250-1, its own word).
10. **After the cut.** Keep `nablaz-reader-next` RUNNING until a post-cut G1 + G2 pass on the new app. Then F6, F7
    (FOUNDER ACTS) on their words.

**Rollback.**
- Before step 9: nothing served changed. Destroy the new app and cluster on the word (F7's commands, for the new names).
- After the cut, while -next runs: flip the CNAME back, with its certificate re-checked `Issued` first (G3).
- After -next is stopped: T5's undo (crash recovery, ~42m42s, S228).
- After -next and its cluster are destroyed: no rollback to it.

## FOUNDER ACTS

For the CTO to hand over. Run from the founder's Mac, logged in to Fly as an owner of `nablaz-labs` (`fly auth whoami`).
`fly` and `flyctl` are the same binary.

**F0. Version first.** Run `fly version`; it must be **v0.5.32** (commit `a7aa7739e5f6`, built 2026-12-11).
- Every form below was read from `flyctl <command> --help` of v0.5.32 in the Codespace, with no Fly token in the
  environment (no API call). F1, F3 and F4 are run by `record-v3-fly.sh` (S251), which refuses any other version and
  turns off flyctl's self-update between steps (`FLY_NO_UPDATE_CHECK=1`).
- A different version: STOP and report. The forms are re-read against it before anything runs.
- S255: v0.5.35 was compared and accepted ("Found in S255" above). Set `FLY_NO_UPDATE_CHECK=1` in the shell first.
- `mpg restore --pitr-time` is not available for v1 clusters or the Developer plan (v0.5.32 help). It is not used here.

**F1. The cluster, seeded. S-a was run (S251, "Executed" above); S-b stays written as the fallback.**

- **S-a (recommended): restore Fly's own backup into a new cluster.** This does not connect to the serving cluster:
  it restores "from a backup … into a new cluster, leaving the source cluster unchanged" (Fly's docs). Every input is
  verified today.
  ```
  fly mpg backup list zp2wjrelx350dn4q --all --json   # pick the newest "completed" ID
  fly mpg restore zp2wjrelx350dn4q --backup-id <ID> --name nablaz-reader-v3-db   # prints "Cluster ID: <id>"
  fly mpg list --org nablaz-labs --json               # repeat until ready; record start and end (UTC)
  ```
  - The restored cluster holds everything the backup held (419.2 GB used at S250), not only the cache. F2 trims it.
  - `mpg restore` takes no `--plan`. The plan, status, region and `storage_used_bytes` are read from the `mpg list
    --json` entry named `nablaz-reader-v3-db`. A plan that is not Launch, or an answer that cannot be read: STOP and
    report before going on.
  - `fly mpg status --json` is not used: its answer includes the cluster's credentials.
- **S-b: create an empty cluster and restore the cache from the off-platform dump.**
  ```
  fly mpg create --name nablaz-reader-v3-db --org nablaz-labs --region iad --plan Launch --pg-major-version <the serving cluster's>
  pg_restore --no-owner --schema=ponder_rpc_cache_1 --dbname="<new cluster's connection string>" <newest dump>
  ```
  - Only if the backup host's newest dump is within 48 h and `pg_restore --list <dump> | grep ponder_rpc_cache_1`
    lists the schema.
  - Not verified S250: which host runs the dump, and whether it still runs (below).
- **Not used: `fly mpg fork`.** Fly's docs describe it as "from the source's current data", which reads the live
  serving cluster. S244 rule.

**F2 (S-a only). Trim the new cluster to the cache.** Three parts, in order; none is in `record-v3-fly.sh`.

1. **Read (founder, changes nothing).** On the NEW cluster only, by its ID:
   ```
   fly mpg connect nvwq9oz34g4r3kl1 --json -c 'select nspname from pg_namespace order by 1'
   ```
   - `--json` runs the query with flyctl's own client: no psql needed (v0.5.32 help).
   - The answer is schema names only. The founder sends it to the SE.
2. **The list (SE, then the CTO).**
   - From that answer, the SE writes the exact `DROP SCHEMA "<name>" CASCADE;` list: every schema except
     `ponder_rpc_cache_1`, `public` and the system schemas (`pg_*`, `information_schema`). That covers each
     `deployment-…` schema, the `reader` views schema and any other Ponder schema.
   - The list is written only from the new cluster's own answer, never from the serving cluster's.
   - The CTO reads it back before it runs.
   - A schema the SE cannot place (neither Ponder's nor a system schema): STOP and report; it is not dropped.
3. **Drop (founder, on the CTO's word).** The approved list, as one file, on the new cluster's ID only:
   ```
   fly mpg connect nvwq9oz34g4r3kl1 -f <approved list>.sql
   ```
   - With `-f`, psql stops at the first SQL error.
   - Then re-run part 1. The answer must equal the kept schemas exactly.

Storage is billed on usage, so the drop is also what brings the bill down. Record `storage_used_bytes` (`mpg list
--json`) before and after.

**F3. The app, attached.**
```
fly apps create nablaz-reader-v3 --org nablaz-labs
fly mpg attach nvwq9oz34g4r3kl1 -a nablaz-reader-v3 > /dev/null   # sets DATABASE_URL; its stdout carries the password
<NAME=VALUE lines on stdin> | fly secrets import -a nablaz-reader-v3 --stage > /dev/null
fly secrets list -a nablaz-reader-v3 --json                     # names only are read; every one listed
```
- `secrets import` reads `NAME=VALUE` lines from stdin, so no value is ever a process argument or in shell history.
- `--stage` saves the secrets without updating any Machine: nothing deploys at this step (v0.5.32 help).
- The 13 lines: the ten `READER_*_RPC_URL`, `MCP_CLIENT_IP_HEADER`, `NABLAZ_FEED=on`, `NABLAZ_TX=on`.
  - `record-v3-fly.sh secrets` asks for each value without echoing it, fills the last two itself, and prints none.
  - The founder's list of the 13 names, with where each value is read, was handed over with the script.
  - S255, as run: the 11 values were copied from the running -next by `scripts/copy-next-secrets-to-v3.sh` (`5cdd975`), the Dec 4 form, by explicit list; `DATABASE_URL` is never read from -next.
- **The attach sets the pooled URL ("Found in S255"); Ponder never opens the database through it.** Both scripts read
  inside a running machine, so the check comes right after the first deploy: `scripts/probe-db-host.sh`, then
  `scripts/fix-v3-database-url.sh` (written for this app, machine `8e0e0ea7496e28` and the attach's digest
  `feb916f9`; another app needs its own copy, read first).
- The values are -next's. Fly does not show secret values, so they come from where the founder keeps them.
- The Codespace holds only four of the ten RPC URLs.

**F4. The token (name only; the value never enters a chat, a log or a file in the repo).**
```
fly tokens create deploy -a nablaz-reader-v3 -n "se-codespace nablaz-reader-v3" -x 720h
```
`record-v3-fly.sh token` sends the token (the command's only stdout) to the clipboard, never the screen. `post` clears
the clipboard.
Its value goes into the GitHub Codespaces secret **`FLY_API_TOKEN_V3`** for `cyninzf/nablaz-sdk`, beside
`FLY_API_TOKEN` (`nablaz-reader`) and `FLY_API_TOKEN_NEXT` (`nablaz-reader-next`). It is scoped to the one app: deploy,
logs, status, certs. It cannot create, restore or destroy clusters, so F1, F2 and F7 stay the founder's. The Codespace
must be restarted to see a new secret.

**F5. Cost per month, as Fly lists it today** (docs.fly.io/mpg, "Pricing"; no page date shown):

| Item | Fly's figure | For `nablaz-reader-v3-db` |
|---|---|---|
| Launch plan (Performance-2x, 8 GB) | $282.00 / month | $282.00 |
| Storage | $0.28 per GB per 30-day month, billed on usage, metered hourly | $0.28 × used GB |
| High availability, backups | "All plans include high availability and backups" | included |

- While the S-a restore holds the whole backup (419.2 GB today): 419.2 × $0.28 ≈ $117.38 a month, prorated hourly.
  So the cluster runs about **$399/month until F2's drop**.
- After F2, the storage term follows the cache plus one schema, which grows as the build indexes. The size was not
  read S250, so no figure is given.
- The serving cluster bills the same way today: Launch plus 419.2 GB ≈ $399/month.
- During the overlap, both clusters bill in full, plus the new app's `performance-1x` 4 GB machine.
- A restored cluster is "billed separately" (Fly's docs).

**F6. After the cut: -next stops.** After a post-cut G1 + G2 pass on the new app, on the CTO's word, T5's
stop-and-hold for -next (`hosted-read.md`, T5, with `-a nablaz-reader-next`).

**F7. When the old ones are removed (the CTO rules the date; proposed).**

Not before all of:
- (a) 7 days of the new app serving `read.nablaz.io` with Sentry 10912822 green;
- (b) the off-platform backup repointed to the new cluster (`NABLAZ_READ_DATABASE_URL` on the backup host), with one
  dump of it taken and listed;
- (c) the scripts that read the serving database (`scripts/explain.mjs`, `scripts/c-share.ts`) pointed at the new
  cluster;
- (d) a final dump of `nablaz-reader-db` kept off-platform. Destroying a cluster ends its Fly backups; that is assumed,
  not confirmed.

Then:
```
fly apps destroy nablaz-reader-next
fly apps destroy nablaz-reader
fly mpg destroy zp2wjrelx350dn4q
```
- Each command asks to confirm. `--yes` is not used.
- This removes the old app, -next and the old cluster in one sitting. Until then the old cluster bills as above.
- The T6 schema drops and T7 token prune on the old cluster are superseded by its destruction, if the CTO so rules.

## 4. Duration

The build is a full reindex of every source on all five chains. V3's own source is a few events from 531,718,896 and
does not move the total. The build is bound by the indexing handlers over the cached logs, not by the RPCs.

Measured full reindexes (the same series `hosted-read.md` keeps; each its own kind):

| When | Wall time to ready | Conditions |
|---|---|---|
| Nov 17 → 19 | 41h33m39s (first public `/ready` 200) | three chains; Polygon 0% cached |
| S230, Nov 25 → 26 | **22h04m44s** (first public `/ready` 200) | five chains, every chain cached, alone on the database |
| S243 -next, Dec 5 → 6 | **≤ 46h51m** to Ponder `/ready` 200 | five chains, cached, **sharing the serving database** with live, before the S246 resize |

S243 -next details:
- Process start 00:55:14Z Dec 5. `/ready` was already 200 in the 23:46:35Z Dec 6 capture
  (`s246-capture/next-state-1.json`). The exact edge was not captured.
- It then ran at 0.70x realtime on its head gate (5,697 s behind at 23:46Z). The resize cleared that.

Progress of the S243 -next backfill, Ponder's own figure, read from its log (`captures/s243-next/log.txt`, the S244
captures):
- 20.3% at start; 50.4% after 5 min; 57.8% at 01:45Z;
- 77.4% at 14:56Z; 78.4% at 16:00Z; 78.7% at 17:00Z; 79.7% at 18:00Z.

The figure is not linear in time. The cached early range goes in minutes. The tail holds most rows (the external
payment and permission tables) and runs at under 1% per hour. Use the figure to see that the build is moving, never to
extrapolate.

**Plan: 24 to 48 h from step 4 to Ponder `/ready`, plus the head gate and step 8's 60-minute soak, plus the seed
(F1 and F2), which has never been measured.**
- The low end is S230's solo cached run plus the chains' growth since (Base +9% blocks at S243, the others about
  +1–2%).
- The high end is the S243 point. The separate cluster removes its shared database.
- At dispatch, compute it per chain (R-S208-1): each chain's block gap × its observed indexing time per block, from the
  first hours of step 5. `/ready` flips at the slowest chain.

What that means for tonight: on Path A the build does not wait for the deploy. If F1–F4 and step 4 run today, the
reader can serve V3 one to two days from now, without regard to when tonight's deploy lands.

## 5. What this runbook does not decide

- The date of F7.
- Opening the hosted write door to V3 (R-S250-1): after step 9, on its own word.
