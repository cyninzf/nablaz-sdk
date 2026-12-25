## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

> Committed S256 · Dec 17 2026 · SE; §2–§3 rewritten S257 to the CTO's ruling (every restart on V3 before the switch).
> Plan only: nothing was set, deployed or created from the Codespace. Every Fly step below is the founder's, from the founder's Mac, each on its own word. The repo's
> `docs/runbooks/record-v3-reindex.md` stays the runbook of record; this file fills its steps 5, 7–7b and the K7 key
> for the V3 cutover, and says what is left on #74.

# V3 to ready, the reader's Sentry key, the search preflight (S256)

Why it matters to an outside business: the V3 reader is the one that serves the first off-chain writers' entries — a
support agent's "ticket closed", a shopping agent's "order placed", a coding agent's "change merged" — each read
back as exactly what it is. A chain read is one source among them. Nothing below changes what any reader serves until
the switch.

## 0. Read this session (2026-12-17, from the Codespace, HTTPS GETs only)

| UTC | Read | Result |
|---|---|---|
| 12:52:30Z | `GET https://nablaz-reader-v3.fly.dev/ready` | 503 `{"ready":false}` |
| 12:52:30Z | `GET https://read.nablaz.io/ready` | 200 (`read.nablaz.io` → `nablaz-reader-next.fly.dev`, build `d34ee21008`) |
| 12:52:45Z | `GET https://read.nablaz.io/read/42161/0x11…11` (a 32-byte id) | `{"error":"not an address"}`: the serving build predates V3 |
| 12:52:21Z | Sentry uptime monitors, org `nablaz-labs` (read-only) | 7333194 (nablaz.io), 10912822 (`read.nablaz.io/ready`, production), 11217763 (`-next/ready`, no alert). **None on V3.** |

Not known from here (no Fly command): when step 4 (the V3 deploy) ran and from which commit; the "Executed" table of
the runbook records only F1. **First founder read:** `fly releases -a nablaz-reader-v3 --image` and the deploy's
UTC time, into the Executed table. Every a4cc8900d3 commit serves the same labels (`docs/reader/s256-r3-8-gate-sdk.md`).

## 1. Watch V3 until `/ready` 200

**The record of the READY edge is server-side: a Sentry uptime monitor.** A Codespace never hosts a watch (S249: it
idle-stops after 45 min and kills the poller). Create it in Sentry (UI or API), the same settings as 11217763:

| Field | Value |
|---|---|
| Project | `nablaz-web` (where 10912822 and 11217763 live) |
| Name | `Reader V3 /ready (S256 watch, no alert)` |
| URL, method | `https://nablaz-reader-v3.fly.dev/ready`, GET |
| Interval, timeout | 60 s, 10000 ms |
| Header | `x-nablaz-caller: sentry-uptime-v3-s256` (P-GTM-4: the watch is told apart from readers) |
| Environment | `v3` |
| Down after, recover after | 5 failed checks, 2 successful checks |
| Response capture | on |
| Alert rule | **none while it backfills** (it is down by design until ready; an alert would fire at once and mean nothing) |

The READY edge to record is the time of the monitor's first successful check (`get_uptime_monitor_details`, or the
monitor page). It is the figure of record, as 10912822's was for S230.

**Hourly, from the founder's Mac** (or the off-platform backup host, if it is up and has `flyctl` logged in): read
and write down one line per hour, UTC:

```
date -u +%FT%TZ
curl -s -o /dev/null -w 'live %{http_code}\n' https://nablaz-reader-v3.fly.dev/live
curl -s -o /dev/null -w 'ready %{http_code}\n' https://nablaz-reader-v3.fly.dev/ready
fly logs -a nablaz-reader-v3 --no-tail | grep -E 'Indexed block|Updated backfill indexing progress|Started returning 200|402|429|rror' | tail -40
```

Record per chain the last `Indexed block chain=… number=…` (Arbitrum, Base, Polygon, OP Mainnet, Linea). Ponder's
own ETA is never used (it swung 31–306 h at S244). For scale only, not a deadline: the last full five-chain reindex
took 22h04m44s (S230, release created → first public 200).

**What counts as stuck** (each is a report to the CTO with the hourly lines; none is fixed in the same pass, and the
machine is never restarted to "unstick" it without the word — a restart costs a ~42 min recovery, below):

