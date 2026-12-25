# V3 switch plan: read.nablaz.io to nablaz-reader-v3, then #78 onto nablaz-reader-next (S260, ruling A+)

**Status: draft plan, revised on the CTO's rulings of 2026-12-19 (B1–B3, open questions). Nothing in it has run.** Every act waits for its own word. Facts were read on 2026-12-19 between
20:40Z and 21:30Z from the Codespace with the app-scoped tokens, read-only (Fly API reads, `flyctl ssh console` reads of
-next's loopback and catalog, DNS reads against GoDaddy's authoritative server). Re-read every fact at dispatch.

The ruling (A+, S259):
- V3 finishes on today's code.
- The live-traffic check runs with -next kept ready as the fallback.
- Switch read.nablaz.io to V3 only on Fang's word.
- Then deploy #78 to the idle nablaz-reader-next: its own DB login, a fresh schema, a background re-index.
- Second switch on evidence: all 5 chains live, and it matches V3 on the same records, including the Base delegation
  path and the Dec 4 link.

This plan follows `record-v3-reindex.md` (steps 7–10) and `s256-v3-ready-sentry-preflight.md` §2 (every restart on V3
before the switch), and reuses T4/T5/T6/T7 of `hosted-read.md` ("Cutover tail"). Where it differs, it says so.
**CLAUDE.md:** any expectation mismatch in front of an act STOPS the pass and is reported. No gate is relaxed in the
same pass.

## 0. Facts read today (S260)

