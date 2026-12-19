# V3 switch plan: read.nablaz.io to nablaz-reader-v3, then #78 onto nablaz-reader-next (S260, ruling A+)

**Status: draft plan. Nothing in it has run.** Every act waits for its own word. Facts were read on 2026-12-19 between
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
| V3 secrets | every name as -next, plus **`DATABASE_URL` STAGED, not deployed** (digest `01ff60a19c85425a`) | `secrets list` |
| RPC endpoints | -next and V3 use **the same Chainstack node and the same Alchemy key on every chain** (equal secret digests; equal host and path hashes) | `secrets list`; hashes printed in each machine |
| Clusters | `nablaz-reader-db` = `zp2wjrelx350dn4q` (Launch, iad, PostgreSQL 17.12), attached app: **`nablaz-reader` only**. `nablaz-reader-v3-db` = `nvwq9oz34g4r3kl1` (Launch, iad), attached app: `nablaz-reader-v3` | `mpg list --org nablaz-labs --json` |
| -next's database | `zp2wjrelx350dn4q`, database `fly-db`; its `DATABASE_URL` is not from an attach of -next (the cluster lists only the old app). The cluster's only app login is `fly-user` | -next's `DATABASE_URL` host; `pg_roles` |
| `nablaz-reader-db` size | **225.2 GB** (`pg_database_size`, 21:28Z). Allocated disk: 760 GB at S250, **not re-read** (app tokens cannot read `mpg status`) | catalog read, read-only transaction |
| Commits | V3 image's build `a4cc8900d3` = #65 (`47e4468`); main `6b61de8` (with #75, #76, #77) is also `a4cc8900d3`; #78 head `008f433` is `94a9e64d0f` | `scripts/bid.mjs` in the Codespace |
| Codespace flyctl | v0.5.33 (the founder forms in `record-v3-reindex.md` F0 require v0.5.32) | `flyctl version` |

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

### 1.0 Preconditions (all recorded before S1)

1. V3's log (the S260 capture, `/workspaces/s260-v3-log/log.txt`) shows `Started returning 200 responses`. Runbook
   steps 7 and 7a recorded; 7b if search is to go on.
2. **The staged `DATABASE_URL` on V3 is explained and ruled (blocker B1).** Any V3 deploy, `secrets set` or
   `machine update` applies it.
3. **V3 carries the code the check needs (B2).** The image runs #65; #75 (paging), #76 (search hardening) and #77
   (P4 terms) are not in it. All three are API-only: main `6b61de8` computes the same build id `a4cc8900d3`. So ONE
   code-only deploy of `6b61de8` with `READER_SCHEMA=S` (S256 §2 (a), with `SENTRY_DSN` staged into the same release
   if K7 is ruled) replaces S256's separate (a) and (c) deploys: one restart instead of two, about 42 min of V3 `/ready`
   503 (S228 figure of record), while V3 serves no one.
4. Runbook step 8 on V3 as it then runs: G1 (60 min of 200s on `nablaz-reader-v3.fly.dev/ready`), G2 (< 97 ms busy
   per block, from the capture), K5/K6, the test-account baseline.
5. §2's live-traffic check PASS.
6. Optional, proposed (founder, GoDaddy): lower the TTL of the `read` and `_acme-challenge.read` CNAMEs from 3600 s
   to the smallest GoDaddy accepts, at least 3600 s before S5, so the cut and a rollback each move in minutes. The
   GoDaddy minimum was not read.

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

During the TTL after S5 (3600 s today), resolvers still send some clients to -next. Both hosts answer, from their own
indexes. Total S0–S7: about 1.5 h, plus up to 1 h of mixed resolution with today's TTL.

Notes:
- After S2, -next can no longer renew by DNS-01. Its certificate is valid until 2027-03-08, so a rollback needs no
  new certificate. Once traffic points at -next again, its HTTP and TLS-ALPN checks work again.
- The old app's pending certificate on `read.nablaz.io` plays no part. It is removed in §4.

### 1.2 Rollback to -next

Valid only while -next runs unchanged (build `d34ee21008`, schema `deployment-01m91v2y9nhm99hn7etq9nxae5`), so
**until §3's deploy**.