| Seen | Meaning | Act |
|---|---|---|
| A chain's last indexed block is the same on two hourly reads in a row (≥ 2 h), `/live` 200 | frozen index (the S249 watchdog's case) | report |
| `/live` not 200 on two reads in a row, or the log shows the start sequence again (`check-rpc`, a new `Started backfill`) | the process died or the machine restarted | report; check the schema name is unchanged (a new schema = a new reindex: STOP) |
| `402` / `429` lines, or `scripts/rpc-limit-detector.mjs` flags | an RPC provider limit | report with the chain and provider name (never the URL) |
| Every chain at head (`Indexed block` tracking the chain tip), `/ready` still 503 for 60 min | stuck at the head gate (S232 kind) | report |
| Slow but moving | not stuck | keep watching |

At `/ready` 200: the founder or the SE records the edge and then, before anything else, runbook step 7 (views, T1/T2
on the NEW cluster `nvwq9oz34g4r3kl1`) and 7a (`r11_incomplete`, expected no rows).

## 2. The order to the switch (CTO ruling S257): every restart on V3 while it serves no one

**Rule.** Every restart happens on `nablaz-reader-v3` while it serves no one, BEFORE `read.nablaz.io` switches, so no
visitor ever sees a 503. A restart is any deploy, `fly secrets set`/`import` or `machine update`: Ponder's crash recovery
rebuilds every index on the same schema, measured 41m13s (S242) and 42m42s (S228, the figure of record) of `/ready` 503
for one restart, 55m28s for two (S236). After the switch nothing in this list restarts the serving machine.

Every command runs on the founder's Mac, logged in to Fly as an owner of `nablaz-labs` (`fly auth whoami`), in a
clone of `cyninzf/nablaz-sdk` (`<sdk>` below). Record a UTC time (`date -u +%FT%TZ`) at every step and read-back. A
read-back that differs is a STOP and a report; nothing is corrected in the same pass.

### 2.0 Before (a): read once, keep the values for (a), (c), (d)

Precondition: V3 reached `/ready` 200 once (§1), and runbook steps 7 and 7a are recorded. (Deploying in the middle
of the first backfill is not on this list: the first ready edge proves the backfill finished under the deploy that
started it.)

```
fly releases -a nablaz-reader-v3 --image                 # the live release and its image tag
fly mpg connect nvwq9oz34g4r3kl1 --json -c "select distinct table_schema from information_schema.view_table_usage where view_schema = 'reader'"   # S: the schema the reader views point at
fly mpg connect nvwq9oz34g4r3kl1 --json -c "select value::jsonb->>'build_id' as build_id from \"S\"._ponder_meta where key = 'app'"
fly machines list -a nablaz-reader-v3 --json | jq '.[0] | {id, state, image: .config.image, guest: .config.guest, env: .config.env}'
fly secrets list -a nablaz-reader-v3                      # names and digests only
```

Read-back: one machine, started; exactly one schema behind the `reader` views; `build_id` = `a4cc8900d3`; S written down exactly (it is the schema every deploy
below resumes); the machine's `config.env` keys written down (`ENV_FLAGS` below: every key except `FLY_PROCESS_GROUP`,
`PRIMARY_REGION` and fly.toml's own `PORT`, each as `--env KEY=VALUE`). `config.env` holds no secret (secrets are
separate). Secrets list: `DATABASE_URL` (the V3 cluster), the ten RPC names, `MCP_CLIENT_IP_HEADER`, `NABLAZ_FEED`,
`NABLAZ_TX`; no `SENTRY_DSN`, no `NABLAZ_SEARCH`.

**Why `READER_SCHEMA` on every deploy below.** `scripts/reader-start.sh` names the schema after the new image's tag
unless `READER_SCHEMA` is set: a plain `fly deploy` would start a NEW schema, a full reindex (~22 h), whatever the
build id. With `READER_SCHEMA=S` and the same build id it resumes S (`hosted-read.md`, "Resuming a schema"; Ponder
refuses S at start if the build id differs, and nothing is dropped). Every other machine env value is passed
explicitly too: a deploy can drop machine env it is not given (S236, step 6a).

### (a) Deploy the merged #75 commit with `SENTRY_DSN` staged into the same release: one restart

Gate: K7, the CTO names the Sentry project; the founder provisions the key. The SE never sees, prints or pastes it.

