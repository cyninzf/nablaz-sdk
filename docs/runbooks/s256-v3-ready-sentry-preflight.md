## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

> Committed S256 · Dec 17 2026 · SE. Plan only: no Fly command was run from the Codespace, nothing was set, deployed or
> created. Every Fly step below is the founder's, from the founder's Mac, each on its own word. The repo's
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

## 2. `SENTRY_DSN` on V3 (K7), before the soak

**Gate.** K7: "the CTO's word at the deploy: deploy with the sender off, or a key provisioned first (not by the SE)".
The key is the CTO's to choose (which Sentry project receives R11 reports) and the founder's to set. The SE never
sees, prints or pastes it.

**Why before the soak.** Setting a secret restarts the machine. V3 then runs Ponder's crash recovery on the same
schema (the image tag, and so the schema, is unchanged by `secrets`): measured 41m13s (S242) and 42m42s (S228, the
figure of record) of `/ready` 503 for one restart; 55m28s for two (S236). The soak (G1, 60 min of 200s) must start
after that recovery, never across it. V3 serves no one yet, so this 503 is public to no one.

Steps, founder's Mac, one sitting (record a UTC time at each):

1. `fly auth whoami`; `fly secrets list -a nablaz-reader-v3` — names and digests only; `SENTRY_DSN` absent.
2. In Sentry, the project the CTO names → Settings → Client Keys (DSN): copy the DSN to the clipboard. Do not paste it
   anywhere else.
3. Set it from the clipboard, so it never reaches the screen or shell history:
   ```
   printf 'SENTRY_DSN=%s\n' "$(pbpaste)" | fly secrets import -a nablaz-reader-v3
   ```
   Then clear the clipboard (`printf '' | pbcopy`). This starts the restart: record the UTC time.
4. Read-back: `fly secrets list -a nablaz-reader-v3` shows `SENTRY_DSN` with a digest; `fly status -a
   nablaz-reader-v3` shows one machine, started, the same image as before; `/live` 200 within minutes; `/ready` 503,
   then 200 after recovery (the V3 monitor gives both edges). The log shows the same schema name as before and no
   `Started backfill` from the start blocks — a new schema or a backfill from scratch is a STOP.
5. **The test event** (proves the key, the machine's egress to Sentry, and the reader's own sender,
   `packages/reader/src/r11-report.ts`, with the key it will use). After `/live` 200:
   ```
   B64='aW1wb3J0KCIvYXBwL3BhY2thZ2VzL3JlYWRlci9zcmMvcjExLXJlcG9ydC50cyIpLnRoZW4oKG0pID0+IG0ucmVwb3J0UjExSW5jb21wbGV0ZSh7IGlkOiAiczI1Ni1kc24tdGVzdC0iICsgRGF0ZS5ub3coKSwgY2hhaW5JZDogMCwgYmxvY2tOdW1iZXI6IDBuLCB0eEhhc2g6ICIweDAiLCByb290OiAiMHgwIiwgcmVhZDogIlMyNTYgU0VOVFJZX0RTTiB0ZXN0IGV2ZW50LCBub3QgYW4gaW5jaWRlbnQiLCBmYWlsdXJlOiAidHJhbnNwb3J0IiwgZGV0YWlsOiAic2VudCBieSBoYW5kIGZyb20gdGhlIFYzIG1hY2hpbmUgdG8gcHJvdmUgdGhlIGtleSIgfSkpLnRoZW4oKG9rKSA9PiBjb25zb2xlLmxvZygic2VudHJ5IHRlc3QgZXZlbnQgYWNjZXB0ZWQ6ICIgKyBvaykp'
   fly ssh console -a nablaz-reader-v3 -C "node --experimental-strip-types --disable-warning=ExperimentalWarning -e \"eval(Buffer.from('$B64','base64').toString())\""
   ```
   The base64 carries no backslash over `-C` (S195-L3), as `s244-per-block-window.mjs` does. Decoded, it is:
   ```js
   import("/app/packages/reader/src/r11-report.ts").then((m) => m.reportR11Incomplete({ id: "s256-dsn-test-" + Date.now(), chainId: 0, blockNumber: 0n, txHash: "0x0", root: "0x0", read: "S256 SENTRY_DSN test event, not an incident", failure: "transport", detail: "sent by hand from the V3 machine to prove the key" })).then((ok) => console.log("sentry test event accepted: " + ok))
   ```
   - Expected output: `sentry test event accepted: true`. It prints nothing else: never the DSN.
   - In Sentry, within a minute: one warning event, logger `r11`, message `R11: the check could not be completed
     (S256 SENTRY_DSN test event, not an incident)`, tags `rule=R11 chain=0 failure=transport`. The SE can confirm it
     read-only. Then resolve that issue in Sentry.
   - `false`: the key is not in the process's environment, does not parse as a DSN, or Sentry refused it. STOP and
     report; nothing is retried in the same pass.
   - Dry-run here (S256, Codespace): the same code with a fake DSN pointing at a local listener posted one envelope
     to `/api/42/envelope/` and printed `true`; without a DSN it printed `false`.
6. Then step 8's G1 soak starts (§3).

## 3. The order to the switch, and the search preflight