| # | Who | Act | Read-back | Time |
|---|---|---|---|---|
| RB1 | SE | `certs check read.nablaz.io -a nablaz-reader-next` (G3 applies to a flip-back). | Issued | ~1 min |
| RB2 | SE | -next `/ready` 200 on `nablaz-reader-next.fly.dev`. Not 200: STOP, no flip onto a 503 host. | 200 | ~1 min |
| RB3 | Founder | GoDaddy: CNAME `read` back to `nablaz-reader-next.fly.dev`. | CNAME, A/AAAA = -next's; fixture read in -next's capture | paste ~1 min, then up to the TTL |

What a rollback takes away from readers: -next's build predates #65, #75 and #77. It serves no NablaRecordV3
entries, no paging and no P4 permission terms.

After §3's deploy there is no rollback to -next's old index. The fallback is fix-forward on V3 (crash recovery on its
own schema, ~42 min) or, after the second switch, the new -next.

## 2. The live-traffic check (before S1)

Both readers, the same minute, read-only. Hosts: `https://nablaz-reader-v3.fly.dev` (only after its ready line, and with
its machine started) and `https://read.nablaz.io` (-next). Every request carries `x-nablaz-caller: se`. Output kept in
a dated directory.

| # | Compared | V3 vs -next | Pass bar |
|---|---|---|---|
| C1 | Freshness, five chains | `/ready` and each chain's indexed block and timestamp (`/read` asOfBlock per chain, or `/status` through the capture) | Both `/ready` 200 through G1's 60 min. On V3 every chain (arbitrum, base, polygon, optimism, linea) within the gate's 15 s of the frontier at every sample. Lag converted with each chain's measured block time (Base is 0.2 s, S260), never 2 s. |
| C2 | `/count` | `live` per chain and kind, with each one's settled cutoff | Read when both cutoffs are equal to the minute. Every kind both builds count: equal. Kinds only V3 counts: listed, never compared. Any other difference: STOP. The list of kinds each build counts is written down before the check (open question Q4). |
| C3 | The Dec 4 entry | The grant on Arbitrum (the CTO's decode: one-time cap 25.00 USDC, per payment 25.00, expiry 2026-12-11T20:02:15Z, one recipient 0xcc88…0243) and the Base payment `0x762c71ff2c9befa18a5b9f298469fbc59bc013e1c79ed3e863c3ffb6ec139635` (AuthorizationUsed, log 147) | The same entries on both (chain, tx, log index, kind). On V3 only (after the `6b61de8` deploy): the GRANT_SET's `permissionTerms` show 25.00 USDC one-time and 25.00 per payment, expiry 2026-12-11T20:02:15Z as ISO UTC, `activeAtReadBlock: false`, one recipient. No terms on the vault payment (S257 ruling). |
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
app login is `fly-user`. Proposed founder acts, after the switch, forms from `flyctl mpg … --help` (v0.5.33):

```
fly mpg users create zp2wjrelx350dn4q --username nablaz_reader_next --role schema_admin
fly secrets unset DATABASE_URL -a nablaz-reader-next --stage          # attach fails if the app already has the secret
fly mpg attach zp2wjrelx350dn4q -a nablaz-reader-next --username nablaz_reader_next --database fly-db > /dev/null
fly secrets list -a nablaz-reader-next                                 # DATABASE_URL listed, new digest
```

- `attach` prints the connection string with its password: stdout goes to `/dev/null`.
- Whether `attach` stages or restarts the machine is not stated in its help (Q5). After the switch a restart of -next
  costs nothing public.
- The new user must be able to write `ponder_rpc_cache_1` and `public`. Read the owners of those tables first (Q6).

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
- Option (Q7): before the switch, while V3 serves no one, dump V3's `ponder_rpc_cache_1` (or restore a V3 backup) and
  load it into `nablaz-reader-db`. After the switch that would read the serving database (S244 rule), so it is now or
  never.

### 3.4 Free disk

- 225.2 GB used (`pg_database_size`). If the cluster still has the 760 GB allocated at S250, about 535 GB is free.
  The allocation must be re-read by the founder (`fly mpg status zp2wjrelx350dn4q`, or `mpg list --json`'s
  `storage_used_bytes`). S250 recorded 419.2 GB "used" by `mpg status`; today's `pg_database_size` is 225.2 GB. The two
  are not the same measure, and the difference was not explained.
- Need: one full schema (-next's today 35.5 GB, growing), plus index rebuild space, plus cache growth (Q7).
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
  archive nodes cost 2 RU per request. The code names the plan Growth (`src/rpc.ts`); the account's plan and bill were
  not read (Q8). At 16 requests/s, the realtime reader alone is about 41M requests a month.
- Alchemy: the org is at $102.97 of its $200 cap (CTO, S260). V3's backfill ran at 1,456,937 CU/h (Dec 18 14–22Z, S259
  A6). The cost per CU was not read (Q9).

Proposed before #78's re-index: **give -next its own Chainstack nodes** (five new `READER_*_RPC_URL` values, founder
acts; RPC URLs do not move the build id), so V3's realtime, which then serves read.nablaz.io, shares nothing with the
re-index. The alternatives (run it on the shared nodes and watch V3's `/ready`; or run it with a separate Alchemy app
only) are the CTO's to rule. #78's own S259 change makes range `eth_getLogs` fall back to Chainstack when Alchemy fails.
That adds Chainstack load in exactly the cap case.