1. The commit and its id:
   ```
   cd <sdk> && git fetch origin && git checkout --detach 34a4a110583759043a85cd5639e8c0b03173d0a1
   cd packages/reader && pnpm install --frozen-lockfile && env -u DATABASE_URL READER_{ARBITRUM,BASE,POLYGON,OPTIMISM,LINEA}{,_GROUNDING}_RPC_URL=http://127.0.0.1:1 node scripts/bid.mjs HEAD && cd ../..
   ```
   Read-back: `HEAD … buildId a4cc8900d3`, equal to the live `build_id` from 2.0. Different: STOP (a deploy would
   reindex).
2. Stage the key (no restart): in Sentry, the CTO's project → Settings → Client Keys (DSN) → copy. Then
   ```
   printf 'SENTRY_DSN=%s\n' "$(pbpaste)" | fly secrets import --stage -a nablaz-reader-v3 && printf '' | pbcopy
   fly secrets list -a nablaz-reader-v3
   fly machines list -a nablaz-reader-v3 --json | jq '.[0] | {state, updated_at}'
   ```
   Read-back: `SENTRY_DSN` listed (staged, with a digest); the machine's `updated_at` unchanged and `/live` 200: it
   did not restart.
3. Deploy, the one restart (from `<sdk>`, at the detached commit):
   ```
   fly deploy -a nablaz-reader-v3 --ha=false --env READER_SCHEMA=S ENV_FLAGS < /dev/null
   ```
   Read-back, in order:
   - `fly releases -a nablaz-reader-v3 --image`: a new release, its image from this deploy; `fly secrets list`:
     `SENTRY_DSN` deployed.
   - `fly machines list -a nablaz-reader-v3 --json`: exactly one machine; `config.guest` `performance`, 1 cpu, 4096 MB;
     `config.env` = 2.0's set plus `READER_SCHEMA=S`, nothing else changed (`hosted-read.md`, R-S222-9).
   - The log: Ponder started on schema S (no new schema; no `Started backfill` from the start blocks: either is a STOP).
   - `/live` 200 within minutes; `/ready` 503, then 200 after recovery (the V3 Sentry monitor records both edges).
   - `_ponder_meta` `build_id` still `a4cc8900d3` (2.0's query).
   - #75 is live: `curl -s 'https://nablaz-reader-v3.fly.dev/read/42161/0x27978DACf9627BbfDC3d536Aae52FeCC750E5fc0?limit=1' | jq '{totals: (.totals|keys), next}'`
     shows the totals' keys and a `next` (or `null`).
4. The Sentry test event, after `/live` 200 (proves the key, the machine's egress and the reader's own sender,
   `packages/reader/src/r11-report.ts`):
   ```
   B64='aW1wb3J0KCIvYXBwL3BhY2thZ2VzL3JlYWRlci9zcmMvcjExLXJlcG9ydC50cyIpLnRoZW4oKG0pID0+IG0ucmVwb3J0UjExSW5jb21wbGV0ZSh7IGlkOiAiczI1Ni1kc24tdGVzdC0iICsgRGF0ZS5ub3coKSwgY2hhaW5JZDogMCwgYmxvY2tOdW1iZXI6IDBuLCB0eEhhc2g6ICIweDAiLCByb290OiAiMHgwIiwgcmVhZDogIlMyNTYgU0VOVFJZX0RTTiB0ZXN0IGV2ZW50LCBub3QgYW4gaW5jaWRlbnQiLCBmYWlsdXJlOiAidHJhbnNwb3J0IiwgZGV0YWlsOiAic2VudCBieSBoYW5kIGZyb20gdGhlIFYzIG1hY2hpbmUgdG8gcHJvdmUgdGhlIGtleSIgfSkpLnRoZW4oKG9rKSA9PiBjb25zb2xlLmxvZygic2VudHJ5IHRlc3QgZXZlbnQgYWNjZXB0ZWQ6ICIgKyBvaykp'
   fly ssh console -a nablaz-reader-v3 -C "node --experimental-strip-types --disable-warning=ExperimentalWarning -e \"eval(Buffer.from('$B64','base64').toString())\""
   ```
   Decoded, the base64 (no backslash rides `-C`, S195-L3) is:
   ```js
   import("/app/packages/reader/src/r11-report.ts").then((m) => m.reportR11Incomplete({ id: "s256-dsn-test-" + Date.now(), chainId: 0, blockNumber: 0n, txHash: "0x0", root: "0x0", read: "S256 SENTRY_DSN test event, not an incident", failure: "transport", detail: "sent by hand from the V3 machine to prove the key" })).then((ok) => console.log("sentry test event accepted: " + ok))
   ```
   Read-back: `sentry test event accepted: true` (nothing else is printed, never the key); in Sentry within a minute one
   warning, logger `r11`, message `R11: the check could not be completed (S256 SENTRY_DSN test event, not an
   incident)`, tags `rule=R11 chain=0 failure=transport`; then resolve it. `false`: STOP (key absent from the process,
   not a DSN, or refused). Dry-run in the Codespace (S256): `true` against a local listener with a fake key, `false`
   without one.

### (b) Soak (runbook step 8), on V3 as it now runs

```
node scripts/fly-log-poll.mjs ~/nablaz-v3-capture nablaz-reader-v3 &           # the log capture G2 reads
node docs/measurements/s244-soak.mjs https://nablaz-reader-v3.fly.dev/ready ~/nablaz-v3-soak
FLY_API_TOKEN_V3="<a token for nablaz-reader-v3>" node docs/measurements/s244-per-block-window.mjs nablaz-reader-v3 ~/nablaz-v3-capture/log.txt
```

- G1: `PASS 60 min of 200s`. G2, inside G1's window: busy ms per block under 97. G2 reads only `FLY_API_TOKEN_V3` and
  refuses to run without it (S257; never `FLY_API_TOKEN`, the old app's). The token: the V3 app token made at F-step
  (the one in the Codespaces secret of that name), or `"$(fly auth token)"` in that one command; never echoed.
- Then step 8's V3 notes (K5, K6, the "nothing indexed" note for an address with no V3 entry) and the test-account
  baseline, against `nablaz-reader-v3.fly.dev`.
- A miss is a report, never a tolerance edit; a failed soak is rerun only on a new order.

### (c) Deploy the search PR's commit after it merges (code-only, same build id), then the timed preflight

Only after that PR is merged on its own written word. `<merge>` is its merge commit on main.

1. `cd <sdk> && git fetch origin && git checkout --detach <merge>`, then `bid.mjs HEAD` as in (a)1: `a4cc8900d3`, else
   STOP.
2. Re-read 2.0's `machines list` (the env now carries `READER_SCHEMA=S`; pass the set as read), then
   ```
   fly deploy -a nablaz-reader-v3 --ha=false --env READER_SCHEMA=S ENV_FLAGS < /dev/null
   ```
   Read-back as (a)3 (one machine, env unchanged, schema S, `build_id` `a4cc8900d3`, `/ready` 503 then 200). `SENTRY_DSN`
   is still listed. `/search` stays off: `curl -s -o /dev/null -w '%{http_code}\n' 'https://nablaz-reader-v3.fly.dev/search?chain=42161&from=2026-12-16&to=2026-12-16'`
   answers the off status (no `NABLAZ_SEARCH` yet).
3. The timed preflight, **on the CTO's word**, from a throwaway console of the V3 app (its image carries the S257
   script; its `DATABASE_URL` is the V3 cluster):
   ```
   fly console -a nablaz-reader-v3
   # inside:
   node -e 'const h=new URL(process.env.DATABASE_URL).hostname; console.log(h.includes("nvwq9oz34g4r3kl1") ? "V3 cluster" : "NOT the V3 cluster: STOP")'
   cd /app/packages/reader && node --import ./scripts/ts-resolve.mjs --experimental-strip-types --disable-warning=ExperimentalWarning scripts/search-preflight.ts reader --timed
   ```
   Read-back: the first line prints `V3 cluster` (never the serving `zp2wjrelx350dn4q`); the preflight's whole output is
   kept, with every `WARN`. Check (d) now FAILs unless each picked fact is in its answer with its source and the label
   its row requires; until V3 holds a self-statement it prints `V3 entry: not yet on record — not checked`.
   - Exit 0 `search-preflight: PASS`: the CTO rules each WARN; then (d).
   - Exit 1: `NABLAZ_SEARCH` stays unset; STOP and report the output. Exit 2: nothing was checked.

### Search preflight list: fixed and merged before (d) (CTO ruling S259 #3)

Both are open today; (d) does not run until each is fixed on main, deployed, and checked here.

- **The front logs a search's query string on a reader 5xx.** `packages/mcp/src/http.ts:205` (`logReaderError`,
  `packages/mcp/src/server.ts:90`) writes `reader <status> on GET /search?<query>: <body>` to stderr (Fly logs): the
  path it is given carries `url.search` (`http.ts:244`). The fix logs the path without the query for `/search`.