| Fact | Value | Read with |
|---|---|---|
| `read.nablaz.io` | CNAME `nablaz-reader-next.fly.dev`, **TTL 3600 s** | query to `ns31.domaincontrol.com` (GoDaddy, authoritative) |
| `_acme-challenge.read.nablaz.io` | CNAME `read.nablaz.io.9mrmmly.flydns.net` (-next's DNS-01 target), **TTL 3600 s** | same |
| -next certificate | `read.nablaz.io` Issued (rsa, ecdsa), Let's Encrypt, created 2026-12-08, **expires 2027-03-08** | `certs show --json -a nablaz-reader-next` |
| -next addresses | v4 66.241.124.224 (shared), v6 2a09:8280:1::23c:f126:0 (dedicated) | `ips list` |
| V3 certificates | **none** | `certs list -a nablaz-reader-v3` |
| V3 addresses | v4 66.241.125.184 (shared), v6 2a09:8280:1::259:4e78:0 (dedicated) | `ips list` |
| Old app `nablaz-reader` | **suspended**; machine 850dd3a4113e78 **stopped**; still holds a `read.nablaz.io` certificate, status "Awaiting configuration" | `apps list`, `machine list`, `certs show` |
| -next machine | 8745417c045238, started, image `deployment-01M9DEMVCGMKQ4TM2K5SGPD6T2` (release v4, 2026-12-09 13:07Z), build `d34ee21008`; machine env `READER_SCHEMA=deployment-01m91v2y9nhm99hn7etq9nxae5` | `machine status -d` |
| V3 machine | 8e0e0ea7496e28, started 2026-12-19T15:06:39Z, image `deployment-01M9ZBYBMT8VHZ0TYW28RR76FK` (release v1, 2026-12-16 12:07Z), build `a4cc8900d3`; backfill 87.3% at 20:54Z | `machine list`, `releases`, log |
| V3 secrets | every name as -next; `DATABASE_URL` listed **Staged** (digest `01ff60a19c85425a`). Per the key inventory (CTO, S260): the Dec 16 direct-host fix, same attach login and cluster `nvwq9oz34g4r3kl1`, staged by Fang with `scripts/fix-v3-database-url.sh` and bound to the machine by its `machine update`. The running env's host was read S260 as `direct.nvwq9oz34g4r3kl1.flympg.net` | `secrets list`; host read in the machine |
| RPC endpoints | -next and V3 use **the same Chainstack node and the same Alchemy key on every chain** (equal secret digests; equal host and path hashes) | `secrets list`; hashes printed in each machine |
| Clusters | `nablaz-reader-db` = `zp2wjrelx350dn4q` (Launch, iad, PostgreSQL 17.12), attached app: **`nablaz-reader` only**. `nablaz-reader-v3-db` = `nvwq9oz34g4r3kl1` (Launch, iad), attached app: `nablaz-reader-v3` | `mpg list --org nablaz-labs --json` |
| -next's database | `zp2wjrelx350dn4q`, database `fly-db`; its `DATABASE_URL` is not from an attach of -next (the cluster lists only the old app). The cluster's only app login is `fly-user` | -next's `DATABASE_URL` host; `pg_roles` |
| `nablaz-reader-db` size | **225.2 GB** (`pg_database_size`, 21:28Z). Allocated disk: 760 GB at S250, **not re-read** (app tokens cannot read `mpg status`) | catalog read, read-only transaction |
| Commits | V3 image's build `a4cc8900d3` = #65 (`47e4468`); main `6b61de8` (with #75, #76, #77) is also `a4cc8900d3`; #78 head `008f433` is `94a9e64d0f` | `scripts/bid.mjs` in the Codespace |
| Codespace flyctl | v0.5.33. v0.5.32 is not installed here; its help was not read this session (§6) | `flyctl version` |
| Alchemy (team NablaZ Labs) | month to date 235,900,200 CU = **$106.16 of the $200 limit, $93.84 left** (21:42Z); so **$0.45 per 1M CU** on this account. Daily CU: Dec 16 21.09M, Dec 17 37.63M, Dec 18 24.24M, Dec 19 (to 21:00Z) 11.69M | Alchemy usage summary and daily series |
| Chainstack RU this month | **Fang's read** (dashboard). No Chainstack API key in the Codespace | — |

Schemas in `nablaz-reader-db` (GB = 10^9 bytes, `pg_total_relation_size` summed per schema, 21:28Z):

| Schema | GB | Whose |
|---|---|---|
| `deployment-01m6ty7wbtxdqb9ccm51kbc5gm` | 20.5 | replaced (T6a set) |
| `deployment-01m78sdee6jc4p03n3b1fverg3` | 21.1 | replaced (T6a set) |
| `deployment-01m7njzvx0jw0bxzvwh0zqmpp3` | 29.5 | replaced (T6a set) |
| `deployment-01m7zg0gta6rhqr286vaznmq2x` | 30.7 | replaced (T6a set) |
| `deployment-01m89nandm6z68gdjf7nfbbb9k` | 32.2 | old app's (T6b) |
| `deployment-01m91v2y9nhm99hn7etq9nxae5` | 35.5 | **-next, serving today** |
| `ponder_rpc_cache_1` | 55.7 | RPC cache, never dropped |
| `public`, `reader` | 0 | views / operational state, never dropped |

T6a and T6b have not run: all four T6a schemas are still present.

## 1. First switch: read.nablaz.io → nablaz-reader-v3

### 1.0 Preconditions, in order (all recorded before S1)

1. **V3 ready.** V3's log (the S260 capture, `/workspaces/s260-v3-log/log.txt`) shows `Started returning 200 responses`.
   Runbook steps 7 and 7a recorded; 7b if search is to go on.
2. **D0, the staged `DATABASE_URL` (B1, CTO ruling).** Before the V3 restart, while V3 is up: compare the running
   env's `DATABASE_URL` with the staged one, read-only over `flyctl ssh console` (no HTTP, no wake: the machine is
   already started). They differ: STOP and report; no deploy.
   - **Method (CTO ruling Q1, 2026-12-19): accepted as written.** Fly's secret digest cannot be recomputed from a value
     (S260 tested it), so D0 compares what the fix set instead. Inside V3, over `flyctl ssh console`, true/false only,
     never a value:
     - the host is `direct.nvwq9oz34g4r3kl1.flympg.net`;
     - the port is unset or 5432;
     - the user and the database equal those of the attach (the fix changed only the host prefix).
   - Records, read and kept: `flyctl machine status 8e0e0ea7496e28 -a nablaz-reader-v3 -d` and `flyctl secrets list -a
     nablaz-reader-v3`.
   - **D0 passes when every check is true.** Any false: STOP and report; no deploy.
