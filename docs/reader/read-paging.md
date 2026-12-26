## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

# GET /read at any size: totals, pages, timestampUtc (S256)

> S256 · Dec 17 2026 · SE. Code: `packages/reader/src/api/read-page.ts`, `src/api/index.ts`, `src/api/tx.ts`,
> `src/api/utc.ts`; the front and the MCP tool: `packages/mcp/src/http.ts`, `src/server.ts`. Tests:
> `packages/reader/test/unit/read-page.test.ts`, `packages/mcp/test/unit/read-paging.test.ts`. All of it is outside
> Ponder's build id (`src/api/**`, tests, the front): the id stays `a4cc8900d3` and nothing reindexes.

## Why

A subject's read was one answer holding every fact. The busiest subjects today are payment-heavy (Dec 17,
read.nablaz.io: `GET /read/8453/0x3b71…2f35` served 3,210 facts, `GET /read/8453/tx/0xe6d9…79da` 203). The busiest
tomorrow are off-chain writers: a support-agent business writing one statement per closed ticket, a shopping agent one
per order, a coding agent one per merged change. Each of those subjects is thousands of facts with no token and no
amount. A site, or an agent's context, cannot take such an answer whole. Each needs the summary first, then the
facts a page at a time.

## What every answer now carries

1. **`totals`**, computed in SQL (one statement, `GROUPING SETS`; no fact is built for it). The shape stands without
   any token: an off-chain writer's totals are its counts by kind, source, permission and counterparty, and an
   empty `byToken`.

   | Field | Meaning |
   |---|---|
   | `facts` | the number of facts the read holds |
   | `byKind` | facts by what they are: `entry` (a record entry), `permission`, `permission_event` (an approval or revocation that is its own fact), `payment` (vault, spend-permission, delegation and EIP-3009 transfers), `redemption`, `credit`, `feedback` |
   | `bySource` | facts by their own `source` string |
   | `permissions`, `byPermission` | facts under each permission, as a fact names it: a spend-permission or delegation hash (the permission, its approvals and revocations, its payments, a delegation's redemptions), a vault payment's grant id, a record entry's policy hash. Each with its payments' sums per token. At most 50 listed, largest first; `permissions` is the full number |
   | `tokens`, `byToken` | payments only, per token, never summed across tokens: `count`, `sum` (the integer in the token's smallest unit) and, for a token on the verified-standard list (native USDC), `decimals`, `symbol` and `amount` as a decimal string. Any other token's decimals are not indexed: `decimals`, `symbol`, `amount` are null. At most 50 listed |
   | `counterparties` | distinct addresses or ids on the other side of the facts: an entry's counterparty (else its writer, when another wrote it), a payment's other party, a permission's other side, a redemption's delegator or delegate, a credit line's lender, a rail transfer's final receiver, a feedback's rater. On the tx door, each fact's other side is taken against its own `subject` |
   | `first`, `last` | the first and last block, with its `timestamp` and `timestampUtc` |

   Sample (a support-agent business's passkey subject on NablaRecordV3, 45 statements, fixture `WRITER`):
   ```json
   "totals": { "facts": 45, "byKind": { "entry": 45 }, "bySource": { "nablaz:record": 45 },
     "permissions": 2, "byPermission": [ { "permissionId": "0x…9011c1", "count": 20, "byToken": [] }, { "permissionId": "0x…9011c2", "count": 20, "byToken": [] } ],
     "tokens": 0, "byToken": [], "counterparties": 10,
     "first": { "block": "533000000", "timestamp": "1797000000", "timestampUtc": "2026-12-11T14:40:00Z" },
     "last": { "block": "533044000", "timestamp": "1797316800", "timestampUtc": "2026-12-15T06:40:00Z" } }
   ```
   The same for the Base subject shaped like the measured one (fixture `BIG`): `facts` 3,210, `byKind` payment 3,160,
   permission 25, redemption 25; `byToken` USDC count 3,160, sum `19240110000`, amount `19240.11`; `counterparties` 3,090.

2. **`timestampUtc` on every fact**: its cited log's block time (`cite.time`, the `block_timestamp` every indexed row
   carries), as `/feed` items carry theirs. A client needs no RPC to date a fact (the site's Polygon dates came from
   polygon-rpc.com, which answers 401). It is added to every fact served by `withUtc`: `/read`, the tx door, the key
   door and `/search`, so a searched fact stays equal to the read's.

## Paging (opt-in)

`?limit=1..200` pages the read; `?cursor=` (opaque, as `/feed`'s) asks for the next page; `?group=permission|date`,
`?permission=<id>` and `?order=oldest|newest` go with `limit`. The same on `/read/:chainId/:address` (an address or a 32-byte key or set id)
and `/read/:chainId/tx/:txHash`.

- **Order.** The read's own: `(block, logIndex)`, a tie broken by the order the full list has always kept (record
  entries, vault payments, permissions, permission events, payments, redemptions, credit lines, rail, feedback). A
  delegation first seen at its redemption cites the same log as that redemption: the permission comes first.
- **`order`.** `oldest` when it is not given, so a caller that sends only `limit` keeps the order above; `newest` is its exact
  reverse. A cursor keeps the order of the page it came from: `order` may be left out beside one, and another order is a 400.
  With `group=permission`, the permissions keep their order and the facts in each are newest first.
- **Facts that arrive between two pages** cause no gap and no repeat, in either order: a cursor is a place in the
  record, not a count of facts to skip. Newest first, they are newer than page one and are not in the walk; oldest
  first, they are at its end. One case is a new fact at a new log: a permission first seen without its terms is cited
  at the later log that gives them, once that log is indexed; the use at its first log is still a fact there.
- **A page.** `{ subject, chainId, asOfBlock, totals, facts, next, groups?, … , notes }`: `totals` first (the whole
  subject's, the same on every page; page one only once the switch below is on), then at most `limit` facts, then `next` (null on the last page). One statement
  finds the page's rows after the cursor; only those rows are read and built into facts, by the same builders as the
  full list, so a page's facts are the full list's, byte for byte.
- **The subject-level blocks** (`selfDealing`, `exposure`, `cShare`, `authorityEpoch`, the per-source "nothing
  indexed" notes) are on the first page (no cursor), equal to the full read's. A later page carries none of them; its
  notes are its own facts' only.
- **`group=permission`** walks permission by permission (each in log order), the facts under no permission last.
  **`group=date`** walks in the read's own order (on one chain block order is time order) and names each UTC day.
  Either way, `groups` lists each group on the page, in page order: `{ by, key, onPage, count, byToken }`, where
  `count` and `byToken` are the whole group's.
- **`permission=<id>`** walks only the facts under that permission (as `byPermission` names it), with its group.
- **Errors (400).** `limit` outside 1..200 or not an integer; a parameter given twice; `cursor`, `group`,
  `permission` or `order` without `limit`; a cursor this read did not issue, or one issued for another `group` or `order`.

## No limit: today's answer

Without `limit` the answer is today's, unchanged, with `totals` added as its last key and `timestampUtc` as each
fact's last key. Every existing consumer (the homepage card, MCP `read_subject` without paging arguments, the
llms.txt example) reads what it read before. `read-page.test.ts` holds it byte for byte: main's own answers (sdk
`47e44682`) to the same four fixtures, captured with the same harness, are pinned by sha256, and the new answer with
the two additions taken out, serialized as the reader serializes, must hash the same.

## A very large record: the first page, which says it is a part

Off unless `NABLAZ_READ_FIRST_PAGE` is exactly `on`; off, every answer is as above. On:

- **A read without `limit` whose record holds more than 10,000 facts is answered with its newest facts** (200 of
  them, newest first), status 200, and `nextPage` goes back in time. So is one whose facts can't be counted within the time limit. A support-agent business with
  a statement per closed ticket reaches this size, as does an address that many permissions name.
- **A record of 10,000 facts or fewer is served whole**, byte for byte as with the switch off, with none of the fields below.
- **Every page starts with these fields**, whether the reader chose to page or `limit` asked for it (after `current` and
  `asOf` on a dated answer):

  | Field | Meaning |
  |---|---|
  | `partial` | `true`: this is not the whole record. The last page says `true` too. `false` only on a first page that holds everything |
  | `partialNote` | the same in words |
  | `total` | how many facts the record holds: on page one only. `null` on a later page, and when it was not computed |
  | `totalNote` | only when `total` is `null`: which of the two |
  | `shown` | how many facts this page holds |
  | `order` | `newest` or `oldest`: which facts come first |
  | `nextPage` | the next page: a path on the host that answered, with this page's limit, order, group and permission; `null` when there is none |

  ```json
  { "partial": true,
    "partialNote": "This is not the whole record: it holds 200 of 10001 facts, newest first. Read on at nextPage, which goes back in time, until it is null.",
    "total": 10001, "shown": 200, "order": "newest", "nextPage": "/read/8453/0x…?limit=200&order=newest&cursor=…", "subject": "0x…", … }
  ```
- **The record is counted once, on page one.** A later page runs no count: `total` and `totals` are `null`, and `totalNote`
  and a note say that page one gives them. (`groups`, when asked for, still gives the whole size of each group on the page.)
- **To read it all**, ask for `nextPage` until it is `null` and put the `facts` end to end: no gap and no duplicate.
- **A page of such a record reads its own rows only.** `cShare` is then `null`, with a note, since it needs every payment.
  A NablaZ account's `exposure` and `selfDealing` are still of its whole record. When the totals were stopped the page is
  served, `totals` is `null`, and no source is said to hold nothing. A page whose own statement is stopped is the marked 503.
- **A saved read is never made from a page**: it is refused as too large (`saved-read.md`).
- **`read_subject`** adds to its first line `ONLY A PART OF THE RECORD`, how much of it, and the `limit` and `cursor` to go on with.
- The tx door is unchanged: one transaction's facts, paged only when `limit` asks.

## Time limits (as GET /search's, S255)

The totals statement, the page's and the groups' run in one transaction on one connection, each under `SET LOCAL
statement_timeout = 3000`.
- A page whose statement is stopped: **503**, marked `x-nablaz-read: timeout`, `{"error": "this read took too long …"}`.
  Never a partial page. The front and `read_subject` give their own copy of those words, never the reader's body.
- A no-limit read whose totals statement is stopped: the facts as before (they were never bounded and are not now),
  `totals: null`, and the note `totals: not computed (…)`.

## The front and MCP

- The front relays `/read` and the tx door **with their query** (it relayed the path only), byte for byte.
- `read_subject` takes `limit`, `cursor`, `group`, `permission` and `order` and passes them in the reader's names; given
  none, it sends no query, as before. With `limit`, an agent gets the whole subject's totals first and then pages.

## Deploying it

API-only: `bid.mjs` gives the same build id before and after (`a4cc8900d3`). On the V3 reader
(`nablaz-reader-v3`, building `a4cc8900d3`), a deploy of a commit carrying this is a code-only restart: the same
schema, no reindex. On `nablaz-reader-next` (build `d34ee21008`), a deploy of any commit after #65 moves its build id
to `a4cc8900d3` and starts a full reindex into a new schema: that is the V3 cutover's job, not this change's, and is
not done here.