- **Postgres may log a cancelled search statement with its text.** The search statements carry their values as
  literals (`packages/reader/src/api/search.ts`, `searchSql`). A statement stopped by `statement_timeout` (57014) is an
  ERROR; under Postgres's default `log_min_error_statement = error` the server log keeps the statement's full text.
  Read the V3 cluster's setting (`SHOW log_min_error_statement;`, read-only) and fix one side before (d): the setting,
  or statements that carry no searched value in their text.

### (d) `NABLAZ_SEARCH=on` on V3 (a restart, still unserved), then `/ready` 200

On the CTO's word, after (c) PASS and the WARN rulings:
```
fly secrets set NABLAZ_SEARCH=on -a nablaz-reader-v3
```
Exactly `on` (the reader and the front test `=== "on"`). A Fly secret, as `NABLAZ_FEED` and `NABLAZ_TX` on the post-S243
apps. Read-back: `fly secrets list` shows it; `fly machines list --json`: one machine, `config.env` unchanged
(`READER_SCHEMA=S` kept), the same image; the log shows schema S and the front's start line with search on; `/ready`
503 then 200; then
`curl -s 'https://nablaz-reader-v3.fly.dev/search?chain=42161&from=2026-12-16&to=2026-12-16' | jq '{facts: (.facts|length), notes}'`
answers 200 with facts and notes (not the off answer).