3. **D1, the one code-only deploy of main to V3 (B2, CTO ruling).** It replaces S256 §2's (a) and (c). After V3
   `/ready` is 200 and before §2's live-traffic check. Conditions, all of them:
   - `bid.mjs` on the main commit to deploy equals V3's running build `a4cc8900d3`. S260 read: main `6b61de8` (#75,
     #76, #77) gives `a4cc8900d3`. **The CTO re-checks it before it runs.**
   - Fang gives the deploy word on the day.
   - S256 §2.0's reads first (the schema S behind the `reader` views, `_ponder_meta` `build_id`, the machine env set).
   - The form is S256 §2 (a) step 3, at that commit: `fly deploy -a nablaz-reader-v3 --ha=false --env READER_SCHEMA=S
     ENV_FLAGS < /dev/null`, with `SENTRY_DSN` staged into the same release only if K7 is ruled by then. Read-backs as
     S256 §2 (a) 3. One restart, about 42 min of V3 `/ready` 503 (S228 figure of record), while V3 serves no one.
   - **§2's live-traffic check runs on this new image**, never on the Dec 16 image.
4. **Step 8 on the new image:** G1 (60 min of 200s on `nablaz-reader-v3.fly.dev/ready`), G2 (< 97 ms busy per block,
   from the capture), K5/K6, the test-account baseline.
5. **§2's live-traffic check PASS.**
6. **TTL (CTO ruling).** Fang lowers the TTL of the `read` CNAME at GoDaddy, and of `_acme-challenge.read` with it,
   from 3600 s to GoDaddy's minimum, **at least 1 h (one old-TTL period) before S5**. GoDaddy's minimum: read on the day.
   The SE reads the new TTL back from `ns31.domaincontrol.com` and records the time. The TTL goes back to its old value
   after S7 (Fang).

### 1.1 Steps

