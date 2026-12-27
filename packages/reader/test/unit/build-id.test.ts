// R-S231-8 guard: the tx-door subject (src/api/tx.ts) is API-layer work and must not move Ponder's build id. The id
// is recomputed by scripts/bid.mjs from the committed revision HEAD (in CI, the tree under test), and must equal the
// pinned id. S243 moved it on purpose, fe32cfae51 (the S230 five-chain reindex, 79b09b4) to d34ee21008 (the Base
// EIP-3009 rail vehicle): until that vehicle deploys, the live schema still runs fe32cfae51. A change that moves it on
// purpose (indexing src, ponder.schema.ts, or the evaluated ponder.config.ts) is a full reindex, and updates this pin
// in the same PR. S248 moved it on purpose, d34ee21008 to 930d23666f (the (f) self-statement label, src/labels.ts and
// src/read.ts): a reindex-class vehicle that does not deploy on its own. It rides the record-V3 reader vehicle (two
// emitters, new decoders, a reindex anyway); #63 (QN head gate, d34ee21008) merges and cuts over first. S248 record V3
// (this PR, stacked on the (f) label's) moved it again, 930d23666f to 8bf1e3df07: NablaRecordV3 as a second emitter
// (placeholder address, ponder.config.ts), its schema columns and tables, and its handlers; then 8bf1e3df07 to
// 93bfd12ea5 with the CTO rulings on #65 (subjectParam in src/record-v3.ts); then (S250) 93bfd12ea5 to cc5e732db6,
// reconciled with proto b537f8b: the placeholder's b537f8b CREATE2 address and AuthorityEpochAdvanced in the ABI
// (ponder.config.ts), the authority_epochs table, its handler, and COUNTERPARTY_CONFIRMATION named. The same vehicle,
// still reindex-class, not deployed. Then (S250 Path A, CTO) cc5e732db6 to d227a3fe62: the deployed flag left
// src/chains.ts (the API reads deployment from the chain, src/api/record-v3-deployment.ts), so the V3 deploy changes
// no hashed file and this id is the one the V3 build runs at. Then (S251, CTO: one move, one reindex, re-pinned once
// in the vehicle's last commit) d227a3fe62 to cfbf8aeb72: the S251 fixes in indexing src and ponder.schema.ts (SPM
// event rows, permission firstSeen, delegation payment windows, label order, the mandate after the hand-off, the
// vault payment's funding log and count) and in the serve-time code those files hash (read.ts, labels.ts,
// grounding-rpc.ts). Then (S251, #65 held; same vehicle, still its one reindex) cfbf8aeb72 to 1f16b70417: each
// Transfer of a delegation batch is stored against the redemption its terms identify, or as ambiguous (A1:
// external_payments.assignment and candidate_redemptions, external_redemptions.window_transfers); V3's
// VerifierProposed and VerifierCancelled, and signer members with an indexed webPublicKeyId (A2, A3); and the
// serving-only files moved under src/api, out of the hash (A4: read.ts, grounding-rpc.ts, rpc-check.ts and the NablaZ
// label, src/api/nabla-label.ts). test/unit/build-id-scope.test.ts keeps them out. Then (S251, the A1 edge cases;
// same vehicle, still its one reindex) 1f16b70417 to 1f844477bb: src/delegation.ts only (a redemption credited with
// no more Transfers than its exact-call terms list; ExactCalldata identifies only with its token fixed by
// AllowedTargets; a delegation chain pays from its root delegator and is judged on every link's caveats). Then (S251,
// the A1 exclusion rules R1-R5; same vehicle, still its one reindex) 1f844477bb to bbcbe40a9d: src/delegation.ts
// (exclusion only when the caveats prevent the Transfer; "possible" for one open chain without a fit) and
// ponder.schema.ts (external_redemptions.possibly_moved). S252 (R2 against the protocol-side enforcer table; same
// vehicle, still its one reindex) bbcbe40a9d to cbc7aeba6c: src/delegation.ts only (ExactCalldata needs an
// AllowedTargets of exactly the token, ExactCalldataBatch rules nothing out, MultiTokenPeriod sums its entries; more
// than one run of events, or a Transfer from a redeemer, is ambiguous). S252 A1 re-check (R6-R9; same vehicle, still
// its one reindex) cbc7aeba6c to 7230e6136b: src/delegation.ts (amount and exact-call exclusions, terms and
// hadTransfer only for a listed token; the root's own tx ambiguous; repeated stateful caveats on one link prove no
// amount; a Transfer needs 32 bytes of data) and the new src/standard-tokens.ts (native USDC on Arbitrum One and Base,
// checked by implementation code hash at the Transfer's block); src/external.ts reads that evidence. #65 second
// re-check (R12-R15; same vehicle, still its one reindex) 7230e6136b to a27d2cb092: src/delegation.ts (a Transfer
// paired with an AuthorizationUsed, or a self-transfer, is never terms; unprovenBasis; redemptionFlags, a zero amount
// never sets possiblyMoved), src/standard-tokens.ts (off the list for a block with an Upgraded event of the proxy),
// src/external.ts and ponder.schema.ts (external_payments.unproven_basis). S253 R11 (the verified-account rule; same
// vehicle, still its one reindex) a27d2cb092 to 77b7d48140: the new src/verified-delegators.ts (the list) and
// src/verified-root.ts (the rule), src/delegation.ts ("unverified-root"), src/external.ts (no terms, no pairing, (c))
// and ponder.schema.ts (external_payments.root_check, external_redemptions.root_check). S254 (R11 follow-up; same
// vehicle, still its one reindex) 77b7d48140 to ac93b87e4f: src/verified-root.ts only (ruling 1, the same-transaction
// proof for an EIP-7702 root; ruling 4, a transport failure rethrown, "incomplete" only for a definitive answer). S254
// relay 2 (same vehicle, still its one reindex) ac93b87e4f to 3700c9eacd: src/verified-root.ts (ruling 4 revised, a
// read that fails after the transport's retries is "incomplete", not rethrown; item 2, an invalid authorization
// skipped), src/external.ts and the new src/r11-report.ts (the r11_incomplete row and its Sentry report), and
// ponder.schema.ts (the table r11_incomplete). S254 relay 3: 3700c9eacd to a989ee0d65, src/verified-root.ts (a fault
// in the rule's own code is failure "internal") and a ponder.schema.ts comment. S254 relay 4 (the third outside
// check): a989ee0d65 to 9d8b9d54aa, src/verified-root.ts (items 1-4, 7, 8), src/delegation.ts and
// src/standard-tokens.ts (item 6), src/derive.ts (item 5), src/api/read.ts is outside the hash (item 9), and
// src/external.ts (the block hash). The schema is unchanged. S254 relay 5 (the fourth outside check): 9d8b9d54aa to
// 7c515e9a9a, src/verified-root.ts (items 1, 2, 6; Memo exported), src/standard-tokens.ts (item 3),
// src/external.ts (items 3, 5) and ponder.schema.ts (external_redemptions.unflagged_transfers, item 5). S254 relay
// 6: 7c515e9a9a to b5c52f303f, src/verified-root.ts (the authorization table); the schema is unchanged. S254 record
// search (#73, stacked on #65; same vehicle, still its one reindex): b5c52f303f to 5f5be4d5d6, ponder.schema.ts only
// (the ten indexes GET /search reads, docs/reader/search.md); the indexing hash is unchanged. S255 (#73): 5f5be4d5d6
// to a4cc8900d3, ponder.schema.ts only (rail_settlements_intake and rail_settlements_final_receiver gain
// block_timestamp after the party column); the indexing hash is unchanged. The next reindex, one move: a4cc8900d3
// to 8ddc996064, src/counted-match.ts (new), src/delegation.ts and src/external.ts (R16, R17, R18), src/standard-tokens.ts
// and src/verified-root.ts (nineteen token codes on four chains; Polygon checked from a stated block), src/verified-delegators.ts (the account codes
// of Polygon and Linea) and ponder.schema.ts (fourteen indexes in a subject page's order). Then 8ddc996064
// to e1b2217df8, src/external.ts only (a build with a budget stops on an unfinished account check instead of saving a row);
// the schema is unchanged. Then e1b2217df8 to 84ed058a5b, src/token-upgrades.ts (new) and src/standard-tokens.ts (the listed
// upgrade blocks); the schema is unchanged. Then 84ed058a5b to 2107189684, src/derive.ts and src/record-v3.ts (a V3
// counterparty is kept whole; a mandate named by a 32-byte id is passed over); the schema is unchanged. Not deployed; the live schema stays a4cc8900d3 until it is. The pin
// always equals scripts/bid.mjs at the PR's head.

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CHAINS } from "../../src/chains";

const PINNED = "2107189684";

describe("Ponder build id", () => {
  it(`HEAD still hashes to ${PINNED} (the next reindex: the counted match, the token and account lists, the page indexes, no unfinished checks, the listed upgrades, whole counterparties)`, () => {
    // Every RPC name must be set for ponder.config.ts to evaluate; the values are not hashed.
    const env: Record<string, string> = { PATH: process.env.PATH!, HOME: process.env.HOME ?? "" };
    for (const c of Object.values(CHAINS)) env[c.rpcEnv] = env[c.groundingRpcEnv] = "http://127.0.0.1:1";
    const out = execFileSync("node", ["scripts/bid.mjs", "HEAD"], { cwd: new URL("../..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] }).toString();
    expect(out.match(/^HEAD .* buildId ([0-9a-f]{10})/m)?.[1]).toBe(PINNED);
  });
});
