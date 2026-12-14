# S253 R11 measurement: the verified-account rule over Arbitrum and Base windows

Run on 2026-12-14, around 00:50Z, from the S253 Codespace at the R11 test commit. It used the Arbitrum and Base RPC
names that are set here (`READER_ARBITRUM_RPC_URL`, `READER_BASE_RPC_URL`). Command, from `packages/reader`:

```
node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/r11-measure.ts 42161 532500001 532800000 <out>
node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/r11-measure.ts 8453 69650001 69700000 <out>
```

For every RedeemedDelegation from `0xdb9B…7dB3` in the window, the script reads the receipt and the tx. It runs
`verifyRoots` once per event, as each indexer handler does, and the cache answers the repeats. It runs
`assignBatchTransfers` with and without R11, using the same R6 token reads the indexer makes. Per-event output is
in `s253-r11-arb.json` and `s253-r11-base.json` (tx, logIndex, root, hop, result, label before). No RPC errors
occurred on either run.

## Results

| | Arbitrum One 532,500,001–532,800,000 | Base 69,650,001–69,700,000 |
|---|---|---|
| Redemptions read (RedeemedDelegation events) | 2,272 (2,271 txs) | 211 (207 txs) |
| PE's sample, for comparison | 2,272 events | 211 events |
| Roots | 1,254 | 129 |
| PE's sample, for comparison | 1,254 roots | 129 roots |
| Redemptions that pass | 1,880 | 176 |
| Fail, check 1 (code not on the verified list) | 0 | 0 |
| Fail, check 2 (code changed in that block) | 392 | 35 |
| … of which code at N-1 differs from N | 390 | 35 |
| … of which an authorization in block N recovers to the root (S253 addition) | 2 | 0 |
| Fail, check 3 (upgraded in that transaction) | 0 | 0 |
| Fail, check 4 (try mode) | 0 | 0 |
| Fail, check 5 (could not be completed) | 0 | 0 |
| Roots that pass in every redemption / fail in every one / both | 865 / 286 / 103 | 94 / 30 / 5 |
| Transfers judged (the sender's Transfers in each batch) | 2,882 | 219 |
| `terms` before → after | 1,179 → 1,053 | 68 → 52 |
| `possible` before → after | 507 → 409 | 25 → 20 |
| **Lowered** (Transfers that lose `terms` or `possible`) | **224** (126 `terms`, 98 `possible`) | **21** (16 `terms`, 5 `possible`) |
| **Raised** | **0** | **0** |
| Redemption rows whose label drops to (c) | 392 | 35 |

The two windows match PE's sample exactly. Raised = 0 is also a tested property, independent of these windows:
`test/unit/r11-verified-root.test.ts` checks 2,000 seeded random batches and the handler over recorded receipts.

**Every failure is the same pattern.** I checked each failing redemption's tx and code at N-1. All 427 (392 on
Arbitrum, 35 on Base) carry an EIP-7702 authorization recovering to the root **in the redemption tx itself**: the
account sets its designator and redeems in one tx. In 418 of them the root had no code at N-1. In the other 9
(Arbitrum) the root had a designator at N-1 and re-authorized in the redemption tx. No failure involves unlisted code
at block N, an upgrade, or try mode.

The relay allows a pass here only "if the transaction's own receipt and position prove which code it ran under". No
such proof is implemented, so all 427 fail closed. The relay's own fixture for this case, Base 0x454a1f17, is required
to give no terms. Whether to add the proof is the CTO's decision. The argument for one: an EOA's code changes only by
an EIP-7702 authorization, and authorizations are applied before the tx executes. So if every authorization in block
N that recovers to the root is inside the redemption tx, the redemption ran under the root's end-of-block code at N.

## RPC cost

The receipt and the tx are not counted: the handler already has both. R11's own calls:

| | Arbitrum | Base |
|---|---|---|
| eth_getCode (root at N and N-1; the listed implementations once) | 4,547 | 417 |
| eth_getBlockByNumber (full txs, for a 7702 root that passed N-1 = N) | 1,873 | 160 |
| debug_traceTransaction (tx not a direct redeemDelegations call covering every root link) | 320 | 20 |
| eth_getStorageAt (pinned proxy slot at N and N-1) | 0 | 24 |
| eth_getLogs (Upgraded from a proxy root in block N) | 0 | 12 |
| **Total / per redemption** | **6,740 / 2.97** | **633 / 3.00** |

The worst case per redemption is 2 code reads plus a block or trace. A redemption that fails at N-1 ≠ N stops
after 2 reads. A proxy root adds 2 slot reads and a getLogs.

**Cache hit rate.** It is 27.5% (Arbitrum) and 28.8% (Base) over all memos. That figure is almost entirely the
once-per-chain implementation check, which answers every redemption after the first.
- The (chain, root, block) cache hit 2 of 2,274 lookups on Arbitrum and 4 of 211 on Base.
- The (chain, block) and (chain, tx) caches together hit 12 times on Arbitrum.
- Excluding the implementation check, the hit rate is 0.23% (Arbitrum) and 1.46% (Base).
In these windows almost every redemption is its own tx and its own block. The cache saves little within a window,
and Ponder's own RPC cache serves the repeats on a reindex.

## What I could not rerun

The S247/S248 head-gate replays (`docs/measurements/s247-head-gate-replay.mjs`) and the S250 frozen-index watchdog
replay (`docs/measurements/s250-watchdog-replay.mjs`, results in `s250-watchdog-replay.md`) cannot be rerun here.
They read `/workspaces/s246-capture`, `/workspaces/s247-capture` and `/workspaces/s248-capture`. Those folders were
only on the old Codespace and are absent here: the Dec 8–9 Ponder log captures of the live and -next readers, the QN
windows, and the block-timestamp files.

To restore them, someone needs a copy of those folders. The block-timestamp files can be re-read from an RPC. The
Ponder log captures cannot be re-made, because they were live logs. Without them, the S250 numbers stand as recorded
in `s250-watchdog-replay.md` and cannot be reproduced.
