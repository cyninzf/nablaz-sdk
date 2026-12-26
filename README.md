# nablaz-sdk

NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.

This repository is the open-source reader. It shows what an agent did and under which permission, with every fact next to the command that reproduces it.

Today it reads public chain data: permissions and payments from Coinbase Spend Permissions and MetaMask Delegation, and entries on the NablaZ Record. Coming: entries for work that never touches a blockchain, written by the business that ran the agent and approved by its owner, such as a merged pull request, a refund or a booking.

It holds no keys, needs no account or API key, and runs anywhere you have an RPC endpoint.

## What it reads

Five chains are enabled in `packages/reader/src/chains.ts` (main at dcef4de, 2026-11-30): Arbitrum One (42161),
Base (8453), Polygon PoS (137), OP Mainnet (10) and Linea (59144). The NablaZ contracts are on Arbitrum One only
(R-S189-1). Arbitrum One and Base carry every third-party source below; OP Mainnet the `SpendPermissionManager` and
the `DelegationManager`; Polygon and Linea the `DelegationManager` alone (R-S221-8, S230). A `/read` names every
source that is not on its chain.

Third-party sources:

- Coinbase `SpendPermissionManager`: `SpendPermissionApproved`, `SpendPermissionUsed`,
  `SpendPermissionRevoked`.
- MetaMask `DelegationManager` (delegation framework v1.3.0): `RedeemedDelegation`, with every caveat
  decoded. For each redemption the reader reads the transaction receipt and keeps the ERC-20 `Transfer`s
  sent by the delegator. A redemption alone is not a payment; only such a `Transfer` is.
- Agent Credit Lines (`Borrowed`, `Repaid`, `Defaulted`) at a configured lender. No lender is known on
  any enabled chain today, so no lender is registered. The decoder ships with tests, and a read with nothing
  indexed says "nothing indexed" with its block range.
