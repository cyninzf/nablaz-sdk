# S240: the Black Friday read

**The question.** Did the consumer-agent wave of the Black Friday weekend show up on the record? This read counts feed
items per UTC day, per chain and per kind, from Mon 2026-11-16 through Tue 2026-12-02 (17 UTC days). The Black Friday
weekend (Fri 11-27 to Mon 11-30) sits inside its own baseline. A follow-up then asks who sent the one anomaly the
day table shows, the Polygon payment surge of Wed 11-25 to Fri 11-27.

Re-run, from the repo root (method, gates and session settings are in each script's header):

- `node docs/measurements/s240-black-friday-read.mjs` (`--plan` for the settled check and plans only)
- `node docs/measurements/s240-polygon-by-payer.mjs [--set surge|baseline]` (`--plan` likewise)

The raw output is in the Codespace at `/workspaces/captures/s240/`. It is not committed here; the two by-payer
captures are 4.7 MB and 12.9 MB of grouped rows.

| capture | what it is |
|---|---|
| `plan.txt` | Black Friday read, plan pass 1: **halted** by the plan gate (19:28:41Z) |
| `run.txt`, `data.json` | Black Friday read, the run under the amended gate (snapshot 19:33:56Z) |
| `by-payer-plan.txt`, `by-payer-run.txt`, `by-payer.json` | Polygon by-payer, `--set surge` (11-24 reference + 11-25..11-27; snapshot 19:44:14Z) |
| `by-payer-baseline-plan.txt`, `by-payer-baseline-run.txt`, `by-payer-baseline.json` | Polygon by-payer, `--set baseline` (11-16..11-24; snapshot 19:51:47Z) |

All three runs read the live deployment schema `deployment-01m89nandm6z68gdjf7nfbbb9k` on 2026-12-03. Each used one
`REPEATABLE READ READ ONLY` transaction with `statement_timeout` 30s and parallel workers 0. Exactly one machine
(`850dd3a4113e78`, started) was present before and after every console. Every `/ready` probe, from the Codespace and
from inside, returned 200.

## The gate and the S240 option-2 ruling

The plan gate for this read was stricter than S237's. Every statement's plan had to be an Index, Index Only or
Bitmap scan using that table's `*_feed` index. A Seq Scan, a join, a subplan or any other relation stopped the read.

**Plan pass 1 halted (exit 4) at 19:28:41Z before anything was counted.** 34 of the 68 statements planned as a Seq
Scan: the 17 days on `record_entries` (4 rows in the table) and the 17 on `vault_payments` (1 row), each at cost 1.
The planner prefers a sequential scan of a table that small. The gate did not relax itself; the pass stopped and
reported.

**CTO ruling S240, option 2** (the gate line as the run printed it): *Seq Scan admitted on record_entries +
vault_payments only, cost-bounded <= 10.* `external_permissions` and `external_payments` were unchanged: all 34 of
their statements still had to be range scans on their own `*_feed` index, and were. `enable_seqscan` was never
touched. The run admitted 34 Seq Scans, max cost 1.09. The by-payer follow-ups ran under the unamended gate (only
`external_payments_feed` admitted) and passed on every statement.

## Populations

The read uses GET /count's population, **feed items**, as `src/api/feed.ts` defines the kinds:

- **grant**: `record_entries` GRANT_SET plus `external_permissions`
- **payment**: `vault_payments` plus `external_payments`
- **account**: `record_entries` ACCOUNT_OPENED

A day is the UTC day of `block_timestamp` (chain time). Window: `[2026-11-16T00:00Z, 2026-12-03T00:00Z)`. Five chains:
137 Polygon, 8453 Base, 42161 Arbitrum, 59144 Linea and 10 OP. Each chain's indexed head was past the window end
plus 3600 s, so no counted day could still move.

Population per table, window total, snapshot 2026-12-03T19:33:56Z:

| table | feed kind | rows in window |
|---|---|---:|
| `external_permissions` | grant | **140,288** |
| `external_payments` | payment | **262,906** |
| `record_entries` | grant / account | 0 |
| `vault_payments` | payment | 0 |
| **all feed items** | | **403,194** |

Every item in the window came from the two external tables. In this window the feed is therefore exactly **two
permission-rail families**: Coinbase SpendPermissionManager (`spm`) and MetaMask DelegationManager
(`delegation_manager`). The NablaZ record (`record_entries`, `vault_payments`) contributed nothing. `account` is 0 on
every day and chain.

Window totals per chain (population: feed items, grant / payment):

| | 137 | 8453 | 42161 | 59144 | 10 |
|---|---:|---:|---:|---:|---:|
| grant | 44,291 | 36,872 | 57,123 | 967 | 1,035 |
| payment | 116,863 | 64,430 | 79,221 | 971 | 1,421 |

## Day by kind by chain

Population: feed items, all five chains, snapshot 2026-12-03T19:33:56Z. Each cell is grant / payment; `account` is 0
in every cell and left out. The baseline is 11-16..11-24, and the Black Friday weekend is 11-27..11-30.

| UTC day | 137 | 8453 | 42161 | 59144 | 10 | total |
|---|---:|---:|---:|---:|---:|---:|
| Mon 11-16 | 3,071 / 4,877 | 2,121 / 3,147 | 3,088 / 4,401 | 50 / 43 | 199 / 185 | 21,182 |
| Tue 11-17 | 2,579 / 3,895 | 2,165 / 4,104 | 2,888 / 4,192 | 65 / 58 | 32 / 19 | 19,997 |
| Wed 11-18 | 2,286 / 3,430 | 1,995 / 2,806 | 3,557 / 4,763 | 33 / 29 | 94 / 56 | 19,049 |
| Thu 11-19 | 2,400 / 3,379 | 2,126 / 3,234 | 3,272 / 4,703 | 193 / 298 | 33 / 20 | 19,658 |
| Fri 11-20 | 2,699 / 4,497 | 2,723 / 4,287 | 4,935 / 6,927 | 46 / 38 | 63 / 768 | 26,983 |
| Sat 11-21 | 2,347 / 3,544 | 2,053 / 3,146 | 3,705 / 5,396 | 67 / 55 | 39 / 31 | 20,383 |
| Sun 11-22 | 1,951 / 3,191 | 1,588 / 2,724 | 2,735 / 3,698 | 42 / 33 | 30 / 22 | 16,014 |
| Mon 11-23 | 2,300 / 3,906 | 2,221 / 3,338 | 3,183 / 4,534 | 36 / 29 | 36 / 16 | 19,599 |
| Tue 11-24 | 2,344 / 3,895 | 2,095 / 3,131 | 3,219 / 4,445 | 47 / 46 | 33 / 15 | 19,270 |
| **Wed 11-25** | 3,053 / **22,905** | 1,998 / 3,102 | 3,497 / 4,965 | 49 / 43 | 52 / 29 | **39,693** |
| **Thu 11-26** | 2,481 / **26,450** | 2,068 / 4,907 | 2,981 / 3,797 | 61 / 51 | 59 / 39 | **42,894** |
| **Fri 11-27** (Black Friday) | 2,601 / **10,853** | 2,319 / 6,004 | 2,802 / 3,958 | 49 / 40 | 57 / 32 | **28,715** |
| Sat 11-28 | 2,324 / 3,924 | 1,825 / 3,437 | 2,586 / 3,396 | 39 / 35 | 43 / 25 | 17,634 |
| Sun 11-29 | 2,313 / 3,695 | 1,900 / 2,987 | 2,600 / 3,660 | 47 / 40 | 31 / 10 | 17,283 |
| Mon 11-30 (Cyber Monday) | 2,902 / 5,042 | 2,445 / 3,530 | 4,392 / 5,938 | 48 / 45 | 77 / 40 | 24,459 |
| Tue 12-01 | 3,162 / 4,721 | 2,826 / 5,673 | 4,510 / 6,243 | 43 / 39 | 83 / 61 | 27,361 |
| Tue 12-02 | 3,478 / 4,659 | 2,404 / 4,873 | 3,173 / 4,205 | 52 / 49 | 74 / 53 | 23,020 |

The one shape that stands out is Polygon payments on Wed 11-25 to Fri 11-27: 22,905, 26,450 and 10,853, against a
baseline of 3,191 to 4,877. It starts two days **before** Black Friday. Saturday and Sunday of the weekend read at or
below baseline on every chain.

## Who sent the Polygon surge: by-payer forensics

Population: `external_payments` on chain 137 only, grouped per UTC day by (payer, payee, source, token): rows and
summed amount. Surge set snapshot 2026-12-03T19:44:14Z; baseline set 19:51:47Z. Every row in every day read, both
sets, has source `delegation_manager`. Amounts below are **raw token units**; token decimals were not read.

**Five payers account for the surge.** Each sent one token to thousands of distinct payees at a fixed amount per
transfer.

| payer | day(s) | rows | distinct payees | token | amount per transfer (raw) |
|---|---|---:|---:|---|---|
| `0x17f125fb…69eb52` | 11-25 | 13,000 | 13,000 | `0x62333c40…69f225` | 15×10¹⁸, every row |
| `0xc401acc9…07baab` | 11-25, 11-26 | 4,862 + 2,500 | 4,862 / 2,500 | `0xaaa68b73…1c9000` | 100×10¹⁸, every row |
| `0x2d5444a9…35e3ef` | 11-25, 11-26 | 500 + 3,007 | 500 / 3,001 | `0x000e8265…60f000` | 50×10¹⁸, every row |
| `0x00713267…d839a0` | 11-26 | 16,983 | 16,983 | `0xdd72520e…eaea64` | 20×10¹⁸, every row |
| `0x5483a414…dfbba3d5` | 11-27 | 6,781 | 6,190 | `0xf24e451d…eabfdc` | two tiers, 1×10¹⁸ and 25×10¹⁸ (below) |

How strictly "one per payee, fixed amount" holds, payer by payer:

- `0x17f1`, `0xc401` and `0x0071`: **strictly one row per payee**, and every row the same amount.
- `0x2d54`: one row per payee on 11-25. On 11-26, 3,001 payees for 3,007 rows: 6 payees got two rows, and each pair
  sums to 100×10¹⁸, consistent with two 50×10¹⁸ transfers. The amount is fixed.
- `0x5483`: not strictly one per payee. Of its 6,190 payee groups, 5,600 have one row, 589 have two and 1 has three.
  The single rows are 1×10¹⁸ (3,686), 25×10¹⁸ (1,913) and one outlier of 749,999,999,999,999,999,999,999,950. The
  multi-row groups sum to 26×10¹⁸ (586 groups), 2×10¹⁸ (3) and 27×10¹⁸ (1). Those sums are consistent with the same
  two tiers, but a grouped read cannot show the individual rows.

In the nine-day baseline (11-16..11-24) none of the five payers appears, and none of the five tokens is moved:
**0 rows** on every baseline day. Across the five distributions, 47,035 payer-payee pairs reach **36,611 distinct
payees**. Only 352 of those addresses appear anywhere in the baseline, as payer or payee.

What is left of Polygon payments once the five are taken out:

| UTC day | 137 payments | the five payers | residual | distinct payers (excl. the five) |
|---|---:|---:|---:|---:|
| Tue 11-24 (reference) | 3,895 | 0 | 3,895 | 1,219 |
| Wed 11-25 | 22,905 | 18,362 | **4,543** | 1,390 |
| Thu 11-26 | 26,450 | 22,490 | **3,960** | 1,411 |
| Fri 11-27 | 10,853 | 6,781 | **4,072** | 1,325 |

The steady top payer across the whole window is `0x8949…21be`. It sends to a single payee (`0x2c03…58b1`) in USDC.e
(`0x2791…4174`), 112 to 701 rows a day in the baseline and 397 to 579 on the surge days. It is not part of the surge.

## The full-baseline z-read

The baseline is the nine days 11-16..11-24, the whole pre-surge part of the window. Every chain × kind is read
against it as z = (day − baseline mean) / baseline sample standard deviation (n = 9). Population: feed items, by
chain and kind, from `data.json`.

| chain · kind | baseline mean | sd | 11-25 | 11-26 | 11-27 | 11-28 | 11-29 | 11-30 | 12-01 | 12-02 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 137 grant | 2,441.9 | 313.5 | +1.9 | +0.1 | +0.5 | −0.4 | −0.4 | +1.5 | +2.3 | +3.3 |
| **137 payment** | 3,846.0 | 548.5 | **+34.7** | **+41.2** | **+12.8** | +0.1 | −0.3 | +2.2 | +1.6 | +1.5 |
| 8453 grant | 2,120.8 | 291.5 | −0.4 | −0.2 | +0.7 | −1.0 | −0.8 | +1.1 | +2.4 | +1.0 |
| 8453 payment | 3,324.1 | 533.0 | −0.4 | +3.0 | +5.0 | +0.2 | −0.6 | +0.4 | +4.4 | +2.9 |
| 42161 grant | 3,398.0 | 649.2 | +0.2 | −0.6 | −0.9 | −1.3 | −1.2 | +1.5 | +1.7 | −0.3 |
| 42161 payment | 4,784.3 | 923.8 | +0.2 | −1.1 | −0.9 | −1.5 | −1.2 | +1.2 | +1.6 | −0.6 |
| 59144 grant | 64.3 | 49.6 | −0.3 | −0.1 | −0.3 | −0.5 | −0.3 | −0.3 | −0.4 | −0.2 |
| 59144 payment | 69.9 | 86.2 | −0.3 | −0.2 | −0.3 | −0.4 | −0.3 | −0.3 | −0.4 | −0.2 |
| 10 grant | 62.1 | 55.5 | −0.2 | −0.1 | −0.1 | −0.3 | −0.6 | +0.3 | +0.4 | +0.2 |
| 10 payment | 125.8 | 246.9 | −0.4 | −0.4 | −0.4 | −0.4 | −0.5 | −0.3 | −0.3 | −0.3 |
| all feed items | 20,237.2 | 2,902.6 | +6.7 | +7.8 | +2.9 | −0.9 | −1.0 | +1.5 | +2.5 | +1.0 |

The same baseline, applied to the Polygon by-payer residual (population: `external_payments`, chain 137, the five
payers excluded; none of them is in the baseline, so its mean and sd are unchanged):

| UTC day | residual payments | z | distinct payers excl. the five | z (baseline mean 1,283.3, sd 98.2) |
|---|---:|---:|---:|---:|
| Wed 11-25 | 4,543 | **+1.27** | 1,390 | +1.09 |
| Thu 11-26 | 3,960 | **+0.21** | 1,411 | +1.30 |
| Fri 11-27 | 4,072 | **+0.41** | 1,325 | +0.42 |

How to read it:

- **The Polygon payment surge is the five distributions.** Take them out and Polygon payments on 11-25..11-27 sit
  within 1.3 sd of the baseline. The distinct-payer count moves by about one sd.
- **The weekend itself does not stand out.** On Sat 11-28 and Sun 11-29 every chain × kind is between −1.5 and
  +0.2. Mon 11-30 and Tue 12-01 run +1 to +2.4 on the larger chains, with 137 grant at +3.3 on 12-02.
- **Base payments are not explained here.** 8453 payment reads +3.0 (11-26), +5.0 (11-27), +4.4 (12-01) and +2.9
  (12-02). No by-payer read was run on Base, so this document makes no claim about who sent them.
- **Linea and OP z-values are weak.** Their baselines are small (tens to low hundreds a day), and single-day spikes
  inflate the standard deviation: 59144 on 11-19, and 10 on 11-16 and 11-20. A near-zero z there means "inside a
  noisy baseline", not "flat".
- Nine days is a short baseline. The z-values grade how unusual a day is against it; they are not a significance
  test.

## The honest boundary

This measures **two permission-rail families**, Coinbase SpendPermissionManager and MetaMask DelegationManager, **on
five chains** (137, 8453, 42161, 59144, 10), as the NablaZ reader indexes them. It counts grants and payments that
pass through those two contracts' events, over 17 UTC days. It is **never a claim about "the AI agent economy"**.
Agent payments on other rails, other chains, plain EOA transfers, x402 settlements (no Base x402 source is indexed
yet; it is banked for the post-reopen reindex vehicle), card networks and off-chain ledgers are all outside it. Nor
does a row here mean an agent acted: the record shows that a permission was granted or used, not who or what used it.

Within that boundary:

- The only large anomaly in the window, Polygon payments on 11-25..11-27, is **five fixed-amount, one-token
  distributions** to tens of thousands of payees. None of the five payers or tokens appears in the nine-day baseline.
  The shape is one-to-many distribution through delegations, not a wave of consumer purchases.
- With those five removed, the record shows **no Black Friday wave** on these two rails and five chains. The weekend
  days sit inside the baseline. The modest lift on 11-30..12-02, and Base payments on 11-26, 11-27 and 12-01, are
  measured here and not explained.
- Every figure above names its population: feed items, the table, the chain and the day. No figure here stands for
  anything wider.
