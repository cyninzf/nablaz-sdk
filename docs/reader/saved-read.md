## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

# Saved read v0 (S261, design v3.2 p.13, the download contract)

A saved read freezes one read, so the PDF, the CSV and the JSON of a receipt or a statement render from the same facts:
a support agent's refunds for November, a shopping agent's orders, a coding agent's merges, or a payment on a chain.
Code: `packages/reader/src/api/saved-read.ts`; routes in `src/api/index.ts`; tests `test/unit/saved-read.test.ts`.
Off unless `NABLAZ_SAVED_READ=on`; storage is `migrations/s261-0001-saved-reads.sql` (not run).

## Where it is on, and what it may write

- **Its own write connection** (`src/api/saved-read-store.ts`). The reader's own pool is read-only and stays so. A save
  goes through a second, small pool (three connections, 5 s limits) whose connection string is
  `NABLAZ_SAVED_READ_DATABASE_URL`. Its role, `nablaz_saved_reads_writer`, may add a row to `public.nablaz_saved_reads`
  and read it, and nothing else. The migration creates it without a password. Before each save, in the same transaction,
  the reader asks Postgres what the role may do; a role that may do more is refused (503) and nothing is written. The
  first save or opening makes the connection; with saved reads off, none is ever made.
- **Opened over the same connection.** With that setting, `GET /saved-read/<id>` reads there too, so the copies are in the
  database the setting names, whichever database the reader indexes into. When the storage does not answer, the route
  says so (503); it never says that a copy does not exist (404) without having read the table.
- **One entry, one network.** Saving an entry reads the network its action id names, and no other. A statement reads
  every network of its subject.
- **On in one app.** On a hosted machine, saving is on only in the app the setting names: `NABLAZ_SAVED_READ_APP` must
  equal the app name the host gives the machine (`FLY_APP_NAME`). In any other app both routes answer 503.

## The calls

- `POST /saved-read` `{subject, kind: "entry" | "statement", entry?, from?, to?}` → 201 `{id, url: "https://nablaz.io/r/<id>"}`.
  `from`/`to`: UTC instants (`YYYY-MM-DDTHH:MM:SSZ`), `to` exclusive; neither given: the previous whole calendar month,
  UTC, before the read time. `entry` (kind entry only): an action id as a statement lists it,
  `a:<chainId>:<tx>:<logIndex>:<source>`.
- Limits (S261): per client IP, 10 POSTs a minute and 100 a day (429 `{"error": <plain line>}`, `retry-after`);
  a body of at most 4,096 bytes (413); a period of at most 366 days (400: a longer one is refused whole, never cut). The
  reader listens on loopback, so the IP is the one the front sets in `x-nablaz-client-ip`; a request without it shares
  one bucket.
- Our own site saves for its visitors, all from one address, so it is known by a key. The front (`packages/mcp/src/site-key.ts`)
  reads `x-nablaz-site-key` on these two routes only and compares its SHA-256, in constant time, with the one or two in
  `NABLAZ_SAVED_READ_SITE_KEY_SHA256` (two for the time a key is changed). The key is not logged and not passed on. With a
  wrong key or none, everything is as if the header were not sent. `x-nablaz-caller` grants nothing.

  | With the right key | Value |
  |---|---|
  | `x-nablaz-visitor` | 64 lowercase hex characters, a keyed hash the site makes. A save without it, or any call with a malformed one, is 400 |
  | One visitor | the limits of one address: the front's requests a minute, 10 saves a minute, 100 a day, 20,000,000 new bytes a day |
  | The whole site | 60 saves a minute and 2,000 a day (429, `retry-after`), and 600 requests a minute at the front |

  The site's ceiling is counted last, so a refused request uses none of it. A payment's copy is about 15,000 bytes, so
  2,000 are about 30 MB; the day's total below holds whatever they are. Counts are in the reader's memory: a
  restart starts them again, but not the bytes.
- Limits on what is saved, over all callers but for one address's share. Each is a refusal with a plain line; nothing is queued, stored in part or cut to fit.

  | Limit | Value | Over it |
  |---|---|---|
  | Saves at once | 2 | 429, `retry-after: 10` |
  | Facts in the record a save reads (all its networks, any date) | 10,000, or a count that takes over 3 s | 413, before the record is loaded |
  | One document | 10,000,000 bytes | 413 |
  | New documents a UTC day from one address | 20,000,000 bytes | 429, `retry-after` to 00:00 UTC |
  | New documents a UTC day | 200,000,000 bytes | 429, `retry-after` to 00:00 UTC, and one alert to Sentry that day |

  The day's bytes are summed from the table itself, by the index on `created_at`, in the save's own transaction, under a
  lock and before the write: a restart forgets nothing, and two saves cannot both take the last of it. One address's share
  is counted in the same statement, by the row's `caller`: a hash of the address and the UTC day, keyed with the write
  connection string, so the address is not stored and two days are not linked. The hash is never served. An IPv6 address
  counts as its /64 network. A request without `x-nablaz-client-ip` shares one bucket here too. Changing the write
  role's password starts the day's shares again, not the day's total. Saving a document
  that is already there adds no bytes. The alert is a warning fingerprinted `saved-reads-day-full`; its id is made from
  the day, so one sent again after a restart is the same event. It names the day and the limit, never a subject or a caller.