### (e) The switch of `read.nablaz.io`, on the founder's word, then web `AI_SEARCH_RECORD` on

1. Runbook step 9 as written: T4.0 `fly certs add read.nablaz.io -a nablaz-reader-v3` → `fly certs show read.nablaz.io -a
   nablaz-reader-v3` reads `Issued` before any flip; T4.1 the `_acme-challenge.read` CNAME if its target changed, read
   back with `dig +short CNAME _acme-challenge.read.nablaz.io`; T4.3 before the paste
   `cmp <(curl -s https://nablaz-reader-next.fly.dev/.well-known/agent-registration.json) <(curl -s https://nablaz-reader-v3.fly.dev/.well-known/agent-registration.json)`
   prints nothing; THE CUT: CNAME `read` → `nablaz-reader-v3.fly.dev` at the DNS host; read back
   `dig +short CNAME read.nablaz.io` = `nablaz-reader-v3.fly.dev.`, A/AAAA equal `fly ips list -a nablaz-reader-v3`,
   `curl -s -o /dev/null -w '%{http_code}\n' https://read.nablaz.io/ready` 200, `/count` 200, a `/read` with
   `-H 'x-nablaz-caller: fixture'` seen in `fly logs -a nablaz-reader-v3`; and the 32-byte probe
   `curl -s https://read.nablaz.io/read/42161/0x1111111111111111111111111111111111111111111111111111111111111111`
   no longer `{"error":"not an address"}` (`docs/reader/s256-r3-8-gate-sdk.md` §5). T4.4:
   `node docs/measurements/s244-soak.mjs https://read.nablaz.io/ready ~/nablaz-v3-postcut` PASS; Sentry 10912822 green.
   No restart of V3 follows.
2. Web `AI_SEARCH_RECORD` on, after 1 reads back, in the web project's checkout (WE confirms the value web reads):
   ```
   vercel env add AI_SEARCH_RECORD production      # value as WE names it
   vercel env ls production | grep AI_SEARCH_RECORD
   vercel --prod
   ```
   Read-back: the variable listed for production; the new deployment Ready; the web's record search answers from
   `read.nablaz.io/search`.

Rollback: before (e), nothing served changed (V3 serves no one). After the cut, while -next runs: flip the CNAME back,
its certificate `Issued` first (G3).

## 3. #74 (`s255/search-hardening`, head `7ab9f74`): superseded by #76 (S257)

Rebuilt as `s257/search-hardening` from main `34a4a11` (#75 merged): #74's six own commits (after #65's
pre-squash head `eadf2e5`, whose tree equals main's #65 squash) cherry-picked, two import-only conflicts resolved
keeping #75's read paging and totals and adding search on top. Then: the CI race fixed (fake timers), check (d)'s third
check, G2's token by name, this runbook. #74 stays open for the founder to close. What is left before the new PR can
merge: CI green at its head (fork tests included), build id `a4cc8900d3` (checked), and the written per-SHA merge word.
The timed run is (c) above, after it merges and deploys on V3.
