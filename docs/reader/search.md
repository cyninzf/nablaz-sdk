# Record search: `GET /search` and the MCP tool `search_record` (S254, hardened S255, round 2)

Record search finds entries by plain facts when a visitor has no link and no hash, for example "about $12 last
Tuesday", or a screenshot with an amount and a date. NablaZ's AI calls it in agent step 2. It matches **amounts,
dates, tokens and address prefixes only**. The reader holds addresses, not company names. It never matches a name and
does no fuzzy match. Code: `packages/reader/src/api/search.ts` (the search), `packages/reader/src/api/search-route.ts`
(the route and its adapters, S255 round 2: the reader, the tests and the preflight all run this one handler) and
`packages/reader/src/api/label-history.ts` (the label steps it shares with `GET /read`). MCP: `search_record` in `packages/mcp/src/server.ts`,
beside `read_subject`, with the same parameters (`chainId` there is `chain` here) and the same output. The tool is
offered only when search is on (`NABLAZ_SEARCH=on`, the switch the HTTP door reads), on stdio and HTTP alike; when it
is off, `tools/list` does not name it.

## Parameters

Give at least one of: a time window, an amount, or a counterparty. **An amount or a counterparty needs a time window
as well** (S255): without `from` and `to` it is a 400, `an amount (amountMin, amountMax) or a counterparty prefix needs
a time window: give from and to as well, at most 31 days apart`. A window alone is a search. `chain` or `token` alone
is not. Any other parameter, `name` included, is a 400. So is a parameter given twice.

| Parameter | Meaning |
|---|---|
| `chain` | One served chain id (42161, 8453, 137, 10, 59144). Default: every served chain. |
| `from`, `to` | UTC, both required together. A date `YYYY-MM-DD` is a whole day (`from` its first second, `to` its last). A time is `YYYY-MM-DDTHH:MM[:SS]` with an optional `Z`. Other offsets are refused. Inclusive, on the block time. |
| `amountMin`, `amountMax` | Both required together, inclusive, with a window. In `search_record` they are **decimal strings only** (`"12"`, `"0.01"`); a JSON number is refused, because a number above 2^53 arrives already rounded. An exact amount is `amountMin = amountMax`. In **US dollars** (at most 12 whole digits and 6 decimals, so at most $999,999,999,999.999999; a 13th whole digit is a 400) for the verified-standard stablecoins: native USDC on Arbitrum One (42161) and Base (8453), the list in `src/standard-tokens.ts`. Without `token`, a dollar amount searches only those two chains, and the answer names each chain it skipped. For any other token, `token` must be its address and amounts are in its **smallest unit**: the integer the facts carry, at most 78 digits (a uint256 has 78; a 79th is a 400), searched exactly (decimals are not indexed). |
| `token` | `USDC` (the only symbol on the list), or a token address. A listed address searches its own chain. Any other address is matched as given, in its smallest unit. |
| `counterparty` | `0x` and at least 6 hex characters. It is matched as a prefix against **either party** of a fact (see below). |

## Bounds

- The window is at most **31 days**, counted inclusively.
- A prefix needs at least **6 hex characters**.
- The amount range is at most **1.25×**: `amountMax ≤ 1.25 × amountMin`, about ±11% around one value ("about $12"
  is 11 to 13). Wider ranges are refused.
- At most **20 facts**, newest first by (block time, chain, block, log index). `"more"` describes **eligible** facts
  (S255 round 2): `true` means more facts that search would serve match than were served; narrow the search to see
  them. A withheld fact (below) is never counted in it and never takes an eligible fact's place: search reads past the
  first 21 rows of the record-entry arms (42, 84, then 168 per party column) until the order of the eligible facts is
  known. If withheld facts still fill the deepest read, `more` is `true` because there may be more, and a note says the
  search stopped there.
- The front's per-IP rate limit and caller classes apply as at every door. `/search` is its own door, `search`, in
  the caller counts.

