# Record search: `GET /search` and the MCP tool `search_record` (S254)

Record search finds entries by plain facts when a visitor has no link and no hash, for example "about $12 last
Tuesday", or a screenshot with an amount and a date. NablaZ's AI calls it in agent step 2. It matches **amounts,
dates, tokens and address prefixes only**. The reader holds addresses, not company names. It never matches a name and
does no fuzzy match. Code: `packages/reader/src/api/search.ts`. MCP: `search_record` in `packages/mcp/src/server.ts`,
beside `read_subject`, with the same parameters (`chainId` there is `chain` here) and the same output.

## Parameters

All are optional, but give at least one of: a time window, an amount, or a counterparty. `chain` or `token` alone is
not a search. Any other parameter, `name` included, is a 400. So is a parameter given twice.

| Parameter | Meaning |
|---|---|
| `chain` | One served chain id (42161, 8453, 137, 10, 59144). Default: every served chain. |
| `from`, `to` | UTC, both required together. A date `YYYY-MM-DD` is a whole day (`from` its first second, `to` its last). A time is `YYYY-MM-DDTHH:MM[:SS]` with an optional `Z`. Other offsets are refused. Inclusive, on the block time. |
| `amountMin`, `amountMax` | Both required together, inclusive. An exact amount is `amountMin = amountMax`. In **US dollars** (up to 6 decimals) for the verified-standard stablecoins: native USDC on Arbitrum One (42161) and Base (8453), the list in `src/standard-tokens.ts`. Without `token`, a dollar amount searches only those two chains, and the answer names each chain it skipped. For any other token, `token` must be its address and amounts are in its **smallest unit**: the integer the facts carry (decimals are not indexed). |
| `token` | `USDC` (the only symbol on the list), or a token address. A listed address searches its own chain. Any other address is matched as given, in its smallest unit. |
| `counterparty` | `0x` and at least 6 hex characters. It is matched as a prefix against **either party** of a fact (see below). |

## Bounds

- The window is at most **31 days**, counted inclusively.
- A prefix needs at least **6 hex characters**.
- The amount range is at most **1.25×**: `amountMax ≤ 1.25 × amountMin`, about ±11% around one value ("about $12"
  is 11 to 13). Wider ranges are refused. The cost of an amount search is the number of rows in its range, so the
  bound keeps that number small even with no window.
- At most **20 facts**, newest first by (block time, chain, block, log index). `"more": true` means there were others;
  narrow the search to see them.
- The front's per-IP rate limit and caller classes apply as at every door. `/search` is its own door, `search`, in
  the caller counts.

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
  "facts": [ …each exactly as GET /read serves it, plus subject and subjectField… ], "more": false, "notes": [ … ] }
```

- Each fact comes from the GET /read builder for its row, read the same way, with the same label at the row's own
  log, the same R7 cite resolution, and the same permission pairing. The source, label, terms, explanations, cite and
  reproducing command are all the same. A fact that R11 lowered or marked incomplete reads exactly as on `/read`.
  Finding it through search never upgrades it. `subject` and `subjectField` name the address whose `/read` page
  carries the fact, as on the tx door.
- Every row is at or below its chain's `asOfBlock`. If nothing matches, `facts` is empty, `asOfBlock` gives the block
  each chain was checked at, and a note says nothing was found. The answer never guesses.
- 400 for a bad or unknown parameter, with the reason. 404 for a chain not read here. 503 `{"ready":false}` while the
  door is off, or while a searched chain has no checkpoint. The tool and the front treat a reader behind the head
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
`record-v3-reindex.md`, K2 and step 7b): plain EXPLAIN of the measured searches with no sequential scan of a searched
table, and the party columns' collation ordering lowercase hex byte by byte.

## Measuring

`scripts/search-measure.ts` (packages/reader) seeds a synthetic database at production-like volume in PGlite, with
Ponder's own DDL, and times five representative searches:

```
node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/search-measure.ts [dir] [scale]
```

S254 run (2026-12-14, Codespace, 8 cores; PGlite in memory, so not the served Postgres: the plan shapes carry over, the
absolute times do not). Rows: 2,000,000 external payments, 1,000,000 rail settlements, 1,000,000 redemptions, 20,000
record entries, 5,000 vault payments, over 120 days. Each time is the median of five warm runs of one whole search:
its statements, then its rows read by id. No RPC is included: the NablaZ label reads are not timed.

| search | median ms | min-max ms | facts | indexes in the plans |
|---|---|---|---|---|
| "about $12 last Tuesday": one day, $11-$13, every chain | 8.5 | 7.6-9.1 | 20 (more) | external_payments_feed, rail_settlements_amount, rail_settlements_time, record_entries_counterparty, record_entries_feed, vault_payments_feed, vault_payments_payee |
| the homepage example: Oct 25 2026, exactly $0.01 | 6.7 | 6.2-7.9 | 20 (more) | external_payments_amount, rail_settlements_time, record_entries_amount, record_entries_counterparty, vault_payments_amount, vault_payments_payee |
| a quiet address prefix alone (0xc4f36a), every chain, all time | 16.4 | 14.0-18.4 | 1 | external_payments_amount, external_payments_chain_id_payee_index, external_payments_chain_id_payer_index, external_redemptions_chain_id_delegate_index, external_redemptions_chain_id_delegator_index, external_redemptions_chain_id_root_delegator_index, external_redemptions_time, rail_settlements_chain_id_authorizer_index, rail_settlements_final_receiver, rail_settlements_intake, rail_settlements_time, record_entries_chain_id_subject_seq_index, record_entries_counterparty, vault_payments_chain_id_account_index, vault_payments_payee |
| a busy payer's prefix (0x3b065e) within 31 days | 17.2 | 16.8-20.7 | 20 (more) | external_payments_amount, external_payments_chain_id_payee_index, external_payments_chain_id_payer_index, external_redemptions_chain_id_delegate_index, external_redemptions_chain_id_delegator_index, external_redemptions_chain_id_root_delegator_index, external_redemptions_time, rail_settlements_chain_id_authorizer_index, rail_settlements_final_receiver, rail_settlements_intake, rail_settlements_time, record_entries_chain_id_subject_seq_index, record_entries_counterparty, vault_payments_chain_id_account_index, vault_payments_payee |
| an amount alone, all time: $1.00-$1.25, every chain | 12.2 | 10.7-13.1 | 20 (more) | external_payments_feed, rail_settlements_time, record_entries_counterparty, record_entries_feed, vault_payments_amount, vault_payments_payee |
| a 31-day window alone on Base, no other filter | 7.9 | 6.3-8.3 | 20 (more) | external_payments_feed, external_redemptions_time, rail_settlements_time, record_entries_counterparty, vault_payments_payee |

No plan has a sequential scan. Where several indexes could serve an arm, the planner chose among them. One example:
a busy one-day window reads the `*_feed` index backward and stops at 21 rows.
