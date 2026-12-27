# DelegationManager attribution rules (R1 to R17)

How the reader decides whether an ERC-20 Transfer in a MetaMask DelegationManager redemption is paid under a
delegation's terms. Each rule names where it lives in code. They come from three passes on #65: the S251 A1
exclusion rules (R1 to R5), the S252 A1 re-check (R6 to R10), and the second outside re-check (R11 to R15).
R11 was ruled in S253 and is described in full below.

A Transfer gets one of these assignments (`external_payments.assignment`):

| Assignment | Meaning | Permission named |
|---|---|---|
| `terms` | exactly one redemption is left, and its terms name the Transfer | yes |
| `possible` | exactly one redemption is left, but its terms do not name it, or attribution is unproven (R15) | no |
| `ambiguous` | two or more redemptions are left, or none, or the logs cannot place it in one call | no |
| `unverified-root` | the sender's redemption ran from an account that failed R11 | no |

Every assignment except `terms` is served as `(c) not determinable`.

## The rules

- **R1** (`transferMatch`). AllowedTargets alone, and an exact-call term whose call is not an ERC-20 transfer, rule
  nothing out. A router can pull the token with transferFrom.
- **R2** (`transferMatch`, checked against the protocol-side enforcer table in S252). A chain is excluded only when
  its caveats, read across every link, prevent the Transfer. That means an exact-call ERC-20 transfer that names
  something else, or an amount cap on another token or below the amount. ExactCalldata counts only when an
  AllowedTargets of exactly the Transfer's token fixes its target. ExactCalldataBatch never counts.
  MultiTokenPeriod sums its entries for the token. If a tx holds more than one run of RedeemedDelegation, or a
  Transfer comes from a run's redeemer, it is ambiguous.
- **R3** (`assignBatchTransfers`). Exactly one chain left whose terms name the Transfer: `terms`. One left whose
  terms do not name it: `possible`. Two or more, or none: `ambiguous`.
- **R4**. This series has no R4 (S254 ruling 6). R4 / F11 in the code is the record-V3 hand-off rule, a different
  series.
- **R5** (`redemptionFlags`). `hadTransfer` is set only by a `terms` assignment. `possiblyMoved` carries
  `possible`. A Transfer paired with an AuthorizationUsed (R12) or a self-transfer (R14) sets neither (S254 relay 4,
  item 6). The two flags are a ladder (S254 relay 5, item 4): `hadTransfer` (moved under this redemption) above
  `possiblyMoved` (may have moved under it) above neither. A row never climbs it relative to the rules before
  R11-R15 (39de61f). An exact match R13 demotes steps down from `hadTransfer` to `possiblyMoved`: a real Transfer
  happened in its window. A row that had neither never gains `possiblyMoved`. A redemption with R12 or R14 Transfers stored against
  it reads "the delegator's ERC-20 Transfers in this redemption's executions do not establish that this redemption
  moved tokens; see the delegation_payment facts in this tx" (`unflagged_transfers` counts them; S254 relay 5,
  item 5). The sentence that the Transfers went to another redemption, are ambiguous or are of zero amount is kept
  for the rows it describes.
- **R6** (`src/standard-tokens.ts`). Only a token on the verified-standard list, running its listed
  code at the Transfer's block, can exclude a chain or be `terms`. Listed, each by its exact code: native USDC on
  Arbitrum One, Base, Polygon and Linea; USDC.e on Arbitrum One and Polygon; USDT on Arbitrum One, Base, Polygon and
  Linea; WETH on Arbitrum One, Base, Polygon and Linea; ARB and DAI on Arbitrum One; cbBTC on Base; mUSD and LINEA on
  Linea. ARB runs its listed code from block 447,212,499 and is off the list before it. No token of OP Mainnet is
  listed, as no account code is (R11).
- **R7** (`assignBatchTransfers`). A Transfer from a root that sent the tx, or that ran a UserOperation in it, is
  ambiguous.
- **R8** (`repeatedState`). A stateful amount caveat repeated on one link proves no amount.
- **R9** (`erc20TransfersFrom`). A Transfer log counts as a payment only when its data is one 32-byte word.
- **R10**. A capacity check on `terms` only. Dropped in S252 because it raised results.
- **R11** (`src/verified-root.ts`, S253). A redemption's terms are read, and a Transfer is paired with it, only
  when its root account runs verified code. See below.
