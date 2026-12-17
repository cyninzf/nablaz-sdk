## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

> Committed S256 · Dec 17 2026 · SE, the sdk side of the §R3-8 gate. Answers PE's
> `docs/d20/s256-r3-8-gate-answer.md` (nablaz-protocol draft #395, head `8deb951b`), §4 items 1–6. Read-only for the
> chain and Fly: tests run in the Codespace, HTTPS GETs only. Items 4–6 are forms, filled at the switch and after the
> first write.

# §R3-8 gate, sdk side: the commit, the tests, the P5 answer for V3

**Why it matters to an outside business.** A support-agent company that writes "ticket closed" about its own agent,
or a shopping-agent platform that writes "order placed" about its customer under consent, must read its entry back as
a statement by its writer, its evidence stated and not checked: never as something the record enforced. Money or a
chain is one case of what an entry can be about; the label rule below is the same for all of them.

## 1. The commit and its build id

- **Commit to deploy for the cutover:** sdk `main` **`47e44682dd272f069926782f94e36819ce23a6a8`** (#65 squash-merged).
- `node scripts/bid.mjs 47e4468` (packages/reader; RPC variables set to placeholders, `DATABASE_URL` unset):
  `files 15 schema d94a52e390d6 indexing 78a49b0b497d buildId a4cc8900d3`.
- Pin at that commit: `packages/reader/test/unit/build-id.test.ts:69` `const PINNED = "a4cc8900d3";` — equal.
- If #74 and/or #75 merge before the cut, the deploy commit is that merge. Both change only `src/api/**`, scripts,
  tests and docs: `bid.mjs` gives `a4cc8900d3` at `7ab9f74` (#74) and at `81b6019` (#75). The label files
  (`src/api/read.ts`, `src/labels.ts`, `src/api/nabla-label.ts`) are byte-identical at `eadf2e5` (#65's pre-squash
  head), `47e4468`, `7ab9f74` and `81b6019` (`git diff --stat` empty), so §3 holds at any of them. Re-run §2 at the
  merge commit before the deploy.
- **Not known from here:** which commit V3 runs today (the runbook's Executed table stops at F1). The founder reads it
  (`fly releases -a nablaz-reader-v3 --image`) and `_ponder_meta` `build_id` must read `a4cc8900d3`.

## 2. Tests at that commit (2026-12-17, Codespace, Node 22.16.0)

At `47e4468` (detached worktree), 12:49:44Z–12:49:56Z:

- `test/unit/record-v3.test.ts`: **51 passed, 0 failed.**
- `test/fork/record-v3.fork.test.ts` (anvil fork of Arbitrum One at 532,136,327; no mainnet transaction): **20 passed,
  0 failed.**

PE's sixteen, by line at `47e4468`, each ✓:

| Line | Test |
|---|---|
| unit :104 | every captured V3 log decodes under the reader's ABI, strict |
| unit :112 | RecordEntryV3's topic0 is the contract's, and differs from RecordEntry's (v1, V2) |
| unit :119 | 18 data words; digestAlg decodes signed (-16 = SHA-256, word 11 sign-extended) |
| unit :129 | V3 fields are null on a V2 row and present on every V3 row |
| unit :141 | an address subject has one topic1 on V2 and V3, and is stored as its 20-byte address on both |
| unit :158 | /read path values: an address, a padded address (= the address) or a 32-byte id; anything else refused |
| unit :187 | seq is per emitter: the address's V2 seq 0 and V3 seq 0 are different entries |
| unit :274 | a V3 self-write is (f), even for a subject that has a NablaZ label: no grounded label from V3 |
| unit :280 | a passkey subject's own signed write is (f), written by its 32-byte id |
| unit :286 | a consented writer's entry is (e), writer named |
| unit :293 | evidence is stated, never verified; presence does not move the label |
| unit :303 | occurredAt is shown as claimed beside the anchor time, flagged when after it |
| unit :481 | every event the reader decodes has the compiled contract's topic0 |
| unit :558 | both emitters' facts are in one read, each naming its own emitter |
| fork :236 | H has exactly two record facts, one from V2 and one from V3, each naming its emitter |
| fork :257 | both are H's self-statements (f): no grounded label from V3, none from a non-account on V2 |

Also green at `81b6019` (#75's head), 12:52:45Z–12:52:57Z: `record-v3.test.ts` + `build-id.test.ts` 52 passed,
`record-v3.fork.test.ts` 20 passed. Whole suites at `81b6019`: reader 756 passed + 1 skipped, mcp 105, sdk 102.

## 3. P5's answer for V3 (C2-a), at `47e4468`

The label of every record entry is set in one place, `recordFacts`, `packages/reader/src/api/read.ts:304-331`:

- `read.ts:307` `const v3 = isV3Row(r);` (`read.ts:247`: a row is V3 when its evidence fields are present.)
- `read.ts:308` `const nabla = self && nablaFor !== null && !v3 && !r.authorityIgnored ? labelAt(nablaFor, r) : null;`
  — a NablaZ label (where `(a) within mandate by construction` lives, `labels.ts:25`) is looked up only for a row
  that is **not** V3.
- `read.ts:310-315`: grounded → that label; else self (writer = subject) → `selfStatementLabel(writer)`, shape `f`;
  else → `attestationLabel(writer)`, shape `e`.
- `(f)`: `packages/reader/src/api/nabla-label.ts:11-13` → `labels.ts:24`
  `f: (writer) => \`(f) self-statement — written by ${writer} about itself\``.
- `(e)`: `labels.ts:159-161` `attestationLabel` → `\`${LABEL.e}: ${writer}\``, `LABEL.e` = `labels.ts:22`
  `"(e) third-party attestation, writer named"`.

| Case | Writer, subject | Label served | Code path |
|---|---|---|---|
| Q1 self-write by an outside subject (EOA, Safe or passkey) | writer = subject | `(f) self-statement — written by <writer> about itself`, shape `f` | `read.ts:308` (`!v3` false → no NablaZ label), `:313-314`; `labels.ts:24` |
| Q2 self-write by a NablaZ account's address | writer = subject | the same `(f)`; **never `(a)`** | `read.ts:308`: `!v3` keeps the account's NablaZ label away from every V3 row, account or not; `:313-314`; test :274 |
| Q3 consented third-party write | writer ≠ subject | `(e) third-party attestation, writer named: <writer>`, shape `e` | `read.ts:315`; `labels.ts:22`, `:159-161`; test :286 |

**In words.** No V3 entry ever gets `(a) within mandate by construction`, nor any other grounded or NablaZ label: the
only labels a V3 entry can carry are `(f)` (written about itself) and `(e)` (written by someone else, named). The
key or set door calls `recordFacts(records, null, …)` (`src/api/index.ts:684`), so it cannot even look one up.
Evidence never changes the label: `v3Terms` (`read.ts:265-287`) puts `"evidence stated, not checked"` or
`"no evidence stated"` (`read.ts:250-251`) into `terms` only. The label reads two things: writer vs subject, and whether
the row is V3 at all (`isV3Row`, `read.ts:247`: the evidence-digest field is non-null, which every V3 row is — zero when
no evidence is stated, test :129). Whether evidence is stated, and what it says, never reaches the label (test :293). The same holds on `/search` (`search.ts:329` passes through
`recordFacts`) and the tx door (`tx.ts:155`).

## 4. At the switch: step 8 checks and step 9 read-backs (to be recorded, UTC)

| Check | Command or read | Expected | UTC | Result |
|---|---|---|---|---|
| G1 | `node docs/measurements/s244-soak.mjs https://nablaz-reader-v3.fly.dev/ready <dir>` | `PASS 60 min of 200s` | | |
| G2 | `FLY_API_TOKEN="$FLY_API_TOKEN_V3" node docs/measurements/s244-per-block-window.mjs nablaz-reader-v3 <log>` inside G1 | busy ms per block < 97 | | |
| K5, K6 | as `record-v3-reindex.md` | equal to PE's C1-a values | | |
| V3 note | `/read/42161/<address with nothing on V3>` on V3 | `NablaRecordV3 0xCB8f…7fF8 entries about this address: nothing indexed (blocks 531718896..<asOfBlock>)`, no deployment qualifier | | |
| Test account | the post-incident rider's read, on V3 | equals its baseline | | |
| T4.0 | `certs add read.nablaz.io -a nablaz-reader-v3` | `Issued` before any flip | | |
| T4.1 | `_acme-challenge.read` CNAME, read back | as set | | |
| T4.3 | before: `/.well-known/agent-registration.json` byte-identical on both hosts; THE CUT: CNAME `read` → `nablaz-reader-v3.fly.dev` | CNAME read back; A/AAAA = V3's `flyctl ips list`; `/ready` 200; `/count` 200; a `/read` with `x-nablaz-caller: fixture` in V3's log | | |
| T4.4 | `s244-soak.mjs https://read.nablaz.io/ready` | PASS; Sentry 10912822 green | | |

## 5. A 32-byte subject on read.nablaz.io after the switch

- **Before (recorded):** 2026-12-17T12:52:45Z, `GET https://read.nablaz.io/read/42161/0x1111111111111111111111111111111111111111111111111111111111111111`
  → `{"error":"not an address"}` (served by `nablaz-reader-next`).
- **After the cut, expected:** HTTP 200, `subjectForm: "key-or-set"`, `facts: []`, `signers: null` with a
  `signers: …` note, and the note `NablaRecordV3 0xCB8f…7fF8 entries about this id: nothing indexed (blocks
  531718896..<asOfBlock>)` (`src/api/index.ts:669-689`). Anything carrying `not an address` is a STOP.
- Same probe, recorded after T4.3: UTC ____ result ____.

## 6. The first real V3 entry (after the first write; it cannot gate the write)

`/read/42161/<its subject>`: the fact names emitter `NablaRecordV3` `0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8`; its
label is §3's for its case; `terms.evidence` is `evidence stated, not checked` if it carries a digest; its `cite`
(block, tx, logIndex) equals the chain's log; `timestampUtc` is its block time (after #75). Recorded: UTC ____ body ____.