| # | Who | Act | Read-back | Time |
|---|---|---|---|---|
| S0 | SE | Start a TLS probe: `https://read.nablaz.io/live` every 10 s, timestamped. Keep the -next and V3 captures running. | probe file grows | — |
| S1 | SE | `FLY_API_TOKEN=$FLY_API_TOKEN_V3 ~/.fly/bin/flyctl certs add read.nablaz.io -a nablaz-reader-v3`. No traffic moves (DNS still points at -next). | The print names the DNS-01 CNAME target for `_acme-challenge.read.nablaz.io` (form `read.nablaz.io.<id>.flydns.net`); record it verbatim. No DNS-01 target: STOP. | ~1 min |
| S2 | Founder | GoDaddy: edit `_acme-challenge.read`, value from `read.nablaz.io.9mrmmly.flydns.net` to S1's target. | `resolveCname('_acme-challenge.read.nablaz.io')` = S1's target. | paste ~1 min; resolvers up to the record's TTL |
| S3 | SE | `certs check read.nablaz.io -a nablaz-reader-v3` until Issued, at most 15 min from S1 (G3). | `Issued` (rsa and ecdsa). Not Issued in 15 min: STOP, re-point S2 back, no flip. | ≤ 15 min |
| S4 | SE | `/.well-known/agent-registration.json` from both hosts. | byte-identical (sha256 equal). Else STOP. | ~1 min |
| S5 | Founder | **THE CUT.** GoDaddy: CNAME `read` from `nablaz-reader-next.fly.dev` to `nablaz-reader-v3.fly.dev`. | `resolveCname('read.nablaz.io')` = `nablaz-reader-v3.fly.dev`; A/AAAA = 66.241.125.184 / 2a09:8280:1::259:4e78:0 (re-read `ips list`). | paste ~1 min |
| S6 | SE | `/ready` 200, `/count` 200, one `/read` with `x-nablaz-caller: fixture`. | the fixture's caller line in **V3's** capture. | ~5 min |
| S7 | SE | Post-cut soak `s244-soak.mjs https://read.nablaz.io/ready`; Sentry 10912822 green. **-next stays started and unchanged** (the fallback). | PASS 60 min | 60 min |
| S8 | SE, on Fang's word, after S7's PASS | **Saved-read table (#83, CTO ruling S261 #9).** Only if #83 is merged (the SQL file is not on main before that; no #83 on main: skip S8 and say so). From a checkout of main: `fly mpg connect nvwq9oz34g4r3kl1 -f packages/reader/migrations/s261-0001-saved-reads.sql` on `nablaz-reader-v3-db`. It creates `public.nablaz_saved_reads` (empty) and its append-only trigger. **`NABLAZ_SAVED_READ` stays off** (front and reader) until BOTH: #84 (the front's saved-read relay, which sets `x-nablaz-client-ip` from the real client address and drops a caller-sent one) is merged and deployed, AND the web's download build is gated. No secret is set at this step. | `fly mpg connect nvwq9oz34g4r3kl1 --json -c 'select count(*) from public.nablaz_saved_reads'` = 0, and `… -c "select tgname from pg_trigger where tgname = 'nablaz_saved_reads_immutable'"` = one row. Any SQL error (psql stops at the first): STOP and report; nothing else depends on this table. **Rollback** (the table is empty while the flag is off): `… -c 'drop table public.nablaz_saved_reads; drop function public.nablaz_saved_reads_immutable()'`, only after the count above reads 0. | ~2 min |

During the TTL after S5 (3600 s today), resolvers still send some clients to -next. Both hosts answer, from their own
indexes. Total S0–S7: about 1.5 h (S8, the saved-read table, a few minutes after). With the TTL lowered (§1.0 item 6), mixed resolution after S5 lasts about the new TTL; at the old 3600 s it would be up to 1 h.

Notes:
- After S2, -next can no longer renew by DNS-01. Its certificate is valid until 2027-03-08, so a rollback needs no
  new certificate. Once traffic points at -next again, its HTTP and TLS-ALPN checks work again.
- The old app's pending certificate on `read.nablaz.io` plays no part. It is removed in §4.

### 1.2 Rollback to -next

**A rollback restores pre-V3 behaviour (B3, accepted by the CTO):** -next runs build `d34ee21008` (Dec 9), so after a
rollback read.nablaz.io serves no NablaRecordV3 entries, no paging (#75) and no P4 permission terms (#77). That is the
expected state after RB3, not a fault.

Valid only while -next runs unchanged (build `d34ee21008`, schema `deployment-01m91v2y9nhm99hn7etq9nxae5`), so
**until §3's deploy**.

| # | Who | Act | Read-back | Time |
|---|---|---|---|---|
| RB1 | SE | `certs check read.nablaz.io -a nablaz-reader-next` (G3 applies to a flip-back). | Issued | ~1 min |
| RB2 | SE | -next `/ready` 200 on `nablaz-reader-next.fly.dev`. Not 200: STOP, no flip onto a 503 host. | 200 | ~1 min |
| RB3 | Founder | GoDaddy: CNAME `read` back to `nablaz-reader-next.fly.dev`. | CNAME, A/AAAA = -next's; fixture read in -next's capture | paste ~1 min, then up to the TTL in force (the lowered one until it is restored) |

After §3's deploy there is no rollback to -next's old index. The fallback is fix-forward on V3 (crash recovery on its
own schema, ~42 min) or, after the second switch, the new -next.

## 2. The live-traffic check (before S1)

Both readers, the same minute, read-only. Hosts: `https://nablaz-reader-v3.fly.dev` (only after its ready line, and with
its machine started) and `https://read.nablaz.io` (-next). Every request carries `x-nablaz-caller: se`. Output kept in
a dated directory.

| # | Compared | V3 vs -next | Pass bar |
|---|---|---|---|
| C1 | Freshness, five chains | `/ready` and each chain's indexed block and timestamp (`/read` asOfBlock per chain, or `/status` through the capture) | Both `/ready` 200 through G1's 60 min. On V3 every chain (arbitrum, base, polygon, optimism, linea) within the gate's 15 s of the frontier at every sample. Lag converted with each chain's measured block time (Base is 0.2 s, S260), never 2 s. |
| C2 | `/count` | `live` per chain and kind, with each one's settled cutoff | Read when both cutoffs are equal to the minute. Every kind both builds count: equal. Kinds only V3 counts: listed, never compared. Any other difference: STOP. The list of kinds each build counts is written down before the check (open question Q2). |
| C3 | The Dec 4 entry (CTO's facts) | Account `0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0` on Arbitrum: `/read/42161/0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0`. The grant: tx `0x0ee06553c6331d2fcaecec7cf4720503f341ec63ed8fd60706c6cb8419a162c5` (block 530209052). The payment: tx `0x5054871625dfae698ac2cd7e325ec98455c317d8b1614cdac53310b41bb33e9d` (block 530211169) | Both entries on both readers, the same chain, tx and log index. **Pass (CTO): the grant shows 25.00 USDC total and 25.00 per payment, one-time, expiry 2026-12-11T20:02:15Z, recipient `0xcc885831ef9b284e7d5f199a6f4f72d290cc0243`.** The terms are checked on V3 (new image, D1) only: -next has no P4. Recorded, not a pass condition: `activeAtReadBlock`, and that the payment carries no terms (S257 ruling). |
| C4 | Base delegation path | One Base delegation redemption on both; V3's R11 `root_check` | Same entries on both. On V3, `root_check` not `incomplete`; `r11_incomplete` read per runbook 7a. |
| C5 | Test-account baseline | `hosted-read.md`, Post-incident rider | Equal to the baseline on both. |
| C6 | Registration file | `/.well-known/agent-registration.json` | byte-identical (S4). |
| C7 | V3-only notes | K5, K6, the "nothing indexed" note (runbook step 8) | as written there. |

Pass: every row passes. A miss is a report, never a tolerance edit.

## 3. After the switch: #78 onto -next

Gate: S7 passed, and the CTO's and Fang's word. From this point -next is idle (no public traffic) and the old
rollback of §1.2 ends at the deploy.

### 3.1 Database: `nablaz-reader-db` (`zp2wjrelx350dn4q`), with its own login

Today -next connects with the old app's credentials: the cluster's only attached app is `nablaz-reader`, and its only
app login is `fly-user`. Proposed founder acts, after the switch. The flags were read from v0.5.33's help; each command's
status on v0.5.32 is in §6, and the founder reads `--help` there first wherever §6 says "not read":

```
fly mpg users create zp2wjrelx350dn4q --username nablaz_reader_next --role schema_admin
fly secrets unset DATABASE_URL -a nablaz-reader-next --stage          # attach fails if the app already has the secret
fly mpg attach zp2wjrelx350dn4q -a nablaz-reader-next --username nablaz_reader_next --database fly-db > /dev/null
fly secrets list -a nablaz-reader-next                                 # DATABASE_URL listed, new digest
```

- `attach` prints the connection string with its password: stdout goes to `/dev/null`.
- Whether `attach` stages or restarts the machine is not stated in its help (Q3). After the switch a restart of -next
  costs nothing public.
- The new user must be able to write `ponder_rpc_cache_1` and `public`. Read the owners of those tables first (Q4).

### 3.2 The fresh schema

- `scripts/reader-start.sh` names the schema `deployment-<image tag, lowercased, 45 characters>` unless
  `READER_SCHEMA` is set. The name is known only from the deploy's image tag. Record it from the log.
- **-next's machine env carries `READER_SCHEMA=deployment-01m91v2y9nhm99hn7etq9nxae5`.** If a deploy keeps it, Ponder
  refuses the schema (build id `94a9e64d0f` ≠ `d34ee21008`) and crash-loops; nothing is dropped. Proposed form: pass
  `--env READER_SCHEMA=` (empty: `${READER_SCHEMA:-…}` falls back to the image tag), plus every other machine env value
  as read (S236 step 6a):
  ```
  FLY_API_TOKEN=$FLY_API_TOKEN_NEXT ~/.fly/bin/flyctl deploy -a nablaz-reader-next --ha=false --env READER_SCHEMA= < /dev/null
  ```
  from #78's approved commit, after `bid.mjs` prints `94a9e64d0f`.
- Read-back: one machine; the log names a NEW `deployment-…` schema and `Started backfill indexing` on all five chains
  from their start blocks (Arbitrum's V3 source from 531,718,896); `_ponder_meta` `build_id` = `94a9e64d0f`.
- #78 creates `public.nablaz_stall_restarts` on the first stall (S259 ruling #1). Its Sentry dead-man's switch is off
  without `SENTRY_DSN` on -next.
- The `reader` views schema on this cluster moves to the new schema at Ponder ready. Nothing public reads it then.

### 3.3 RPC cache: reuse and provenance

- The build reads `ponder_rpc_cache_1` on `nablaz-reader-db` (55.7 GB). It was filled since Oct 2026 by `nablaz-reader`
  and `nablaz-reader-next`, from the same Chainstack and Alchemy endpoints (same URLs, S260). V3's cache is a restore of
  this cluster's 2026-12-12 backup (record-v3-reindex.md, F1) plus what V3 fetched since.
- Cached entries are keyed by chain and request. The logs of a block range are the chain's, whichever provider
  answered, so reuse does not change what is indexed.
- **What is not in this cache:** the calls only builds from #65 on make (R11's `eth_getCode`, `eth_getStorageAt`,
  `debug_traceTransaction`; P4's reads). V3 has them; this cluster does not. Since its 15:06Z restart alone, V3 made
  270,174 `eth_getCode` on Base and 200,381 on Arbitrum, 75,625 and 51,877 `eth_getStorageAt`, 4,839 and 7,348
  `debug_traceTransaction`. #78 on -next will fetch that class again, and every non-range call goes to Chainstack
  first.
- **No seeding (CTO ruling).** #78 fetches these again from the providers. That load is the reason for §3.5.

### 3.4 Free disk

- 225.2 GB used (`pg_database_size`). If the cluster still has the 760 GB allocated at S250, about 535 GB is free.
  The allocation must be re-read by the founder (`fly mpg status zp2wjrelx350dn4q`, or `mpg list --json`'s
  `storage_used_bytes`). S250 recorded 419.2 GB "used" by `mpg status`; today's `pg_database_size` is 225.2 GB. The two
  are not the same measure, and the difference was not explained.
- Need: one full schema (-next's today 35.5 GB, growing), plus index rebuild space, plus the cache growth from the
  re-fetch (§3.3).
- T6a (101.8 GB at S244, 101.8 GB today) frees space before the deploy if needed (§4).

### 3.5 Providers: can the shared Alchemy app and Chainstack nodes carry both?

**Not shown that they can. Today's evidence points the other way.**

- Same Chainstack node and same Alchemy key on every chain for both apps (S260).
- Load, measured from the readers' own counters:
  - -next in realtime: about 16 Chainstack requests/s across chains (14.3M since 2026-12-09 13:08Z), almost no Alchemy (136 calls).
  - V3 in backfill since 15:06Z: about 46 Chainstack requests/s (941k in 5.6 h) and about 6.4 Alchemy range calls/s.
- Today, with both running: read.nablaz.io `/ready` 503 from 17:07Z to 18:24Z (78 checks). Every chain was about
  100 s behind. Zero 429s on any Chainstack leg of either app. Base Chainstack errors on both apps in and around the
  window (V3 last 17:22:17Z, -next last 18:22:16Z). Cause not shown; leading reading is contention on the shared
  Chainstack nodes (S260 diagnosis).
- Chainstack's published plans (fetched 2026-12-19): Growth $49/mo, 20M RU included, $15 per extra 1M RU, 250 RPS;
  archive nodes cost 2 RU per request. The code names the plan Growth (`src/rpc.ts`). At 16 requests/s, the realtime
  reader alone is about 41M requests a month. **This month's RU use: Fang's read** off the Chainstack dashboard, written
  here before §3 runs.
- **Alchemy, estimate of a full #78 re-index against the $200 cap.**
  - Rate on this account: $106.16 for 235,900,200 CU month to date = **$0.45 per 1M CU**. Left this month:
    **$93.84** (21:42Z).
  - The nearest measure is V3's own build. From its deploy (Dec 16 12:07Z) to Dec 19 21:00Z the team used
    94.66M CU in total (Dec 16 whole day 21.09M, Dec 17 37.63M, Dec 18 24.24M, Dec 19 11.69M), about **$42.60**. That
    is an upper bound for V3 in that time (it includes -next and the pre-deploy hours of Dec 16). V3 is at 87.3%, the
    tail holds most rows, and the window includes V3's ~24 h freeze (#78's PR body).
  - #78 on -next reads the same cache V3 was seeded from (the Dec 12 backup of `nablaz-reader-db`), plus -next's own
    since. Its Alchemy calls are the range `eth_getLogs` the cache lacks; the R11/P4 reads go to Chainstack first.
  - **Estimate: about 95M–150M CU, about $43–$68.** Within the $93.84 left only if nothing else large runs in
    December; V3's own tail also draws on it. Run after Jan 1, it falls in a new month's $200. If the cap is reached,
    every chain's backfill stops on its range calls (Dec 18 23:47Z); #78's Chainstack fallback then moves ranges of at
    most 10,000 blocks to the shared Chainstack nodes.
  - This is an estimate from one build, not a measure. The CTO re-reads the usage summary before §3 runs.

**Separate Chainstack nodes for -next: deferred to after the first switch (CTO ruling).** It is decided before §3's
deploy, with this month's RU use and §3.5's figures in hand. Until then -next and V3 share every node, and the S260 503 is
the evidence of what a backfill beside a serving reader can do. #78's own S259 change makes range `eth_getLogs` fall back
to Chainstack when Alchemy fails, which adds Chainstack load in exactly the cap case.

### 3.6 The second switch (outline; its own plan when #78 is ready)

Evidence bar (the ruling): -next on #78 `/ready` 200 with all five chains current; §2's checks C1–C7 run V3 vs the new
-next, including the Base delegation path and the Dec 4 link, with no difference. Then §1's steps with the hosts swapped:
`certs add` on -next is not needed (its certificate holds until 2027-03-08) unless it has lapsed, but the
`_acme-challenge` CNAME goes back to -next's target so it can renew.

## 4. Cleanup the switch unblocks

| Item | Act | Who | When / gate |
|---|---|---|---|
| Old app's certificate on `read.nablaz.io` (pending, "Awaiting configuration") | `flyctl certs remove read.nablaz.io -a nablaz-reader` | SE (`FLY_API_TOKEN`) or founder | After S7, on the word |
| Old app `nablaz-reader` (suspended, machine stopped, attached to `nablaz-reader-db`) | `fly apps destroy nablaz-reader` (asks to confirm; no `--yes`) | Founder | After §3.1: -next has its own login. Destroying the attached app may remove the credentials -next uses today (not confirmed: Q6). Then its schema is no rollback. |
| Old app's schema `deployment-01m89nandm6z68gdjf7nfbbb9k` (32.2 GB) | T6b form: `DROP SCHEMA … CASCADE` from an ephemeral console, gates G1/G2 re-read | SE writes, CTO reads back, founder or SE runs on the word | With or after the old app's destroy |
| Replaced schemas (T6a set): `01m6ty7w…` 20.5, `01m78sde…` 21.1, `01m7njzv…` 29.5, `01m7zg0g…` 30.7 GB | T6a form | as above | Any time, on the word; before §3 if disk is short |
| -next's current schema `deployment-01m91v2y9nhm99hn7etq9nxae5` (35.5 GB) | T6 form | as above | Only after the second switch passes: it is §1.2's rollback until §3, and unused after |
| Fly tokens, `nablaz-reader`: `89NANn5O…` and `2jb4bnO8…` (deploy, by Fang, expire 2046-10-23) | `flyctl tokens revoke <id>`; delete Codespaces secret `FLY_API_TOKEN` | SE revokes on the word; founder deletes the secret | At the old app's destroy (T7b) |
| Fly tokens, `nablaz-reader-next`: `MAwawkKV…` and `p0kOkVpb…` (deploy, expire 2046-11-30) | one is `FLY_API_TOKEN_NEXT`; the other is unidentified: revoke on the word | Founder identifies; SE revokes | Any time (T7a) |
| Fly token, `nablaz-reader-v3`: `ekGjGeob…` "se-codespace nablaz-reader-v3", **expires 2027-01-15** | not stale. Renew before 2027-01-15 if V3 still serves | Founder | Before 2027-01-15 |
| Sentry monitors | 11217763 (-next, no alert) stays as the #78 watch; the V3 watch from S256 (if made) retires after the second switch | CTO | After each switch |
| Off-platform backup host | Point `NABLAZ_READ_DATABASE_URL` at the serving cluster (`nablaz-reader-v3-db`) after S7; one dump taken and listed | Founder | After S7 |
| Scripts that read the serving DB (`scripts/explain.mjs`, `scripts/c-share.ts`) | Point at the serving cluster | SE | After S7 |
| `record-v3-reindex.md` F7 | Superseded in part: -next and `nablaz-reader-db` stay for #78 (ruling A+). Only the old app goes. | SE (docs) | With this plan's merge |

## 5. Open questions

Resolved by the CTO's rulings (2026-12-19): B1 (the staged `DATABASE_URL` is the Dec 16 direct-host fix; D0 added),
B2 (one code-only deploy of main, D1), B3 (rollback restores pre-V3 behaviour), the TTL (Fang lowers it ≥ 1 h before the
cut), cache seeding (no), separate Chainstack nodes (deferred to after the first switch), C3's facts, and Q1 (D0's
substitute check, accepted as written). Q2–Q8 stay open until the day of the switch.

- **Q2.** The list of `/count` kinds each build counts, for C2.
- **Q3.** Does `fly mpg attach` restart the machine or stage the secret?
- **Q4.** Owners of `ponder_rpc_cache_1` and `public` tables on `nablaz-reader-db`: can a new `schema_admin` user write them?
- **Q5.** Chainstack RU used this month (Fang's read), and the separate-nodes decision before §3.
- **Q6.** Does destroying `nablaz-reader` revoke the `fly-user` credentials -next uses today?
- **Q7.** GoDaddy's minimum TTL (read on the day).
- **Q8.** v0.5.32's help for the commands §6 marks "not read".

## 6. flyctl versions: v0.5.32 and v0.5.33

Every command below is written in a form that both versions are expected to accept: positional arguments and flags
that the help or the record show in both. No `--yes` on any destroy (each asks to confirm).

| Command as written | v0.5.33 (help read S260, Codespace) | v0.5.32 | Differs? |
|---|---|---|---|
| `fly mpg list --org nablaz-labs --json` | `--org`, `--json` | read for F1 (`record-v3-reindex.md`) | no |
| `fly mpg status <id>` | `--json` (not used: its answer carries credentials) | F1 records the command | no |
| `fly mpg users create <id> --username U --role schema_admin` | `-u/--username`, `-r/--role` (schema_admin, writer, reader) | **not read** | unknown |
| `fly mpg attach <id> -a APP --username U --database fly-db` | `-a`, `-u/--username`, `-d/--database`, `--variable-name`; "fails if the app already has a secret with that name"; prints the password | `attach <id> -a` read for F3; `--username`, `--database` **not read** | unknown |
| `fly secrets unset DATABASE_URL -a APP --stage` | `--stage` | **not read** (`--stage` read only on `secrets import`, F3) | unknown |
| `fly secrets import -a APP --stage` (stdin) | `--stage` | read for F3; used by `fix-v3-database-url.sh` | no |
| `fly secrets list -a APP` | `--json` | read for F3 | no |
| `flyctl certs add read.nablaz.io -a APP` / `certs check …` | `-a`, `--json` | **not read** (S244 used both on v0.5.13) | unknown |
| `flyctl certs remove read.nablaz.io -a nablaz-reader` | **adds `--acme`, `--custom`** and `-y/--yes`; the plain form is used, which asks to confirm | **not read** | **possibly**: the plain form avoids the new flags |
| `flyctl machine status <id> -a APP -d` | `-d/--display-config` | **not read** (S244 used it on v0.5.13) | unknown |
| `flyctl deploy -a APP --ha=false --env K=V < /dev/null` | `-e/--env` (repeatable), `--ha` | used by S256 §2 forms; help not re-read | unknown |
| `flyctl tokens list -a APP` / `tokens revoke <id>` | `-a`, `--json`; revoke takes ids | **not read** | unknown |
| `fly apps destroy APP` | positional app; `-y/--yes` (not used) | read for F7 | no |
| `flyctl ssh console -a APP -C "…"` | `-a`, `-C` | used by `fix-v3-database-url.sh` on v0.5.32 | no |

The SE commands (`certs`, `ssh console`, `machine status`, `deploy`, `tokens`) run on the Codespace's v0.5.33. The
founder commands run on the founder's version. Where this table says "not read", the founder runs `<command> --help`
there first. A flag it does not list: STOP and report, no substitute flag in the same pass.