- **R12** (`assignBatchTransfers`). A Transfer paired with an EIP-3009 AuthorizationUsed is never `terms`, and never
  sets `hadTransfer` or `possiblyMoved`. A paired Transfer without the decoder's shape is not paired, never thrown
  (S254 relay 4, item 5).
- **R13** (`standardTokensAt`). A token is off the verified-standard list for any block in which its proxy
  emitted its upgrade event (Upgraded; ProxyUpdated for Polygon's own proxy). R13 only lowers (S254 relay 4, item 6): each Transfer is also judged with the list as R6 alone
  gives it, and keeps the lower of the two answers. A chain the token's terms excluded stays excluded, or the
  Transfer becomes ambiguous; it never becomes `possible` against a chain it was excluded from. The R6/R13
  evidence of a transaction is read once per (chain, block, block hash, tx) and shared by every handler of it, as
  R11's results are (S254 relay 5, item 3). The blocks with an upgrade event are listed in
  `packages/reader/src/token-upgrades.ts` up to one fixed block per chain, made and checked by
  `scripts/token-upgrades.ts`. Up to that block no log is asked for. After it, for a token not in that list, and below
  the first block the list covers, the block's logs are asked for, as before.
- **R14** (`assignBatchTransfers`). A self-transfer keeps its row but is never `terms` and never sets
  `hadTransfer` or `possiblyMoved`.
- **R15** (`assignBatchTransfers`, `unprovenBasis`). An exact match that is still unproven reads as `possible`
  with its basis. The bases are: the token is not verified, the amount is zero, the Transfer is paired with an
  EIP-3009 authorization, or it is a self-transfer. A zero amount never sets `possiblyMoved`.
- **R16, the counted match** (`assignBatchTransfers`, `src/counted-match.ts`). The capacity check (R3's last step:
  a redemption is never credited with more Transfers than its exact-call terms list) stays the default. Over it, a
  `terms` Transfer keeps its permission only when the whole transaction agrees on the count:
  - the transaction is a successful `redeemDelegations` call to the manager itself, and its calldata binds one to
    one, in order, to the receipt's redemptions: every link's delegation hash, a default mode, a call list that
    decodes. A redemption more or fewer, an empty permission context, or a call relayed through another contract
    binds nothing;
  - no listed call goes to the manager or to a redeeming account (a bundle's inner calls are not read);
  - the call list that ran holds N calls that are exactly this transfer: the token, no value, the 68 bytes of
    `transfer(to, amount)`. N comes from the one list that ran, so terms stated by both a parent and a child add none;
  - the receipt's logs are all there (their indexes run without a gap and give the receipt's own bloom), and the
    whole transaction, before any window, holds N Transfers of that token, sender, receiver and amount;
  - no other redemption of the same account lists the same payment.

  So in [swap, fee] the fee names its permission and the swap's own Transfer does not. The name stands on the
  payment's own row.

  **Known gap: a missing log the receipt itself does not show.** The two checks on the logs see a gap in the indexes,
  and a missing log whose address or topics no other log of the receipt carries. They do not see a missing first or
  last log when other logs of the same receipt carry its address and every one of its topics: the indexes still run
  without a gap and the bloom is the same. Two equal transfers of which the RPC left out the last are the plain case.
  The count is then one short, and a payment can be named, or left unnamed, on it. The block's own logs would show the
  difference, but the reader does not hold them where it assigns a payment: a handler gets its own event's log and the
  transaction's receipt, and the only block logs the rules read are filtered to `Upgraded`. Comparing would take one
  more read for each redemption transaction. It is not done.
- **R17, one count for the whole transaction** (`assignBatchTransfers`). Only lowers, and applies inside the capacity
  check too: a `terms` Transfer is `ambiguous` when the transaction holds another number of Transfers like it than the
  terms list, or when the receipt's logs are shown not to be all there.
- **R18, tokens destroyed are not a payment** (`assignBatchTransfers`). A Transfer to the zero address is not stored as a
  payment, of any token, and sets no flag. WETH on Arbitrum One and Polygon emits one when it is withdrawn, and a bridged
  token when it is sent back. It still counts in the capacity check and the counts above, so the rule only lowers. A
  deposit's Transfer comes from the zero address, which is no root, so it was never read. WETH on Base and Linea emits
  its own Deposit and Withdrawal events and no Transfer.

## R11: the verified-account rule

**Why.** The DelegationManager runs a redemption's execution by calling `executeFromExecutor` on the root
delegator's account, and it checks nothing afterwards. A root on unlisted code can return success without making
the call. It still gets its RedeemedDelegation event, and an unrelated Transfer in the same tx then reads as
paid under that permission. The evidence is NablaZ's own fork tests on Arbitrum and Base at blocks 532,800,000
and 69,700,000.

**Scope.** R11 covers redemptions through DelegationManager `0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3`. The list
has rows for Arbitrum One (42161), Base (8453), Polygon (137) and Linea (59144).

**Known limit:** OP Mainnet (10). The reader indexes this manager there, but lists no account code and no token on it.
Every root there fails as "the account's code is not on the verified list", with no account and no token read. Its
Transfers are therefore `unverified-root`, below `possible`. Its redemptions carry no terms and read (c).

**The list** (`packages/reader/src/verified-delegators.ts`). It names code, not accounts. These are the MetaMask
Delegation Framework v1.3.0 implementations. Each reports `VERSION()` = `1.3.0` and `delegationManager()` = the
manager above. Those of Arbitrum One and Base were re-read in S253 at 532,800,000 and 69,700,000, and at the head; those
of Polygon and Linea were read on 2026-12-26. Polygon's and Linea's code is Arbitrum One's but for its two immutables, the
chain id and the EIP-712 domain separator over it. Its source is verified on Sourcify on each chain and is byte for byte
Arbitrum One's: `src/EIP7702/EIP7702StatelessDeleGator.sol`, `src/HybridDeleGator.sol`, `src/MultiSigDeleGator.sol`.

| Chain | Name | Implementation | Runtime code hash | Pointer |
|---|---|---|---|---|
| 42161 | EIP7702StatelessDeleGator | `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` | `0xa6603bc6f9f203be551ce8fcfe13b7802e3b6574828780b4c4fe05d1768d17de` | EIP-7702 designator |
| 42161 | HybridDeleGator | `0x48dBe696A4D990079e039489bA2053B36E8FFEC4` | `0x3b16f2ea4b4aa051963976148ed03f611006259dd9961137a90adfa6e58337d6` | ERC-1967 slot |
| 42161 | MultiSigDeleGator | `0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7` | `0x518460157dc0de65951b0b00c9fa0edb7afbeb1f08289a006d80db803813faaf` | ERC-1967 slot |
| 8453 | EIP7702StatelessDeleGator | `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` | `0x6af675ac126c441bec5d5013da3331a52e7465fc0d5a662a8708a9f33ce497ba` | EIP-7702 designator |
| 8453 | HybridDeleGator | `0x48dBe696A4D990079e039489bA2053B36E8FFEC4` | `0x0d4c08ee7b169e8f4b5e6fe81f03395f6887a3952c0fd6139efd5cf7a14b4a85` | ERC-1967 slot |
| 8453 | MultiSigDeleGator | `0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7` | `0x89a7e11b8eb1d04d947ea51264132374220dec4aee17ad296bab8227583dd70c` | ERC-1967 slot |
| 137 | EIP7702StatelessDeleGator | `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` | `0x0a0b90e8b2bb4701283c0b44939f18a5292af9ab58e0f1f4a3413fdbdbebcc35` | EIP-7702 designator |
| 137 | HybridDeleGator | `0x48dBe696A4D990079e039489bA2053B36E8FFEC4` | `0xd8b4fd0fcd44ec79c86d8421ca79950e4d2e2b9a3e0b40b258d5d90d03fabef1` | ERC-1967 slot |
| 137 | MultiSigDeleGator | `0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7` | `0x265a74833dc3134f5498b87f4e00bd72703c439530045703d84a50c41b5b4b18` | ERC-1967 slot |
| 59144 | EIP7702StatelessDeleGator | `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` | `0xeef4fc75d341d7b9b0ae6748cb847a4e6558f34e0d9f441b636c39e82b9a6082` | EIP-7702 designator |
| 59144 | HybridDeleGator | `0x48dBe696A4D990079e039489bA2053B36E8FFEC4` | `0x58abdb5dd3ec23a6576e7cc12d745befc09f06cc5a52ea7c613461ef4c63891d` | ERC-1967 slot |
| 59144 | MultiSigDeleGator | `0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7` | `0x92726c725a1e71541b3998f9bfa596c1e5b04914aa596ea448af86a01333d92d` | ERC-1967 slot |

Pinned proxy, the only proxy shape seen as a root: 163 bytes with runtime code hash
`0x8678a7d794f76a790255c0db52d6276dc7259cc7a211426bca106e5ebb4b1ddf`. It was seen on Base at root
`0xe6e70ab86D6242cf99e5E02C7d080E9788805831`. NablaZ's own account implementations are not on the list. They
cannot be DelegationManager roots, because each reverts when handed a call.

**The checks**, per redemption (root R, redemption block N):

1. **R's code is listed, as the transaction saw it.**
   - An EIP-7702 root's code must be exactly `0xef0100` followed by a listed implementation for the chain.
   - A proxy root's own code hash must equal the pinned proxy hash, AND its ERC-1967 implementation slot must hold
     a listed implementation for the chain. The slot alone is not enough.
   - Each listed implementation's code hash is verified once per chain. One mismatch closes the rule for that chain.
2. **As of the redemption, not as of now.** The reads at N-1 and N are end-of-block state, so they cannot by
   themselves see a change and a change back inside block N. Any failure here is "the account's code changed in
   that block".
   - **Proxy root:** R's code and ERC-1967 slot at N-1 must equal N, and R must have emitted no Upgraded anywhere in
     block N.
   - **EIP-7702 root** (S254 ruling 1): no EIP-7702 authorization recovering to R may be in any other transaction of
     block N. In addition, one of these must hold:
     - (a) R's code at N-1 equals its code at N; or
     - (b) an authorization recovering to R is in the redemption's own transaction.

     Under (b) the code is set before the transaction runs, because authorizations apply first, and nothing later in
     the block changed it. So the code at N, which check 1 found listed, is the code the redemption ran under.
     Several authorizations inside that one transaction are allowed: what counts is where they end, and check 1
     reads that at N. (b) needs at least one such authorization. Code that differs with no authorization for R
     anywhere in block N fails.

     **Invalid authorizations** (S254 relay 2, item 2). The protocol skips an authorization that is not valid, and
     it changes no code. R11 skips the same ones and never records them as "incomplete". A complete authorization
     is skipped if:
     - it does not recover;
     - its chainId is neither 0 nor this chain;
     - its nonce is exactly 2^64 - 1 (kept as an integer, never rounded);
     - its y-parity is 2 to 255;
     - r or s is 0, r or s is not below secp256k1n, or s is above secp256k1n/2.

     **Incomplete authorizations** (S254 relay 5, item 1). An entry missing a field (chainId, address, nonce,
     yParity or v, r, s), or one whose fields do not parse, is not an invalid authorization: the reader cannot tell
     what it was. The redemption is "the check could not be completed" (definitive). It is never skipped.
     S254 relay 6 adds the evidence that cannot come from a valid included type-4 transaction:
     - a type-4 transaction with an empty authorization list (EIP-7702 makes it invalid);
     - a nonce of 2^64 or more, outside its uint64 encoding;
     - a y-parity of 256 or more, outside its uint8 encoding.

     Each skip is counted by kind in the measurement stats (`skippedAuthorizations`). The authority's nonce at that
     point in the block is not read. An authorization the protocol skipped for a stale nonce still counts here, which
     can only fail a redemption, never pass one.
3. **No upgrade in the transaction.** The receipt must hold no `Upgraded(address)` emitted by R. The relay states this for a proxy root; the code applies it to every root.
   **Established by PE** (proto #393 section 8, at `d53639ca`, fork tests green): all three DELEGATECALL sites in the
   listed v1.3.0 accounts are safe for R11. SCL_RIP7212.verify writes no storage. The upgradeToAndCall path always
   emits Upgraded before it changes the implementation. Call types 0xFF and 0xFE revert UnsupportedCallType. A 7702
   root re-pointed and pointed back by two other transactions in the same block leaves no log
   (`test_fork_S254_stateless7702_repointWithinBlock_noLog`); check 2 refuses that case.
4. **Not try mode.** Every redeemDelegations batch whose root is R must run with exec type `0x00`. The receipt must
   hold no `TryExecuteUnsuccessful(uint256,bytes)` from R. The modes come from the tx's own calldata when it is one
   redeemDelegations call covering every root link in the receipt. Otherwise they come from a
   `debug_traceTransaction` callTracer trace.
5. **Could not be completed** (S254 ruling 4, revised in S254 relay 2). This is never a pass. Ponder's own transport
   retries run first, unchanged: up to 10 attempts per request, waiting 125 ms × 2^i between them. So does the
   reader's fallback from the indexer RPC to the grounding RPC (`packages/reader/src/rpc.ts`). If an R11 read still
   fails after those, the redemption fails as "the check could not be completed": no terms, no pairing, the lower
   label. The error is **not** rethrown, and the reader keeps indexing. A handler throw in Ponder 0.18.6 ends the
   process and restarts the machine. One bad answer that never clears would hold the whole reader down.

   The same reason is recorded for a definitive answer, read once:
   - the RPC says the method is not supported: JSON-RPC -32601 or -32004, or HTTP 404, 405 or 501, anywhere in the
     error's cause chain (an inner -32601 under an outer -32603 counts);
   - the data does not decode: calldata, a trace, a block's transactions, a type-4 transaction without its list, or
     an answer that is not hex (code, or a slot word that is not hex or is longer than 32 bytes);
   - no redeemDelegations batch in the transaction names the root.

   A fault in the rule's own code, or a local TypeError, RangeError, ReferenceError or SyntaxError inside a read with
   no RPC code or HTTP status in it (S254 relay 4, item 7), is also "the check could not be completed", with failure
   `internal`: its own value in `r11_incomplete`, never `transport`, and never sent to Sentry (S254 relay 3).

   **Where the count lives.** Each such root is one row of the Ponder table `r11_incomplete`, in the reader's
   schema next to `external_redemptions`. The row's id is `chainId-tx-root`. It records the chain, block, tx, root,
   which read failed (`eth_getCode`, `eth_getStorageAt`, `eth_getLogs`, `eth_getBlockByNumber`,
   `debug_traceTransaction`, or the decode that failed), `failure` (`transport`, `definitive` or `internal`), and the rule's
   own sentence.
   - The row is committed with the redemption's own rows, so it survives a restart. A replay after a rollback finds
     it or inserts it once.
   - The redemption's rows also carry `root_check = 'incomplete'`, so `r11_incomplete` joins to them on chain and tx.
   - A `transport` row is reported to Sentry once per process: one event, fingerprinted by the row id, so a replay
     after a restart groups with the first. The event holds the chain, block, tx, root, the read and the rule's
     sentence. It never holds the transport's error, an RPC URL or the DSN key.
   - Reporting is off unless `SENTRY_DSN` is set on the machine (`packages/reader/src/r11-report.ts`). A `definitive`
     row is counted but not reported.

   **How a reindex picks them up.** A reindex (a new build id) rebuilds every table from the start block and runs
   each redemption's check again. A row whose read now answers is judged afresh: it passes and is served with its
   terms, or it fails a real check. Only roots that still cannot be checked are in `r11_incomplete` afterwards. There
   is no repair in place. Between reindexes, a later redemption of the same permission that passes gives that
   permission its terms (see what failing means, below). The failed redemption's own rows stay "incomplete" until the
   next reindex. A later run never serves a label above the one the redemption had without R11.

   **R6/R13 rethrow on a persistent RPC error, which restarts the reader; to revisit.**

**What failing means.** The reader serves:

- no terms: the redemption stores no enforcers, its label is `(c) not determinable`, and `root_check` holds the
  reason;
- no pairing: every Transfer from that root in the batch is `unverified-root`, with no redemption and no
  permission;
- for a permission first seen through a failing redemption, no terms until a redemption of it passes.

Nothing is ever raised by this rule. The read explains each failure in one sentence:

| Check | `root_check` | The read says |
|---|---|---|
| 1 | `unlisted-code` | the account's code is not on the verified list |
| 2 | `code-changed` | the reader could not establish which account code ran |
| 3 | `upgraded` | the account was upgraded in that transaction |
| 4 | `try-mode` | the call ran in try mode |
| 5 | `incomplete` | the check could not be completed |
| none run | `not-checked` | not checked before block N |

**A range that is not checked.** On Polygon the checks run from block 94,537,903: the last 90 days, counted on
2026-12-26 (`NOT_CHECKED_BEFORE`, `src/verified-root.ts`). A redemption below it is kept, with no account read and no
token read; it carries no terms and its Transfers name no permission. The read says "not checked before block
94537903", never that a check failed.

**Where it fails closed** (`src/verified-root.ts`):

- the manager is not the listed one;
- the chain has no list rows;
- a listed implementation's code hash does not match;
- the root's code at N is neither a listed designator nor the pinned proxy;
- the pinned proxy's slot does not name a listed ERC-1967 implementation;
- the proxy's slot, at N or N-1, is not empty and is not a full 32-byte word (S254 relay 5, item 6; definitive);
- a proxy root's code or slot at N-1 differs from N;
- an EIP-7702 root's block N, as the RPC returns it, is not whole: a hash in place of a transaction object, an entry
  without a hash or a type, or the redemption's own transaction missing, an empty list included (S254 relay 4, item 1;
  "the check could not be completed", definitive);
- the block the RPC returns for N does not carry the indexed event's block number and block hash, checked before any of
  its evidence is used (S254 relay 5, item 2; definitive);
- an authorization in block N is missing a field or does not parse (S254 relay 5, item 1; definitive);
- an EIP-7702 root has an authorization in another transaction of block N;
- an EIP-7702 root's code at N-1 differs from N with no authorization for it in the redemption's own transaction;
- a proxy root emitted Upgraded in block N, whether in this tx or another;
- TryExecuteUnsuccessful from the root, or exec type `0x01`;
- an exec type other than `0x00` or `0x01`;
- no redeemDelegations batch found for the root;
- a trace whose redeemDelegations batches do not cover the receipt's root links as a multiset, repeated roots counted
  (S254 relay 4, item 2; the tx's own calldata is used only when it covers them the same way);
- calldata, a trace, or a block's transactions that do not decode (an invalid authorization is skipped, not this);
- an RPC that answers -32601 or -32004, or HTTP 404, 405 or 501 (method not supported);
- a read that still fails after the transport's retries and the grounding fallback (counted in `r11_incomplete`);
- in `src/external.ts`, a root with no result.

**Reads and cache.** Results are cached by (chain, block, block hash, root), block authorizations by (chain,
block, block hash), and modes by (chain, block, block hash, tx). The block hash keeps a reorged block from reusing a
read made for the other branch (S254 relay 4, item 4). The R11 results of a transaction are computed once per (chain, block, block
hash, tx) and shared by every handler of that transaction, "incomplete" included, so their assignments always agree
(item 3). A failed read is not cached. See `docs/measurements/s253-r11-verified-root.md` for the cost and the
counts over Arbitrum 532,500,001 to 532,800,000 and Base 69,650,001 to 69,700,000.

**Simulated fixtures** (S254 ruling 3). The S253 relay's descriptions of two fixture roots did not match the chain.
The tests that use them say "simulated" and change one recorded read:
- Arbitrum `0x5c580000328c54700b9941f2ec8cd66325fc33ac` was described as re-pointed to `0xb0ba02b8…` at its
  redemption. On chain it had no code at 532,609,912 and the listed EIP7702StatelessDeleGator designator at
  532,609,913, set by its own authorization in the redemption tx `0x75b5969b…`. That passes check 2 under (b). The
  designator to `0xb0ba02b8ae6536f6bd5c8c8a976434de404b67b7` is what it holds at the head (read 2026-12-14), set
  later. The "unlisted" test puts that designator at N-1 and N.
- Arbitrum `0x841c0a4e60c47e109541cb2cae68606b1ffb3fa9` was described as cleared after its redemption. On chain it
  holds the listed designator at 532,523,741, at 532,523,742, and still at the head (read 2026-12-14). The "cleared"
  test replaces the head read with no code, to show the rule never reads the root at the head.

**Tests.** `packages/reader/test/unit/r11-verified-root.test.ts` (fixtures, no RPC) and
`packages/reader/test/unit/dm-redemption-assignment.test.ts`, which replays the recorded reads in
`test/fixtures/s253-root-evidence.json`.