1. **`/ready` 200** on V3 (§1), then step 7 and 7a.
2. **Sentry** (§2): key set, recovery to `/ready` 200, test event seen.
3. **Soak and gate (step 8):** G1 `node docs/measurements/s244-soak.mjs https://nablaz-reader-v3.fly.dev/ready <dir>`
   → `PASS 60 min of 200s`; G2 `s244-per-block-window.mjs nablaz-reader-v3 <log>` inside G1's window, under 97 ms;
   the V3 notes and the test-account baseline. **Note on G2:** for an app not named `*-next` the script exits unless
   `FLY_API_TOKEN` is set, and passes it to `flyctl`. For V3 run it as
   `FLY_API_TOKEN="$FLY_API_TOKEN_V3" node docs/measurements/s244-per-block-window.mjs nablaz-reader-v3 <log>` (a token
   that can reach `nablaz-reader-v3`), never with the old app's token.
4. **Search preflight on `nablaz-reader-v3-db` (`nvwq9oz34g4r3kl1`), never on the serving `zp2wjrelx350dn4q`.**
   - Plan-only form (main's script: (a) plans, (b) hex order; no `--timed`): from a throwaway console with the V3
     app's `DATABASE_URL` (`fly console -a nablaz-reader-v3`), in `/app/packages/reader`:
     `node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-preflight.ts reader`.
   - `--timed` form ((0) refusals, (c) timed worst cases, (d) the route): **only on the CTO's word, only after
     `/ready` 200, only on this cluster.** It exists only on #74 (`s255/search-hardening`); the image V3 runs does
     not carry it, so a throwaway console of V3 cannot run it today. Either #74 merges and that commit is deployed on
     V3 (API and scripts only: build id stays `a4cc8900d3`, a code-only restart, ~42 min of 503 — it can be the same
     restart as §2 if the key is staged with `fly secrets set --stage` and the deploy follows), or the CTO names
     another place to run it. **Owed before it runs:** the third check's fix to (d) (§4).
   - Exit 0 PASS: record the output with every WARN; the CTO rules each WARN. Exit 1: `NABLAZ_SEARCH` stays unset,
     STOP. Exit 2: nothing was checked.
5. **The switch** (step 9, T4.0–T4.4), on the founder's word.
6. **`NABLAZ_SEARCH=on`** on the app, on the CTO's word. **Raised, not decided:** it is an environment variable, so
   setting it after the switch restarts the *serving* machine: ~42 min of `/ready` 503 on `read.nablaz.io`. The CTO
   rules whether to accept that window, or to set it before the switch (once preflight passes, so it rides a restart
   before the soak).
7. **Web `AI_SEARCH_RECORD` on** (web's Vercel environment; WE / founder), only after 6 reads back
   (`GET https://read.nablaz.io/search?...` answers, not the off body).

## 4. #74 round 2 (`s255/search-hardening`, head `7ab9f74`): what is left before it can merge

| # | Item | State |
|---|---|---|
| 1 | Rebase on main `47e4468` | **Owed.** `mergeable: CONFLICTING`: the branch carries #65's history from before the squash. 13 files conflict: `docs/reader/search.md`, `docs/runbooks/record-v3-reindex.md`, `packages/mcp/src/{http,server}.ts`, `packages/mcp/test/unit/{search-tool,server}.test.ts`, `packages/reader/scripts/search-{cases,preflight}.ts`, `packages/reader/src/api/{index,search}.ts`, `packages/reader/test/unit/search-db.ts`, `packages/reader/test/unit/search.test.ts`, `plugins/nablaz/skills/read-record/SKILL.md`. #74's own commits are the six S255 ones (`4a119e4` … `7ab9f74`). Four files overlap #75 (`http.ts`, `server.ts`, `server.test.ts`, `index.ts`): whichever merges second rebases on the other. |
| 2 | CI green | **Red on GitHub:** the last run on `7ab9f74` (2026-12-15 12:16Z) failed at `pnpm test`; the run before (`2ecd83a`) passed. The log cannot be read from this Codespace (403 on log download). Locally at `7ab9f74`, `CI=true`, RPC variables unset: sdk 102, mcp 130, reader 776 passed + 1 skipped. Cause unknown; read the log and rerun after the rebase. |
| 3 | The third check's fix to (d) | **Owed.** Today (d) FAILs only on a 5xx or a non-200; its check prints the labels and never fails on them. Fix: for each case, find the selected fact in the answer by chain, tx, logIndex and source, FAIL when it is missing, and FAIL when its label is not the expected one (own entry: the account's NablaZ label; vault payment: its label; V3 self-statement: `(f) self-statement — written by <writer> about itself`; withheld key or set subject: withheld, no fact; empty window: `NOTHING_FOUND`). A unit test per case. |
| 4 | Build id after the rebase | must stay `a4cc8900d3` (`bid.mjs` at `7ab9f74`: `a4cc8900d3`); a move is a STOP |
| 5 | `--timed` run on `nablaz-reader-v3-db` | after `/ready` 200, on the CTO's word (§3.4); output recorded, WARNs ruled |
| 6 | Merge | written per-SHA authorization (CTO ruling Dec 15) |