- ERC-8004: `NewFeedback` from the "Reputation Registry" (who rated which agentId, and where; never the
  feedback's value, decimals, tags, endpoint or URIs), and the agentWallet and owner histories from the
  Identity Registry's `MetadataSet` and ERC-721 `Transfer`. Addresses from `src/generated/erc8004.json` (vendor commit pinned there).

NablaZ sources, where deployed:

- `RecordEntry` from `NablaRecord` and `NablaRecordV2` (G1; V3_2 accounts write to V2), every field, merged per
  subject and told apart by `emitter`; `ConsentRegistered` / `ConsentRevoked` from `NablaRecordV2`.
- `NablaRecordV3` (Arbitrum One only), a second emitter beside V2, not its successor: `RecordEntryV3` into the same
  `record_entries` rows (its own decoder; `bytes32` subjects; the evidence fields below), `SubjectGenesis` and
  `SignerSetChanged` (who a key or set subject is), `AuthorityEpochAdvanced`, `VerifierAdded`, and its own
  `ConsentRegistered` / `ConsentRevoked`. The address is the CREATE2 address of nablaz-protocol `b537f8b`'s record
  (`0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8`), indexed from block 531,718,896, before any deployment can exist there.
  Whether it is deployed at a read's block is read from the chain (its runtime code hash), and a V3 coverage note says
  so when it is not. See "Record V3" below.
- `AccountCreated` from `NablaAccountFactoryPermanent` and `AccountRegistryV6`, to discover accounts.
- ERC-1967 `Upgraded` on every discovered account proxy.
- USDC `AuthorizationUsed` and `Transfer` where the authorizer or sender is a grantee vault. Vaults are
  discovered from logs alone: the `PAY_AUTHORIZED` entry names the vault, and the funding `Transfer` in the
  same transaction confirms it.

## What it writes

| Table | One row per |
|---|---|
| `record_entries` | `RecordEntry` or `RecordEntryV3`, raw; `emitter` names the record contract. V3 rows add `occurredAt`, `digestAlg`, `evidenceDigest`, `citesRecord`, `citesSubject`, `citesSeq` (null on v1 and V2 rows) |
| `obligation_pairs` | `OBLIGATION_OPENED` / `REPAY` / `OBLIGATION_CLOSED` entry, grouped by `obligationRef` within one record (`emitter`) |
| `consent_events` | `ConsentRegistered` / `ConsentRevoked` from `NablaRecordV2` or `NablaRecordV3`, told apart by `emitter` (a consent is honoured only by the record that registered it) |
| `subject_signers` | `NablaRecordV3` `SubjectGenesis` (once per key or set subject, with whether its preimage hashes to the id) and each `SignerSetChanged` |
| `authority_epochs` | `NablaRecordV3` `AuthorityEpochAdvanced`: an address subject advanced its own authority epoch |
| `record_verifiers` | `NablaRecordV3` `VerifierAdded`: the append-only verifier list |
| `record_handoffs` | a v1/V2 `IMPLEMENTATION_CHANGED` naming an implementation whose `RECORD()` is V3: that account's authority entries continue on V3. The hand-off is one-way: a return from V3 to V2 is not supported, and a later v1/V2 authority entry is kept but never counted (`authority` on its fact says so) |
| `record_verifier_proposals` | `NablaRecordV3` `VerifierProposed` (with its `eta`) and `VerifierCancelled` |
| `signer_members` | one member of a `subject_signers` row, with its `signerId` and, for a P-256/WebAuthn key, its `webPublicKeyId` (indexed: a passkey's subjects can be found from it) |
| `vault_payments` | settlement: a vault's `AuthorizationUsed` paired with its `Transfer`, and the grant and envelope it drew against |
| `implementation_history` | `Upgraded` log or `IMPLEMENTATION_CHANGED` entry, per account |
| `counterparties` | distinct (subject, counterparty) pair, with first evidence and counts |
| `accounts`, `grants`, `vaults`, `vault_fundings` | discovery and pairing state the tables above are built from |
| `factory_accounts` | account created on the permanent factory, with the owner from the factory's own event |
| `external_permissions` | spend permission or redeemed delegation, with its shape, label and decoded terms |
| `external_payments` | `SpendPermissionUsed`, or an ERC-20 `Transfer` from the delegator in a redemption's transaction |
| `external_redemptions` | `RedeemedDelegation`, whether or not it moved value |
| `credit_line_events` | `Borrowed` / `Repaid` / `Defaulted` at a configured lender |
| `feedbacks` | ERC-8004 `NewFeedback`: agentId, rater, feedback index; no value, tags or URIs |
| `agent_wallets` | ERC-8004 `MetadataSet` for the agentWallet key: agentId and wallet (null when cleared) |
| `agent_owners` | ERC-8004 identity `Transfer` (ERC-721): agentId and new owner |

Rows hold facts and counts. The reader states facts and passes no judgement on any subject.

In `vault_payments`, the party that submitted the settlement transaction (`tx.from`) is recorded as
`submitter`. It is never treated as the counterparty; the counterparty is the `Transfer` recipient.

A settlement writes no `NablaRecord` entry. A payment's record is two parts, paired by the reader: the
`PAY_AUTHORIZED` entry the account wrote when it reserved funds into the grantee vault (the reservation,
in `record_entries`), and USDC's own `AuthorizationUsed` and `Transfer` events (the settlement, one
`vault_payments` row). A citation of a payment cites both: the `PAY_AUTHORIZED` log (block, transaction
hash, log index) and the USDC settlement transaction and its block.

## Record V3

`NablaRecordV3` (nablaz-protocol `docs/architecture/record-v3.md` §7, R1 to R10) records any signer: an address, an
ERC-7913 key (a passkey), or a threshold set of these. What `GET /read` carries for it:

- **Which record wrote each entry.** Every record fact names its `emitter` in `terms`. An address's V2 and V3 entries
  come back in one read, ordered by block and log index. `seq` is counted per record, so V2's seq 0 and V3's seq 0
  are two different entries. An entry's identity is `(emitter, subject, seq)`.
- **Coverage per record.** `notes` names each record source that holds nothing about the subject, each over its own
  range. An address with entries on V2 or V3 is never reported as having nothing on the record because v1 has none.
- **Key and set subjects.** `GET /read/<chainId>/<id>` takes a 20-byte address, its 32-byte left-padded form (the same
  rows), or a 32-byte key or set id. A key subject's id is `keccak256(verifier ‖ key)`; a set's is
  `keccak256(abi.encode(SET_DOMAIN, threshold, members))`. For an id the body has `subjectForm: "key-or-set"` and
  `signers`: the genesis set, each change in order, the current set, and `authorityEpoch` (the number of set
  changes). A subject whose genesis preimage does not hash to its id is not displayed.
- **`authorityEpoch`** (address subjects): present only when the address advanced its epoch on V3. `epoch`, each
  advance with its citation, and `meaning`: signatures the address gave and never submitted stop working; nothing on
  the record changed. No epoch is stated from an absence.
- **Evidence.** A V3 entry's `terms.evidence` is `no evidence stated`, or `evidence stated, not checked` with
  `digestAlg` and `evidenceDigest`. The reader holds no evidence octets and never says "verified". `occurredAt` is the
  writer's claim, shown beside the anchor `time` and flagged when it is later.
- **Cites.** A cite into V2 or V3 was existence-checked by the record when it was written; the reader resolves it to
  the cited entry on the same chain. A cite into any other contract is an unresolved pointer, not checked.
- **`writerAuthNote`.** On a V3 entry whose `writerAuth` is the `OPENER_CLOSE` marker: the record's own close functions
  emit it, no consent can carry that id (the record refuses one, `RESERVED_CONSENT_ID`), and a direct writer may also
  choose it, so it says nothing about which path the entry took.
- **Labels.** A V3 entry is (f) when its writer is its subject and (e) otherwise, naming the writer. Evidence and cites
  never move a label, and no V3 entry carries a NablaZ account label (record-v3.md R6).

## Citation rule

The logs are the ground truth; this reader is a convenience over them. Every row carries the chain id,
block number, transaction hash and log index of its evidence, plus a `cast logs` command and the
equivalent raw `eth_getLogs` request that return that log from any RPC. A row you cannot reproduce from
its command is a bug.

One field is a state read, not a log: the envelope expiry in `vault_payments`. It is labelled
"state read — needs archive RPC". The reader calls `envelopeOf(account, granteeKey, token)` on the
account's mandate at block N−1 and at the settlement block N, and stores both calls as `cast call --block`
commands. If the two reads agree, the value is stored. If they differ, the envelope changed within block
N, and the field is stored as "not determinable" with both reads cited. On 2026-10-23, the same
historical `eth_call` at 50,000 blocks below head answered 6 of 10 times through
`https://arb1.arbitrum.io/rpc`, and the other 4 returned "historical state … is not available", so a
public endpoint cannot be relied on for this field. Everything else rebuilds from logs on any RPC.

## Read

`GET /read/:chainId/:address` returns every indexed fact about an address. No key is needed: the endpoint
is a read over public logs. An answer that starts with `"partial": true` is one page, never the whole record: `total`
says, on page one, how many facts there are, `order` which come first, and `nextPage` where to read on (`docs/reader/read-paging.md`).

`GET /feed` returns the most recent indexed facts across every enabled chain, newest first: payments (the authorization and the settlement, both cited), grants and account openings (S251: a spend permission is a `grant` only when its `SpendPermissionApproved` is indexed; a spend permission or delegation first seen when used or redeemed is `grant-seen-at-use`, and one first seen by its revocation is `revocation`; `GET /count` counts the same kinds), each with its source, block, log index and time, and no amounts or totals; `?limit` defaults to 100 (at most 500) and `?before` takes the previous page's `nextBefore`. It is off unless `NABLAZ_FEED=on`; off, it answers 503 `{"ready":false}`. History (S233): `?at=<epoch seconds>` or `?at=<chainId>:<block>` serves the window at that position (every item at or before it, newest first, continued by its `nextBefore`); a page whose bound (`before` or `at`) is an hour or more in the past is settled history and carries `cache-control: public, max-age=86400, immutable`; `?include=settledValue` adds, on payment items only, the token's raw settled amount and the one log that carries it. Without these parameters a response is what it was.

```json
{ "subject": "0x…", "chainId": 8453, "asOfBlock": "53160200",
  "facts": [ { "source": "metamask:delegation_payment", "label": "(b) exact execution, once", "shape": "b",
               "terms": { "payer": "0x…", "payee": "0x…", "token": "0x…", "amount": "…" },
               "cite": { "chainId": 8453, "block": "…", "tx": "0x…", "logIndex": 0 },
               "reproduce": "cast receipt 0x… --rpc-url \"$BASE_RPC_URL\" --json | jq …" } ],
  "selfDealing": null, "exposure": null,
  "cShare": { "chainId": 8453, "asOfBlock": "53160200",
              "byToken": { "0x…": { "count": { "c": 0, "total": 1 }, "value": { "c": "0", "total": "…" } } } },
  "notes": [ "no Agent Credit Lines lender registered on this chain",
             "SpendPermissionManager permissions and spends for this address: nothing indexed (blocks 53160000..53160200)" ] }
```

- **facts**: one per record entry, vault payment, spend permission, delegation, payment, redemption and
  credit-line event. Each names its source and carries a permission label, the block, transaction and log
  index, and the one-line command that returns the same log from any RPC.
- **selfDealing** (NablaZ accounts only): distinct counterparties paid, share of value paid to accounts
  under the same controller, share paid to counterparties with no record, and the sentence "A payee
  controlled by the same person under another key cannot be detected from chain data."
- **exposure** (NablaZ accounts only): per grant and token, three separate facts, each cited: **used** (the
  sum of the entries citing the grant, inside a stated window), **status** (active, expired at a UTC time, or
  revoked at a UTC time) and **remaining** (0 once expired or revoked; for a one-time window, cap minus used in
  that single window; for a periodic window, cap minus used in the current period), always with its as-of block
  and time. Plus the vault balance, with the limit that outstanding authorizations are not observable onchain.
  The same three facts fit any permission with a cap, payment or not (for example, merges per day).
- **cShare**: per token, the count and value of this read's payment facts labelled (c), over all of them;
  never summed across tokens.
- **notes**: every source that returned nothing ("nothing indexed (blocks X..Y)", or "indexed up to X;
  source starts at Y" while the indexer is below the source's start), and every fact that is not
  determinable, stated as text.

Every label has one of six shapes:

| Shape | Label | Where it comes from |
|---|---|---|
| (a) | allowance, per period / total / per call / per execution / streamed | Coinbase spend permissions; MetaMask amount enforcers; NablaZ CAM V4 windows ("within mandate by construction" for a canonical NablaZ account) |
| (b) | exact execution, once / N times / count unbounded | MetaMask exact-call enforcers; the count from `LimitedCallsEnforcer` or a single-use enforcer |
| (c) | not determinable | an enforcer in no vendor list, terms that do not decode, a non-canonical NablaZ account |
| (d) | no limit on amount or call | a delegation whose caveats only restrict the call or the redeemer |
| (e) | third-party attestation, writer named | Agent Credit Lines; record entries another writer placed; ERC-8004 feedback, the rater named |
| (f) | self-statement — written by `<writer>` about itself | record entries an address that is not a NablaZ account wrote about itself, the writer named. The label says who wrote the entry, not what the entry claims |

The MetaMask enforcer table is generated from the vendor's `Deployments.md` at a pinned commit
(`scripts/gen-enforcers.ts`, `src/generated/enforcers.json`). A test fails when the vendor's main branch
lists an enforcer the table lacks.

**One-liners are the ground truth.** The reader is a convenience over the logs. Each `reproduce` field is
a `cast` command you can run yourself with an RPC URL in the chain's variable: `$ARB_ONE_RPC_URL`,
`$BASE_RPC_URL`, `$POLYGON_RPC_URL`, `$OPTIMISM_RPC_URL` or `$LINEA_RPC_URL` (`packages/reader/src/oneliners.ts`).

### Feedback grounding

When the subject has been the agentWallet or the owner of an ERC-8004 agentId, every `NewFeedback` about that
agentId becomes an `erc8004:feedback_grounding` fact (R-D2B-2). A feedback is grounded when an ERC-20
Transfer from the rater to the identity's payment address settled before it (by block, then by log index
within a block), whatever the token or route (R-S191-11). The payment address is resolved at the transfer's
block, never later: `getAgentWallet` there, else `ownerOf` there, and the fact says which binding applied
(R-S191-16). A transfer made before the identity existed does not ground ("identity did not exist at the
payment block"). The wallet at the feedback block is reported beside the grounding ("wallet at feedback:
<address>" or "wallet at feedback: cleared") and is never the test (R-S191-12).

Plain transfers are not indexed. At read time the reader calls `eth_getLogs` with topic0 = `Transfer` and
topic1 = the rater, any token address, from the Identity Registry's start block (or the instance's start) to
the feedback block, and states that range in the fact. Candidates are the addresses in the identity's
agentWallet history (`MetadataSet`) and owner history (ERC-721 `Transfer`), each confirmed at the transfer's
block. A settlement from the rater's own grantee vault is a payment from the rater (R-S191-17).
Native-token transfers are not read ("native-token transfers not read", R-S191-18). A transfer that is one of
the reader's payment facts keeps its permission label; any other is labelled (c) with reason "direct
transfer, no permission object". The fact also says whether the rater is the subject, and whether the two
share a controller when both are NablaZ accounts. It carries no value, decimals, tags or URIs, and the
feedback file is not fetched ("feedbackURI not read").

`test/fork/afg.fork.test.ts` runs this grounding on the 816 grounded feedback entries in Agentic Finance
Graph's Base fixture (CC BY 4.0, see NOTICE) and writes the comparison to
`docs/reader/afg-agreement-2026-10-20.csv`. `docs/reader/retroactive-binding-2026-10.md` describes the
remaining disagreements.

## Hosted read

`https://read.nablaz.io` runs the reader and the MCP server below as one instance, on the five enabled chains,
with every source indexed from its deployment block. It is keyless and reads only. At the 2026-11-26 snapshot
(21:53:50Z), its index held 16,505,801 facts, 8,057,797 of them feed items, and had grown by 49,736 facts a day over
the 30 days before (`docs/measurements/s233-record-size.md`). It has two doors:

- `GET https://read.nablaz.io/read/:chainId/:address`: the JSON a local `GET /read` returns.
- `POST https://read.nablaz.io/mcp`: the MCP server's Streamable HTTP transport, with its one tool,
  `read_subject`. For an MCP client that takes a URL: `{ "type": "http", "url": "https://read.nablaz.io/mcp" }`.

Both doors are rate-limited per client IP; a request over the limit gets 429 with a plain-text body. Beside
them, `GET /live` (the process is up) answers with a status code and a short text, and `GET /ready` (the index
has caught up) answers HTTP 200 with an empty body when ready, and 503 with `{"ready":false}` when not. Read on
2026-11-30, it also serves `GET /feed` (above), `GET /read/:chainId/tx/:txHash`, the ERC-8004 registration file at
`/.well-known/agent-registration.json` and `/favicon.ico`. It also serves `GET /count` (S236: the feed-item count, live through a settled cutoff, beside the dated S233 measurement). There is no status or metrics endpoint. Reads are taken at the indexed
block and cite the contracts' own logs and state, so each fact can be checked with its one-liner against an
RPC of your own. The deployment is `fly.toml`, the `Dockerfile` and `scripts/reader-start.sh`;
`docs/runbooks/hosted-read.md` lists the variables it reads, the two health paths and the database backup
schedule.

#### Dated reads (R-S245-1)

The hosted reader never claims to be current when it is not. When an index that was current falls behind the
readiness gate (`GET /ready` turns 503), `GET /read/:chainId/:address`, `GET /feed`, `GET /count` and the MCP tool
may still answer, from the last checkpoint the index settled, and every such answer is dated:

- the body, which is the contract, carries two members first, at the top level: `"current": false` and
  `"asOf": "YYYY-MM-DDTHH:MM:SSZ"`, the time of the checkpoint the answer was read at; the rest of the body is the
  door's usual answer, unchanged;
- `asOf` is computed from the data's own checkpoint, never from the clock: for `/read`, the timestamp of the
  indexed block the read was taken at (`asOfBlock`); for `/feed`, the earliest of the served chains' indexed block
  timestamps; for `/count`, the cutoff the live count was counted through (`live.asOf.cutoffUtc`);
- headers `nablaz-current: false` and `nablaz-as-of: <asOf>` repeat it for clients that read only headers, and
  `cache-control: no-store` keeps any cache from holding it;
- through MCP, the first text part reads `chain <chainId>, as of block <asOfBlock>, NOT CURRENT: indexed as of <asOf>`
  and the second is the dated body.

An answer without `"current": false` is a current one, byte for byte the answer the door gave before. A reader
with nothing settled to date (a fresh deploy still backfilling, an index rebuilding after a restart, or a
`/count` still warming) answers 503 `{"ready":false}` as before. `GET /ready` itself is unchanged: 503
`{"ready":false}` whenever the index is not current. `GET /read/:chainId/tx/:txHash` does not date: it answers
503 `{"ready":false}` until the index is current.

Admission entries for gateways and sandboxes (Bifrost, Kong AI Gateway, LiteLLM, NemoClaw/OpenShell):
[docs/reader/gateway-admission.md](docs/reader/gateway-admission.md).

### Using the hosted reader from Claude

Read NablaZ's open record: agent actions under permission, cited. Evidence, not a verdict.

**Setup.** In Claude, Settings → Connectors → Add custom connector → `https://read.nablaz.io/mcp` → No sign-in
(the server is keyless). The same read is available over plain HTTP:
`GET https://read.nablaz.io/read/{chainId}/{address}`.

**Examples.**

Example 1 — read a subject's record.
Prompt: "Using NablaZ Reader, what's on the record for 0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c on chain 42161?"
What happens: `read_subject` calls `GET /read/42161/<address>` and returns the indexed facts for that account;
every fact carries its own block number and transaction citation, and a payment cites both halves — the
authorization entry and the settlement transaction.

Example 2 — the permission behind each payment.
Prompt: "What permission was each of those payments made under?"
What happens: each payment fact carries a permission label by the shape of its terms (exact execution, allowance,
no limit, not determinable, or third-party attestation) and a source label naming the permission system it came
from.

Example 3 — a subject with nothing on record.
Prompt: "What's on the record for 0x0000000000000000000000000000000000051900 on chain 42161?"
What happens: the reader answers "nothing indexed" together with the block range it has covered — an empty read
states its coverage; it never asserts absence.

**Privacy.** The reader is keyless and holds no user accounts; it serves public onchain data and logs only what
operating the service requires. Full policy: https://nablaz.io/privacy

**Support.** GitHub issues on this repository, or support@nablaz.io.

## Running it locally

Everything below runs on your machine: the reader, the MCP server and the skill. Requires Node 22.12+ and
pnpm. From a clean checkout:

```sh
pnpm install --frozen-lockfile
export READER_ARBITRUM_RPC_URL=...             # Arbitrum One RPC; archive for the envelope and exposure reads
export READER_ARBITRUM_GROUNDING_RPC_URL=...   # Arbitrum One RPC for backfill eth_getLogs and grounding reads
export READER_BASE_RPC_URL=...                 # Base RPC
export READER_BASE_GROUNDING_RPC_URL=...       # Base RPC for backfill eth_getLogs and grounding reads
export READER_POLYGON_RPC_URL=...              # Polygon PoS RPC
export READER_POLYGON_GROUNDING_RPC_URL=...    # Polygon PoS RPC for backfill eth_getLogs and grounding reads
export READER_OPTIMISM_RPC_URL=...             # OP Mainnet RPC
export READER_OPTIMISM_GROUNDING_RPC_URL=...   # OP Mainnet RPC for backfill eth_getLogs and grounding reads
export READER_LINEA_RPC_URL=...                # Linea RPC
export READER_LINEA_GROUNDING_RPC_URL=...      # Linea RPC for backfill eth_getLogs and grounding reads
export PONDER_TELEMETRY_DISABLED=true
export READER_EXTERNAL_FROM=42161:518780000,8453:53160000   # optional; see below
pnpm reader                          # = cd packages/reader && pnpm start --schema reader
```

Each chain takes two RPC URLs, one per role, and both are required; one URL may serve both roles. The
first carries head tracking and the state reads. The second carries every `eth_getLogs` over a block range
(the backfill, and the grounding reads), so it should accept unlimited ranges. Head-tracking calls fall back
to it only when the first URL fails; the grounding reads never use the first.

The reader serves on `localhost:42069`. Once `/ready` answers 200 it has caught up, and reads are taken at
the indexed block:

```sh
curl localhost:42069/ready
curl localhost:42069/read/42161/0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c
```

Tables land in a local PGlite database under `packages/reader/.ponder/`. RPC URLs are read from the
environment only and are never written to the repository. With the `READER_EXTERNAL_FROM` line above, a
first run took about ten minutes to catch up on Arbitrum One and Base, the two chains enabled then (Oct 27 2026).

The third-party sources start at their deployment blocks, which is years of history.
`READER_EXTERNAL_FROM` starts them later, per chain. Facts before that block are then not indexed, and
the notes in each read state the range read. `READER_CHAINS=8453` limits the instance to one chain;
`READER_SOURCES=external` (or `nabla`) to one source group.

### MCP server

`packages/mcp` is an MCP server, on stdio by default, with one tool, `read_subject` (`chainId`, `address`). It calls
`GET /read/:chainId/:address` on the reader and returns the JSON unchanged, after a line naming the chain
and the as-of block. It reads only: there is no write or signing tool, and it holds no key. The reader URL
comes from `--reader-url` or `NABLAZ_READER_URL`, and defaults to `http://localhost:42069`.

```sh
pnpm --silent mcp                    # = cd packages/mcp && pnpm start
```

stdout carries the protocol, so launch it without anything that prints to stdout first (`pnpm` without
`--silent` prints a banner). For an MCP client that launches stdio servers from a JSON config:

```json
{
  "mcpServers": {
    "nablaz-read": {
      "command": "node",
      "args": ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "/path/to/nablaz-sdk/packages/mcp/src/main.ts"],
      "env": { "NABLAZ_READER_URL": "http://localhost:42069" }
    }
  }
}
```

#### HTTP transport

`--transport http` serves the same server, with the same single `read_subject` tool, over Streamable HTTP
at `POST /mcp`. It is stateless: no session, no key, no write or signing path. The port comes from `--port`
or `PORT` (default 3042). Requests are limited per client IP in process, `MCP_RATE_LIMIT_PER_MIN` per minute
(default 60), and a request over the limit gets 429 with a plain-text body. The client IP is the socket peer,
unless `MCP_CLIENT_IP_HEADER` names a header that a proxy in front overwrites with it (for example
`X-Real-IP`). Name only a header the proxy always sets: a header the client can send is a header the client
can spoof. `GET /read/:chainId/:address`, `GET /read/:chainId/tx/:txHash` (when `NABLAZ_TX=on`), `GET /search` (when
`NABLAZ_SEARCH=on`; record search, `docs/reader/search.md`, also the MCP tool `search_record`), `GET /feed` (when
`NABLAZ_FEED=on`; off, each answers 503 `{"ready":false}`) and `GET /ready` are relayed to the reader under the same
limit, so one port serves both doors: below 500 unchanged; `/ready` at 503 as `{"ready":false}`; any other 5xx as
`{"error":"internal error"}`, the reader's own body going only to the front's log. While the index is not current
but has a settled checkpoint, `/read/:chainId/:address`, `/feed`, `GET /count` and the tool answer dated
("Dated reads", above). `GET /live` answers 200 while the front is up and the reader process
answers, 503 otherwise, whatever the index progress. There are no CORS headers and no counts or metrics
endpoint. Besides these, it serves the registration file at `/.well-known/agent-registration.json` and
`/favicon.ico`, and sends `GET` and `HEAD` on exactly `/` to `https://nablaz.io/read` (302); every other path returns 404.

```sh
pnpm --silent mcp -- --transport http --port 3042
```

To run the reader and the HTTP MCP server together as one instance over full history, use this
environment. All five chains are read, and every source starts at its deployment block:

```sh
READER_ARBITRUM_RPC_URL=...             # Arbitrum One RPC, archive: head tracking and state reads
READER_ARBITRUM_GROUNDING_RPC_URL=...   # Arbitrum One RPC, archive, unlimited eth_getLogs range
READER_BASE_RPC_URL=...                 # Base RPC, archive
READER_BASE_GROUNDING_RPC_URL=...       # Base RPC, archive, unlimited eth_getLogs range
READER_POLYGON_RPC_URL=...              # Polygon PoS RPC: head tracking, blocks and receipts
READER_POLYGON_GROUNDING_RPC_URL=...    # Polygon PoS RPC, unlimited eth_getLogs range
READER_OPTIMISM_RPC_URL=...             # OP Mainnet RPC: head tracking, blocks and receipts
READER_OPTIMISM_GROUNDING_RPC_URL=...   # OP Mainnet RPC, unlimited eth_getLogs range
READER_LINEA_RPC_URL=...                # Linea RPC: head tracking, blocks and receipts
READER_LINEA_GROUNDING_RPC_URL=...      # Linea RPC, unlimited eth_getLogs range
PONDER_TELEMETRY_DISABLED=true
NABLAZ_READER_URL=http://localhost:42069
PORT=3042
MCP_RATE_LIMIT_PER_MIN=60
MCP_CLIENT_IP_HEADER=                # the client-IP header the proxy in front overwrites; unset without one
```

Leave `READER_EXTERNAL_FROM`, `READER_CHAINS`, `READER_SOURCES` and `READER_START_BLOCK` unset.

### Feedback grounding and the (c) share, locally

The ERC-8004 sources are part of the third-party group, so the run above indexes them; with
`READER_EXTERNAL_FROM`, they start at the same block as the other third-party sources. An agentWallet set
before that block is not seen, and the read says nothing indexed for it. Then:

```sh
curl localhost:42069/read/8453/<agentWallet>   # grounding facts, cShare, notes
```

The share of payment facts labelled (c) over the whole index, per token, over a block range (stop the reader
first: the script opens its database):

```sh
pnpm report:c-share 8453 53160000 53160200   # READER_PGLITE_DIR defaults to packages/reader/.ponder/pglite
```

It prints its inputs, one line per token, and the SQL that reproduces the count. Vault payments on
Arbitrum One are labelled through their account, which needs `READER_ARBITRUM_RPC_URL`.

### Skills

`plugins/nablaz/skills/read-record/SKILL.md` explains how to call the tool or `GET /read`, how to read each source and
label shape, and what the reader never says. `skills/pay-inside-grant/SKILL.md` covers paying from a
grantee vault.

## Tests

```sh
pnpm typecheck
pnpm test          # unit
pnpm test:fork     # needs anvil and cast (Foundry) and the RPC variables below
NABLAZ_PROTOCOL_DIR=/path/to/nablaz-protocol pnpm test   # also checks the lineage copy against nablaz-protocol
```

The reader's fork tests read `READER_ARBITRUM_RPC_URL` (archive), `READER_BASE_RPC_URL` and their two
`*_GROUNDING_RPC_URL`; `packages/sdk`'s read `READER_ARB_RPC_URL` (archive).

The fork tests run an anvil fork of Arbitrum One, drive the live contracts from TypeScript using the
ABIs in `abis/`, index the result from scratch, and assert the derived rows. They index twice and require
identical tables. A separate test indexes Arbitrum One up to the block before the first account and
requires every table to come back empty. On Arbitrum One and Base, a third test indexes the third-party sources over
a fixed window. It runs one rendered one-liner per source through `cast`, requires the same count as the
reader's rows, and prints the share of sampled redemptions labelled "not determinable". The account-grantee
test creates a NablaAccount on the live factory, makes it the grantee of a grant on the TEST account, and
settles one x402 payment whose grantee signature is the PersonalSign shape. The MCP test runs the stdio
server against a served reader and compares its output with `GET /read`.

## x402

The dependency floor is `@x402/*` ≥ 2.23.0, the fix line of the Oct 22 V12 disclosure (no default
spending limit in the client); this repo pins the version in `packages/sdk/package.json` (2.28.0), and the
payment limit is enforced by the grant envelope in the account, not by the client.

## Provenance

Contract addresses (`src/generated/addresses.ts`) and ABIs (`abis/*.json`) are generated from a pinned
nablaz-protocol commit; each generated file records the commit in its header. The reader's
`currentAccountImpl` lineage, bootstrap and ProtocolConfig (`packages/reader/src/generated/account-lineage.json`)
are copied from `script/expected/permanent-arbitrum.txt` at the commit and blob the file names
(`packages/reader/scripts/gen-lineage.ts`). Only addresses and ABIs
come from there: both are public on chain.

## License

MIT. See [LICENSE](LICENSE).