- Measured on Dec 26 2026, a statement of a full year: an account with 6 actions, 41,849 bytes; one with 36, 83,114; one
  with 3,238, 10,084,651; one with 6,039, 33,487,926. A month of 2,501 closed tickets by one writer (the test's own) is
  8,298,079. So the largest document holds about 3,000 actions, and a busier subject asks for a shorter period. At the
  daily total every day, 30 days add at most 6 GB of documents; the measured ones took a tenth to a quarter of their size
  on disk, since Postgres compresses them.
- Rows are kept for ever: their count and size (`pg_total_relation_size`) are read hourly, served on
  `/metrics/reader` (`nablaz_saved_reads_rows`, `nablaz_saved_reads_bytes`) and sent to Sentry once a UTC day as an info
  event fingerprinted `saved-reads-storage`, on the reader's existing envelope path (`SENTRY_DSN`; no new secret).
- `GET /saved-read/<id>` → the frozen document's bytes: RFC 8785 (JCS) canonical JSON. `id` is their SHA-256, lowercase
  hex, so `curl -s …/saved-read/<id> | sha256sum` prints the id. Rows are never updated or deleted (a trigger refuses both).

## Moving to another reader, and turning it off

The id is the SHA-256 of the bytes and the address holds nothing else, so a copy opens under the same address from any
reader that reads the table it is in.

1. **Another reader takes over.** Give it the same `NABLAZ_SAVED_READ_DATABASE_URL`. Both then save to and open from one
   table, before, during and after the change of address. Nothing is copied.
2. **The database with the table is to be removed.** Run the migration on the new database, then
   `scripts/carry-saved-reads.ts`; point the reader at the new database; run the script once more. It adds the rows the new
   table lacks, each as it was, checks every copy against its id on both sides, changes nothing and prints counts.

Turning it off needs no restart: `revoke insert on public.nablaz_saved_reads from nablaz_saved_reads_writer` stops saving
and copies still open; `revoke select` stops opening too. The migration run again gives both back. The setting
`NABLAZ_SAVED_READ` turns the routes off, with a restart.

## What is frozen

Built from the reader's own answers: per network, the full `GET /read/:chainId/:subject` (no limit, so no cap), taken
dated so the checkpoint block and its time come from one `/status` read. Frozen: the subject; the UTC bounds; the read
time; per network its checkpoint (block, time) and coverage; per off-chain writer (an entry placed by the door,
`nablaz.write/1`, on NablaRecordV3) its last indexed entry; each action's stable id, event time, source reference
(the log, and a record entry's (record, subject, seq)), the permission it cites, and GET /read's fact unchanged; the
answer kind; and, for a NablaZ grant, GET /read's exposure block for it (#82) exactly as served. In that block a payment
recorded twice, as PAY_AUTHORIZED when it is set aside and as PAY when it is made, counts once in `used` when the PAY
cites the PAY_AUTHORIZED, and both entries are named (`alsoRecordedAs`); with no citation both count. Money set aside in a grant's vault that went
back to the account is taken off `used` when the VAULT_SWEPT entry names the grant, also after the grant's end, and that
entry is cited (`returned`). When it can't be matched, `used` is "not determinable" with the reason and no figure: the
entry names no grant or another one, more came back than was set aside, it may be of another period, or our sum then
differs from the contract's own count. Per network, the
subject's `signers` (a key or set id) and `authorityEpoch` (an address), as GET /read served them: who could act, under
what authority, at the read's checkpoint. And `ownSubject`, the label NablaZ states about an account it operates.

**Entry read.** `period: null`, `complete: null`, `completeNote: "no period: an entry read"`.

**Not saved (v0).** `selfDealing` and `cShare`.

## Rules (p.13)

- **What ended a permission** (`endedBy`). Beside `setBy`, each permission carries what ended it, up to the checkpoint and
  also after the period (`afterPeriod: true`): always a list, empty when nothing did, each item in the form of `setBy`. For a
  grant: the account's own GRANT_REVOKED entry that names it, and the KILL_SWITCH entry of a stop that is in force. The
  account writes KILL_SWITCH for lifting a stop too, so a stop that was lifted is not listed as an end. For a spend permission: its
  revocation. An off-chain policy and a delegation have no fact that ends them in the record, so the list is empty and
  `endedByNote` says why. A permission that ends later is not in a copy already made. A copy made before this field has
  none, and stays as it is.
- **Grouping.** Each action under the permission it cites, read off its own fact by id: a NablaZ account's GRANT_SET,
  GRANT_REVOKED, PAY, PAY_AUTHORIZED or VAULT_SWEPT entry, the grant id in writerAuth (#82's rule); any other record entry, an
  off-chain writer's included, its policyHash and policyVersion. Where a grant-citing entry also carries a policy hash,
  the action's line carries both: the grant as its permission, the policy hash as `alsoCites`, labelled (the group names
  the grant only). GET /read's `?permission=` still pages record entries by policy hash; accepting the grant id there
  is a separate follow-up PR; a vault payment, its grant id from logs; a spend
  permission, delegation, their events and payments, the permissionId (a payment whose fact says the link is not proven
  cites none); a redemption, its delegationHash. The permission's own setting fact is kept with its group even when
  set before the period (`beforePeriod`). An action citing none keeps its line in a last group, "not determinable".
  Nothing is attached by time, amount or nearness.
- **Event time.** A record entry: the writer's stated time (V3 occurredAt) when it states one, else its recording time,
  labelled `fallback: true`. A log that is the action itself (a payment, a permission, a redemption): its block time.
  Ties: network, block, log, source.
- **Completeness.** A network whose checkpoint is before the period's end, or that could not be read, is named in
  `incomplete` with its gap; `complete` is then false. An off-chain writer's coverage is its network's, by recording
  time, and its `basis` says, in order: "Entries still waiting at the door are not included; this source is complete up
  to its last recorded entry <id>, <time>." (the reader never reads the door's queue); on a statement, "An entry recorded
  later about an event inside this period cannot be ruled out." (no time-lock); and why its coverage is its network's.
  On-chain sources keep checkpoint-based completeness. An empty complete period holds zero actions.
- **No caps.** Every action in the period; `counts.actions` = `counts.ids`, tested at 2,501.