## Limits and refusals (S255)

A refusal is an error that says what happened. It is never an empty `facts` list: an empty list means the search ran
to the end and found nothing.

| Limit | Value | Refused with |
|---|---|---|
| Per caller | 10 searches a minute, `GET /search` and `search_record` together (front, `packages/mcp/src/search-limits.ts`); see below | 429, `Retry-After`; `search rate limit exceeded: at most 10 searches a minute per caller (GET /search and search_record together); try again in N s` |
| Per statement | **3 s for one statement**: every database statement of a search (the search statements, the reads of the rows by id, the signer check, and every enrichment read) runs in a transaction under `SET LOCAL statement_timeout`, set before each one to 3000 ms or the time the search has left, whichever is less | 503, `reason: "timeout"`: `the search took too long (more than 3 s) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again` |
| Per search | **10 s for the whole search**, from admission: the checkpoint read, the statements and the enrichment (labels, cites, permissions) together | 503, `reason: "deadline"`: the same words with `more than 10 s in all` |
| At once, per reader | 2 searches; one more is refused at once, not queued. The slot is taken at admission, before any awaited work | 503, `reason: "busy"`, `Retry-After: 2`: `search is busy (too many searches at once), so nothing was searched: try again in a few seconds` |

The reader marks each of these 503s with the header `x-nablaz-search: timeout|deadline|busy`. The front answers with
the same words, and `search_record` returns them as an error (`GET /search: HTTP 503 (timeout)` and the words). S255
round 2: the reader's other 503s on `GET /search` carry the same header: `off` (its `NABLAZ_SEARCH` is not `on`, so
a front that relays search while its reader does not, a flag mismatch, which the front logs) and `not-ready` (no
checkpoint for a searched chain yet, or no served schema), each with `{"ready":false}`. The front answers both as not
ready (`503 {"ready":false}`, and the tool's not-ready result), never as an internal error. Any other reader 5xx stays
`{"error":"internal error"}`. Every 429 of the front carries `Retry-After`.

**One budget per request (S255 round 2).** The flag and the query are checked first (no wait); then the slot is taken
and the 10 s start. Everything after that counts against them: the checkpoint read (Ponder's `/status`, aborted at the
deadline), the statements, and the enrichment. A statement stopped by its limit, in any stage, is the `timeout` or
`deadline` refusal, never a 200 with missing data. The slot is released when the work has stopped, not when the
answer is sent: a statement still running at the deadline holds its slot until Postgres cancels it, which its limit
(never longer than the time left) makes no later than the deadline. A provider call for a label still out at the
deadline is no longer waited for, but it is not cancelled (viem's `getCode` takes no abort signal): it holds no
database connection (each enrichment read is its own short transaction, and none is open during a provider call) and
ends at the transport's own timeout. The front's readiness check before a search has its own limit, 2 s
(`SEARCH_READY_TIMEOUT_MS`); past it the reader is treated as not answering.

**The per-caller limit** is a fixed one-minute window per HTTP front process and per caller (the client address, or
`MCP_CLIENT_IP_HEADER`): the window starts at the front's first request and restarts every 60 s for every caller at
once, so a caller can make up to 10 searches at the end of one window and 10 more at the start of the next; it is not a
sliding window, and two front processes would count apart. Ten a minute bounds one caller at 10 × 10 s of one read
connection per minute in the worst case. **stdio has no caller limiter**: its one caller is the local process that
started it, against a reader it points at itself (`NABLAZ_READER_URL`), so there is no other caller to protect; the
reader's own limits (2 slots, 3 s per statement, 10 s per search) still hold for it.

## What is searched, on which columns

| Fact kind (source) | Amount, token | Party columns a prefix matches |
|---|---|---|
| Record entries (`nablaz:record`) | `amount`, `asset` | `subject`, `counterparty` |
| Vault payments (`nablaz:vault_payment`) | `value`, `token` | `account`, `payee` |
| Spend-permission and delegation payments (`*_payment`) | `amount`, `token` | `payer`, `payee` |
| EIP-3009 rail settlements (`eip3009:authorized_transfer`) | `amount`, `token` | `authorizer`, `intake`, `final_receiver` |
| DelegationManager redemptions (`metamask:redemption`) | none | `root_delegator`, `delegator`, `delegate` |

A redemption has no amount and no token, so it is not matched when `amountMin`, `amountMax` or `token` is given. Its
payments are matched, and the answer has a note saying so. Spend permissions and their approvals and revocations,
credit-line events and ERC-8004 feedback are not searched. They are read on a subject's own page.

## The answer

```
{ "query": {…as given…}, "chains": [42161, 8453], "asOfBlock": { "42161": "…", "8453": "…" },
  "facts": [ …each exactly as GET /read serves it, plus subject, subjectField and subjectForm… ], "more": false, "notes": [ … ] }
```

- Each fact comes from the GET /read builder for its row, read the same way, with the same label at the row's own
  log, the same R7 cite resolution, and the same permission pairing. The source, label, terms, explanations, cite and
  reproducing command are all the same. A fact that R11 lowered or marked incomplete reads exactly as on `/read`.
  Finding it through search never upgrades it. `subject` and `subjectField` name the subject whose `/read` page
  carries the fact, as on the tx door. `subjectForm` names its form: `address` (20 bytes) or `key-or-set` (a
  NablaRecordV3 key or set id, 32 bytes, kept so the fact links to `GET /read/:chainId/:id`). When the subject is an
  account NablaZ operates itself, the fact also carries `ownSubject`; when a fact names one as another party, `/search`,
  `/read` and the tx door all carry `ownCounterparties` on it, one row per field (`src/api/own-subject.ts`). Both are
  labels NablaZ states; neither changes the fact.
- **Labels.** A search makes at most 5 provider (RPC) calls for NablaZ labels, **counted as made** (S255 round 2): a
  chain's canonical mandate code hashes once (2 calls), then one per distinct (chain, mandate, block) not read yet, the
  mandate being the one in force at the row (its latest counted DEPENDENCY_SET before the row's log, else the one it was
  initialized with). Two matched rows of one block on either side of a DEPENDENCY_SET are two calls. Only rows that take
  a NablaZ label on `GET /read` are candidates: an account's own record entry and its vault payment. A NablaRecordV3 row
  and an authority-ignored row keep the self-statement label `GET /read` gives them, with no lookup, and are never
  charged. Rows past the budget carry `"label": null`, `"shape": null` and `labelNote`: `label not looked up: a search
  makes at most 5 provider calls for NablaZ labels; GET /read/:chainId/:address gives this subject's label`; a note
  counts them. No label is guessed, no (c) note is written for them, and the request never fails for the budget (the
  provider client's own guard refuses a sixth call as a row without a label, never a 500). The label steps are the ones
  `GET /read` runs (`src/api/label-history.ts`), so a labelled row's fact equals `/read`'s
  (`test/unit/search-route.test.ts`, through the reader's own app). Rows are enriched by group: per chain one account
  query and one history read (two queries), one cite query; one permission query.
- **Key and set subjects GET /read refuses.** Before a fact about a key or set id is served, search runs the same
  `signersView` check as `GET /read`. Where `/read` would answer 422 (a genesis whose preimage does not hash to the id,
  more than one genesis, or signer rows without a genesis), the fact is withheld and a note says so:
  `withheld: a fact about key or set subject <chain>-<id>: <reason>; GET /read refuses this subject (422), so search
  does not serve its facts`. An id with no signer rows is served, as `/read` serves it (200 with a note). The check runs
  in the search transaction, before the cut, so a withheld fact never takes an eligible one's place; the notes name the
  withheld facts ranked above the first eligible fact not served (all of them when none was cut).
- Every row is at or below its chain's `asOfBlock`. If nothing matches, `facts` is empty, `asOfBlock` gives the block
  each chain was checked at, and a note says nothing was found (not when facts were withheld: the withheld note says
  why). The answer never guesses.
- 400 for a bad or unknown parameter, with the reason. 404 for a chain not read here. 503 `{"ready":false}` while the
  door is off, or while a searched chain has no checkpoint. 429 and the marked 503s: see Limits and refusals. The tool and the front treat a reader behind the head
  gate as not ready: there is no dated search.

## Indexes and the flag

`ponder.schema.ts` adds the indexes search needs. They ride #65's single reindex:

- `record_entries_amount` (chain_id, asset, amount), `record_entries_counterparty` (chain_id, counterparty)
- `vault_payments_amount` (chain_id, token, value), `vault_payments_payee` (chain_id, payee)
- `external_payments_amount` (chain_id, token, amount)
- `rail_settlements_time` (chain_id, block_timestamp), `rail_settlements_amount` (chain_id, token, amount),
  `rail_settlements_intake` (chain_id, intake, block_timestamp), `rail_settlements_final_receiver` (chain_id,
  final_receiver, block_timestamp): S255, so a busy receiver's prefix search reads only its window's rows
- `external_redemptions_time` (chain_id, block_timestamp)

Every other arm already has an index: the `*_feed` indexes for time, and the `/read` indexes for the other party
columns. A search runs one statement per chain. Each arm is equality on `chain_id` plus a range on one indexed
column. A prefix is the half-open range `[prefix, prefix + 1)`, so it can use a plain btree. `test/unit/search.test.ts`
checks that every arm has an index, and that PGlite plans no sequential scan.

The door is off unless `NABLAZ_SEARCH=on`, on the reader and on the front (the `NABLAZ_TX` pattern). Turn it on only
after the schema that carries these indexes is the served one and `scripts/search-preflight.ts` passes there (runbook
`record-v3-reindex.md`, K2 and step 7b):

- (0) the undated amount and prefix searches are refused with the window message;
- (a) plain EXPLAIN of the measured searches (`scripts/search-cases.ts`, a 31-day window alone on every served chain
  among them): FAIL on a sequential scan of a searched table, and FAIL on an index scan bounded by `chain_id` alone on
  a table that has rows on that chain (on a chain with no rows there it is a NOTE); each case prints the rows its scans
  read, as estimated;
- (b) the party columns' collation orders lowercase hex byte by byte.

`--timed` adds (c): the worst cases taken from the data (an amount over the latest 31 days on every chain; S255 round 2:
the busiest 6-hex prefix counted over every party column of every searched table and chain together, not the busiest
single address's; that prefix with an amount; the most common token off the verified-standard list with the dates;
USDC with the dates; the window alone; $0.01 USDC on Base; and Base USDC's most common amount of its earliest 31 days
searched in its latest 31), each through `EXPLAIN (ANALYZE)` under the 3 s statement limit, with its time and the rows
examined **per arm** (each scan node); FAIL at 3 s for a statement or 10 s for a case. The output says what these times
leave out: planning, the round trip, the reads by id, the signer check, the enrichment reads, the provider calls and the
answer's assembly.

`--timed` also adds (d), S255 round 2: **the route**, `GET /search`'s own handler and adapters
(`src/api/search-route.ts`, what the reader mounts) on a separate connection whose every transaction is READ ONLY, with
each chain's provider from its RPC variable (never printed): one indexed account's own entry, one vault payment, one V3
self-statement, one withheld key or set subject (it must be withheld), and one empty window (it must say nothing was
found), each picked from the data; FAIL on any 5xx. S257, the third check: a 200 is not a pass. Each picked fact must be
in its answer by chain, tx and log index, from its table's source, naming its subject, with the label its row requires: a
V3 self-statement (the class an off-chain writer's own entry is in) exactly `(f) self-statement — written by <writer>
about itself` from NablaRecordV3; an account's own entry or vault payment a NablaZ label (a)-(d), never (e), (f) or none
(`scripts/search-preflight-facts.ts`). With no V3 self-statement on record it prints `V3 entry: not yet on record — not
checked`. A case the data has no example of is a NOTE. It needs the ten RPC
variables of `src/chains.ts`.

`--timed` executes the searches, (c) and (d) alike, so (CTO ruling, S255) it runs **only on `nablaz-reader-v3-db`
after `/ready`, never on the database serving read.nablaz.io, and only on the CTO's word at that time**.

## What is measured where (S255 round 2)

The unit tests run on PGlite, which does not enforce `statement_timeout` (measured S255: a 200 ms limit, a 113 s
statement, no cancel). So they prove that the route sets the limit before every statement, the enrichment's included,
never longer than the time left; that a cancel (Postgres's 57014) in any stage becomes the marked refusal; that the slot
is taken before the checkpoint read and released only once the work has stopped; and that a blocked provider or a slow
checkpoint ends at the deadline (`test/unit/search-route-budget.test.ts`, where the test plays Postgres's cancel at the
limit the route set). They cannot prove that Postgres cancels the real statement at that limit, how long the cancel
takes, or the real times and rows of the statements and the enrichment reads on the replacement database. Those are
measured there, by the preflight's `--timed` run ((c) and (d)), under the ruling above.

## Measuring

`scripts/search-measure.ts` (packages/reader) seeds a synthetic database at production-like volume in PGlite, with
Ponder's own DDL, and times five representative searches:

```
node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-measure.ts [dir] [scale]
```

S255 run (2026-12-15, Codespace; PGlite on disk, so not the served Postgres: the plan shapes carry over, the absolute
times do not). Rows: 2,000,000 external payments, 1,000,000 rail settlements, 1,000,000 redemptions, 20,000 record
entries, 5,000 vault payments, over 120 days. Each time is the median of five warm runs of one whole search: its
statements, then its rows read by id. No RPC is included: the NablaZ label reads are not timed. The S254 run's undated
cases ("a quiet address prefix alone, all time", "an amount alone, all time") are now refused, so they are dated here.

| search | median ms | min-max ms | facts |
|---|---|---|---|
| "about $12 last Tuesday": one day, $11-$13, every chain | 11.7 | 11.6-12.6 | 20 (more) |
| the homepage example: Oct 25 2026, exactly $0.01 | 9.7 | 9.3-10.1 | 20 (more) |
| a common exact amount over 31 days: $0.01 USDC on Base | 9.5 | 6.9-11.1 | 20 (more) |
| a quiet address prefix (0xc4f36a) within 31 days, every chain | 23.1 | 22.3-23.8 | 0 |
| a busy payer's prefix (0x3b065e) within 31 days | 24.9 | 24.6-26.2 | 20 (more) |
| an amount over 31 days: $1.00-$1.25, every chain | 24.0 | 23.1-63.8 | 20 (more) |
| a 31-day window alone on chain 42161 / 8453 / 137 / 10 / 59144 | 8.8 / 9.8 / 6.3 / 6.4 / 3.6 | | 20 (more), 0 on 59144 |

No plan has a sequential scan. Where several indexes could serve an arm, the planner chose among them. One example:
a busy one-day window reads the `*_feed` index backward and stops at 21 rows. On the same database the preflight's
`--timed` cases took 0.3-72 ms. The slowest, the busiest address's 6-hex prefix (0xe4ed12, a rail intake with
10,334 rows in 31 days), reads only the window: 10,000 rows examined, 71.5 ms, with `rail_settlements_intake` and
`rail_settlements_final_receiver` on (chain_id, party, block_timestamp) (S255; before that change it read the
address's whole history, 40,000 rows, 231 ms). These are figures from the 4M-row synthetic database, not the served
database.