### 3.6 The second switch (outline; its own plan when #78 is ready)

Evidence bar (the ruling): -next on #78 `/ready` 200 with all five chains current; §2's checks C1–C7 run V3 vs the new
-next, including the Base delegation path and the Dec 4 link, with no difference. Then §1's steps with the hosts swapped:
`certs add` on -next is not needed (its certificate holds until 2027-03-08) unless it has lapsed, but the
`_acme-challenge` CNAME goes back to -next's target so it can renew.

## 4. Cleanup the switch unblocks

| Item | Act | Who | When / gate |
|---|---|---|---|
| Old app's certificate on `read.nablaz.io` (pending, "Awaiting configuration") | `flyctl certs remove read.nablaz.io -a nablaz-reader` | SE (`FLY_API_TOKEN`) or founder | After S7, on the word |
| Old app `nablaz-reader` (suspended, machine stopped, attached to `nablaz-reader-db`) | `fly apps destroy nablaz-reader` (asks to confirm; no `--yes`) | Founder | After §3.1: -next has its own login. Destroying the attached app may remove the credentials -next uses today (not confirmed: Q10). Then its schema is no rollback. |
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

- **Q1 (B1).** What is V3's staged `DATABASE_URL` (digest `01ff60a19c85425a`), who staged it, and which cluster and user
  does it name? It goes live on V3's next restart, which §1.0 item 3 requires.
- **Q2 (B2).** Does "V3 finishes on today's code" allow the one code-only restart of `6b61de8` after ready and before
  the switch (S256 §2 order)? Without it, C3's P4 terms cannot pass: V3's image predates #77.
- **Q3 (B3).** Is a rollback to -next acceptable knowing it serves no V3 entries, no paging and no P4 terms?
- **Q4.** The list of `/count` kinds each build counts, for C2.
- **Q5.** Does `fly mpg attach` restart the machine or stage the secret?
- **Q6.** Owners of `ponder_rpc_cache_1` and `public` tables on `nablaz-reader-db`: can a new `schema_admin` user write them?
- **Q7.** Seed -next's cache from V3's before the switch, or let #78 refetch?
- **Q8.** Chainstack: the account's plan, its RU used this month, and whether separate nodes for -next are bought.
- **Q9.** Alchemy: cost of a full re-index in CU and dollars against the $200 cap.
- **Q10.** Does destroying `nablaz-reader` revoke the `fly-user` credentials -next uses today?
- **Q11.** GoDaddy's minimum TTL, and whether to lower it before S5.
- **Q12.** The account and grant tx of the Dec 4 entry, written into C3 before the check (from the CTO's decode).
- **Q13.** Founder forms need flyctl v0.5.32 (F0); the Codespace has v0.5.33. Re-read the forms against the founder's version.
