## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

# Saved read v0 (S261, design v3.2 p.13, the download contract)

A saved read freezes one read, so the PDF, the CSV and the JSON of a receipt or a statement render from the same facts:
a support agent's refunds for November, a shopping agent's orders, a coding agent's merges, or a payment on a chain.
Code: `packages/reader/src/api/saved-read.ts`; routes in `src/api/index.ts`; tests `test/unit/saved-read.test.ts`.
Off unless `NABLAZ_SAVED_READ=on`; storage is `migrations/s261-0001-saved-reads.sql` (not run).

## The calls

- `POST /saved-read` `{subject, kind: "entry" | "statement", entry?, from?, to?}` → 201 `{id, url: "https://nablaz.io/r/<id>"}`.
  `from`/`to`: UTC instants (`YYYY-MM-DDTHH:MM:SSZ`), `to` exclusive; neither given: the previous whole calendar month,
  UTC, before the read time. `entry` (kind entry only): an action id as a statement lists it,
  `a:<chainId>:<tx>:<logIndex>:<source>`.
- `GET /saved-read/<id>` → the frozen document's bytes: RFC 8785 (JCS) canonical JSON. `id` is their SHA-256, lowercase
  hex, so `curl -s …/saved-read/<id> | sha256sum` prints the id. Rows are never updated or deleted (a trigger refuses both).

## What is frozen

Built from the reader's own answers: per network, the full `GET /read/:chainId/:subject` (no limit, so no cap), taken
dated so the checkpoint block and its time come from one `/status` read. Frozen: the subject; the UTC bounds; the read
time; per network its checkpoint (block, time) and coverage; per off-chain writer (an entry placed by the door,
`nablaz.write/1`, on NablaRecordV3) its last indexed entry; each action's stable id, event time, source reference
(the log, and a record entry's (record, subject, seq)), the permission it cites, and GET /read's fact unchanged; the
answer kind; and, for a NablaZ grant, GET /read's exposure block for it (#82) exactly as served.

## Rules (p.13)

- **Grouping.** Each action under the permission it cites, read off its own fact by id: a NablaZ account's GRANT_SET,
  GRANT_REVOKED, PAY or PAY_AUTHORIZED entry, the grant id in writerAuth (#82's rule); any other record entry, an
  off-chain writer's included, its policyHash and policyVersion; a vault payment, its grant id from logs; a spend
  permission, delegation, their events and payments, the permissionId (a payment whose fact says the link is not proven
  cites none); a redemption, its delegationHash. The permission's own setting fact is kept with its group even when
  set before the period (`beforePeriod`). An action citing none keeps its line in a last group, "not determinable".
  Nothing is attached by time, amount or nearness.
- **Event time.** A record entry: the writer's stated time (V3 occurredAt) when it states one, else its recording time,
  labelled `fallback: true`. A log that is the action itself (a payment, a permission, a redemption): its block time.
  Ties: network, block, log, source.
- **Completeness.** A network whose checkpoint is before the period's end, or that could not be read, is named in
  `incomplete` with its gap; `complete` is then false. An off-chain writer's coverage is its network's, by recording
  time. An empty complete period holds zero actions.
- **No caps.** Every action in the period; `counts.actions` = `counts.ids`, tested at 2,501.
