// B4 part 1 against the live chains, both of them (R-S189-1): the external sources indexed over a fixed
// window per chain; one rendered s3 §6.4b line per source run through cast and compared with the reader's
// rows for that subject (R-D2B-1); GET /read served from the same index; the (c) share of the sampled
// redemptions reported, never asserted (R-S189-8 (iv)). GET /feed (R-S213-1) and GET /ready/head (S213 B1) are
// served from the same index. Read-only: no anvil, no transaction.

import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { createPublicClient, getAddress, http, type Address, type Hex, type PublicClient } from "viem";
import { cShareOverIndex, formatShare } from "../../lib/c-share";
import { bindingsAtTransferBlocks, boundHistory, transfersFrom, walletAt } from "../../src/api/grounding-rpc";
import { groundingFact, groundingTransfers, paymentFacts, paymentTokensOf, type LabelledPayment } from "../../src/api/read";
import { CHAINS } from "../../src/chains";
import { REDEEMED_DELEGATION_TOPIC, assignBatchTransfers, type ReceiptLogLike } from "../../src/delegation";
import { wholeTxEvidence } from "../../src/counted-match";
import { assignmentEvidence } from "../../src/standard-tokens";
import { render } from "../../src/oneliners";
import { EPOCH_KEYS, utcOf } from "../../src/api/utc";
import { UPSTREAM, UPSTREAM_BASE, indexOnce, redact, stopAndDump, type Served, type Tables } from "./harness";

// The reader's four RPC env names come from their one home, src/chains.ts (CI's env-names guard).
const ARB_RPC_ENV = CHAINS[42161]!.rpcEnv;
const BASE_RPC_ENV = CHAINS[8453]!.rpcEnv;

if (!UPSTREAM) throw new Error(`${ARB_RPC_ENV} is not set: the fork tests run on both chains and do not skip`);
if (!UPSTREAM_BASE) throw new Error(`${BASE_RPC_ENV} is not set: the fork tests run on both chains and do not skip`);

// Fixed windows, so the counts are reproducible. Each holds redemptions and at least one SpendPermissionUsed.
const WINDOWS = {
  42161: { from: 517_694_000, to: 517_695_500, spmAccount: "0x80d69a5A96274881B13aD93caa0C48081498948A" as Address },
  8453: { from: 53_160_000, to: 53_160_200, spmAccount: null as Address | null },
} as const;

type Run = { served: Served; tables: Tables };
const runs: Partial<Record<42161 | 8453, Run>> = {};

/** cast with the §6.4b RPC variables set from the reader's; output and errors are redacted. */
function cast(line: string, to: number): string {
  const bounded = line.replace(/--from-block (\d+)/, `--from-block $1 --to-block ${to}`);
  try {
    return execFileSync("bash", ["-o", "pipefail", "-c", bounded], {
      encoding: "utf8",
      env: { ...process.env, ARB_ONE_RPC_URL: UPSTREAM, BASE_RPC_URL: UPSTREAM_BASE },
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    throw new Error(redact(String((e as { stderr?: string }).stderr ?? e)));
  }
}
const castLogCount = (line: string, to: number) => (JSON.parse(cast(`${line} --json`, to)) as unknown[]).length;

const lc = (s: unknown) => String(s).toLowerCase();

beforeAll(async () => {
  for (const chainId of [42161, 8453] as const) {
    const w = WINDOWS[chainId];
    const served = await indexOnce({
      rpcUrl: UPSTREAM,
      baseRpcUrl: UPSTREAM_BASE,
      chains: String(chainId),
      sources: "external",
      startBlock: w.from,
      endBlock: w.to,
      serve: true,
    });
    const { tables } = await stopAndDump(await reserve(served));
    runs[chainId] = { served, tables };
  }
});

// /read, /feed and /ready/head answers are collected while the server is up, then the server is stopped and the
// tables dumped.
const reads: Record<string, any> = {};
type FeedRun = { pages: any[]; ready: { status: number; body: string }; bad: { query: string; status: number; body: string }[] };
const feeds: Record<number, FeedRun> = {};
/** Every /feed page at `limit`, following nextBefore to the end. */
async function feedPages(url: string, limit: number): Promise<any[]> {
  const pages: any[] = [];
  let before: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const r: Response = await fetch(`${url}/feed?limit=${limit}${before ? `&before=${before}` : ""}`);
    expect(r.status).toBe(200);
    const p: any = await r.json();
    pages.push(p);
    before = p.nextBefore;
    if (!before) return pages;
  }
  throw new Error("feed did not end");
}
async function reserve(s: Served): Promise<Served> {
  const status = (await (await fetch(`${s.url}/status`)).json()) as Record<string, { id: number }>;
  const chainId = Object.values(status)[0]!.id;
  const subjects = chainId === 8453 ? ["0x92397432579b91B6De49f0f14AfF64628912667D"] : [WINDOWS[42161].spmAccount];
  for (const a of subjects) reads[`${chainId}-${a}`] = await (await fetch(`${s.url}/read/${chainId}/${a}`)).json();
  const ready = await fetch(`${s.url}/ready/head`);
  const bad = [];
  for (const query of ["limit=0", "limit=501", "limit=x", "before=not-a-cursor", "before=MS4yLjM"]) {
    const r = await fetch(`${s.url}/feed?${query}`);
    bad.push({ query, status: r.status, body: await r.text() });
  }
  feeds[chainId] = { pages: await feedPages(s.url, 37), ready: { status: ready.status, body: await ready.text() }, bad };
  return s;
}

afterAll(async () => {
  for (const r of Object.values(runs)) await r?.served.stop();
});

describe.each([42161, 8453] as const)("chain %i, external sources", (chainId) => {
  const t = () => runs[chainId]!.tables;
  const w = WINDOWS[chainId];

  it("every row cites block, tx, log index, a §6.4b one-liner and the exact eth_getLogs", () => {
    for (const name of ["external_permissions", "external_payments", "external_redemptions"] as const) {
      expect(t()[name].length, name).toBeGreaterThan(0);
      for (const row of t()[name]) {
        expect(Number(row.block_number)).toBeGreaterThanOrEqual(w.from);
        expect(Number(row.block_number)).toBeLessThanOrEqual(w.to);
        expect(row.tx_hash).toMatch(/^0x[0-9a-f]{64}$/);
        expect(row.reproduce).toMatch(chainId === 8453 ? /"\$BASE_RPC_URL"/ : /"\$ARB_ONE_RPC_URL"/);
        expect(JSON.parse(row.reproduce_get_logs as string).method).toBe("eth_getLogs");
      }
    }
    expect(t().credit_line_events).toEqual([]); // no lender registered (R-S189-6)
  });

  it("(5) redemptions by root delegator: the rendered line through cast equals the reader's rows", () => {
    const root = t().external_redemptions[0]!.root_delegator as Address;
    const line = render("5-redeemed-delegation", { chainId, rootDelegator: root, from: w.from });
    const ours = t().external_redemptions.filter((r) => r.root_delegator === lc(root)).length;
    expect(castLogCount(line, w.to)).toBe(ours);
  });

  it("(5) payments: the receipt line finds exactly the reader's Transfers from the delegator, per tx", () => {
    const withPay = t().external_redemptions.filter((r) => r.had_transfer && r.hop === "root").slice(0, 3);
    expect(withPay.length).toBeGreaterThan(0);
    for (const r of withPay) {
      const line = render("5-delegator-transfer", { chainId, tx: r.tx_hash as `0x${string}`, rootDelegator: r.root_delegator as string });
      const castRows = cast(line, w.to).trim().split("\n").filter(Boolean);
      // R-S189-5: ERC-20 only; the jq line also matches an ERC-721 Transfer, which carries a 4th topic and no data.
      const erc20 = castRows.filter((x) => x.split("\t")[2] !== "0x");
      const ours = t().external_payments.filter((p) => p.redemption_tx === r.tx_hash && p.payer === r.root_delegator);
      expect(ours.length, r.tx_hash as string).toBe(erc20.length);
    }
    // A redemption with no Transfer writes no payment row against itself (R5: a possible one is possibly_moved).
    for (const r of t().external_redemptions.filter((x) => !x.had_transfer && !x.possibly_moved)) {
      expect(t().external_payments.filter((p) => p.redemption_tx === r.tx_hash && Number(p.redemption_log_index) === Number(r.log_index))).toEqual([]);
    }
  });

  it("(5) payments, S251 A1: each Transfer's redemption_log_index is the assignment the receipt's own logs give", async () => {
    const client = createPublicClient({ transport: http(chainId === 8453 ? UPSTREAM_BASE! : UPSTREAM!) }) as PublicClient;
    const manager = CHAINS[chainId]!.external.DelegationManager as Address;
    const txs = [...new Set(t().external_payments.filter((p) => p.source === "delegation_manager").map((p) => p.tx_hash as Hex))];
    expect(txs.length).toBeGreaterThan(0);
    let compared = 0;
    for (const tx of txs) {
      const receipt = await client.getTransactionReceipt({ hash: tx });
      const logs: ReceiptLogLike[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
      const expected = new Map<number, number | null>();
      // S252 R6, R7: the evidence the indexer reads at the block (src/standard-tokens.ts assignmentEvidence).
      // R16, R17: with the whole transaction's own calldata and bloom (src/counted-match.ts).
      const sent = await client.getTransaction({ hash: tx });
      const evidence = {
        ...(await assignmentEvidence(client, chainId, receipt.blockNumber, receipt.from, logs)),
        whole: wholeTxEvidence({ to: sent.to, input: sent.input, status: receipt.status, logsBloom: receipt.logsBloom }, logs, manager),
      };
      for (const rd of logs.filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC && lc(l.address) === lc(manager)))
        for (const a of assignBatchTransfers(logs, manager, rd.logIndex, undefined, undefined, evidence).assignments) expected.set(a.transfer.logIndex, a.redemptionLogIndex);
      const ours = t().external_payments.filter((p) => p.source === "delegation_manager" && p.tx_hash === tx);
      expect(new Map(ours.map((p) => [Number(p.log_index), p.redemption_log_index === null ? null : Number(p.redemption_log_index)])), tx).toEqual(expected);
      for (const p of ours) {
        if (p.redemption_log_index === null) {
          expect(p.assignment, tx).toBe("ambiguous");
          expect(p.permission_id, tx).toBeNull();
          continue;
        }
        // S251 A1 exclusion rules (R3): one open chain that does not name the Transfer: stored against it, no permission.
        if (p.assignment === "possible") {
          expect(p.permission_id, tx).toBeNull();
          continue;
        }
        const red = t().external_redemptions.find((r) => r.tx_hash === tx && Number(r.log_index) === Number(p.redemption_log_index));
        expect(red, `${tx} log ${p.log_index}`).toBeDefined();
        expect(lc(p.permission_id), `${tx} log ${p.log_index}`).toBe(lc(red!.delegation_hash));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(0);
  });

  it("(4) SpendPermissionUsed by account: the rendered line through cast equals the reader's payment rows", () => {
    const account = (w.spmAccount ?? t().external_payments.find((p) => p.source === "spm")?.payer) as Address | undefined;
    expect(account, "an SPM spend in the window").toBeDefined();
    const line = render("4-spm-used", { chainId, account: account!, from: w.from });
    const ours = t().external_payments.filter((p) => p.source === "spm" && p.payer === lc(account)).length;
    expect(ours).toBeGreaterThan(0);
    expect(castLogCount(line, w.to)).toBe(ours);
  });

  it("R-S189-8 (iv): reports the (c) share of the sampled redemptions", () => {
    const all = t().external_redemptions;
    const c = all.filter((r) => r.shape === "c").length;
    console.log(`(c) share, chain ${chainId}, blocks ${w.from}..${w.to}: ${c}/${all.length} redemptions labelled (c)`);
    expect(all.length).toBeGreaterThan(0);
  });
});

/** A dumped row (snake_case columns) in the camelCase shape src/api/read.ts takes. */
const camel = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));

describe.each([42161, 8453] as const)("chain %i, ERC-8004 and the (c) share", (chainId) => {
  const t = () => runs[chainId]!.tables;
  const w = WINDOWS[chainId];
  const rpcUrl = chainId === 8453 ? UPSTREAM_BASE! : UPSTREAM!;

  it("(7) NewFeedback: the rendered line through cast equals the reader's rows for an agentId in the window", () => {
    const fb = t().feedbacks;
    console.log(`ERC-8004, chain ${chainId}, blocks ${w.from}..${w.to}: ${fb.length} feedback rows, ${t().agent_wallets.length} agentWallet rows`);
    for (const r of fb) {
      expect(r.reproduce).toContain("NewFeedback(");
      for (const col of ["value", "value_decimals", "tag1", "tag2", "endpoint", "feedback_uri", "feedback_hash"]) expect(r).not.toHaveProperty(col);
    }
    if (fb.length === 0) return;
    const agentId = String(fb[0]!.agent_id);
    const line = render("7-new-feedback", { chainId, agentId, from: w.from });
    expect(castLogCount(line, w.to)).toBe(fb.filter((r) => String(r.agent_id) === agentId).length);
  });

  it("R-S190-3: (c) share of payment facts per token over the window (monitor, not a gate)", async () => {
    const db = new PGlite(runs[chainId]!.served.dir);
    try {
      const q = async <T>(sql: string, params: unknown[]) => (await db.query<T>(sql, params)).rows;
      const r = await cShareOverIndex(q, chainId, BigInt(w.from), BigInt(w.to), async () => {
        throw new Error("no vault payment in an external-only index");
      });
      for (const line of formatShare(chainId, BigInt(w.from), BigInt(w.to), r)) console.log(`(c) share: ${line}`);
    } finally {
      await db.close();
    }
  });

  it("R-D2B-2 (R-S191-11/16): grounding of every feedback in the window, counted (monitor, not a gate)", async () => {
    const client = createPublicClient({ transport: http(rpcUrl) }) as PublicClient;
    const registry = CHAINS[chainId]!.external.IdentityRegistry!;
    const identityStart = BigInt(CHAINS[chainId]!.external.startBlocks.IdentityRegistry!);
    // Payment facts in the window, by payer, matched to their Transfer logs below (labels only).
    const pays = t().external_payments.map(camel);
    const perms = new Map(t().external_permissions.map((p) => [String(p.id), camel(p)]));
    const facts = paymentFacts(pays, perms);
    const counts: Record<string, number> = { grounded: 0, "not grounded": 0, "not determinable": 0 };
    const cites: Record<string, string[]> = { grounded: [], "not grounded": [], "not determinable": [] };
    for (const row of t().feedbacks.map(camel)) {
      const agentId = BigInt(String(row.agentId));
      const block = BigInt(String(row.blockNumber));
      const rater = getAddress(String(row.client));
      let payments: ReturnType<typeof groundingTransfers> | { error: string };
      try {
        const transfers = await transfersFrom(client, chainId, rater, BigInt(w.from), block);
        const labelled: LabelledPayment[] = [];
        pays.forEach((p, i) => {
          const tr = transfers.find((x) => x.tx === p.txHash && (p.source === "spm" ? x.to.toLowerCase() === String(p.payee) && x.amount === BigInt(String(p.amount)) : x.logIndex === Number(p.logIndex)));
          if (tr) labelled.push({ fact: facts[i]!, tx: tr.tx, transferLogIndex: tr.logIndex });
        });
        const candidates = await boundHistory(client, registry, agentId, identityStart, block);
        payments = groundingTransfers(transfers, await bindingsAtTransferBlocks(client, registry, agentId, transfers, candidates), labelled, paymentTokensOf(CHAINS[chainId]!.usdc));
      } catch (e) {
        payments = { error: String((e as Error).message).split("\n")[0]! };
      }
      const walletAtFeedback = await walletAt(client, registry, agentId, block).catch((e) => ({ error: String((e as Error).message).split("\n")[0]! }));
      const g = groundingFact({ subject: rater, feedback: { ...row, blockNumber: block }, payments, transfersRange: { from: w.from, to: block }, walletAtFeedback, raterController: null, subjectController: null });
      const tm = g.terms as { grounding: string; reason?: string; walletAtFeedback: string };
      counts[tm.grounding]!++;
      cites[tm.grounding]!.push(`${g.cite.block}:${g.cite.tx as Hex}:${g.cite.logIndex} (${tm.reason ?? "grounded"}; ${tm.walletAtFeedback})`);
    }
    console.log(`grounding, chain ${chainId}, blocks ${w.from}..${w.to} (rater transfers read over ${w.from}..feedback block): ${JSON.stringify(counts)}`);
    for (const [k, v] of Object.entries(cites)) for (const c of v) console.log(`  ${k}: ${c}`);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(t().feedbacks.length);
  }, 600_000);
});

describe("GET /read", () => {
  it("Base delegator: facts carry source, label, citation and one-liner; notes state the empty sources", () => {
    const r = reads["8453-0x92397432579b91B6De49f0f14AfF64628912667D"];
    expect(r.chainId).toBe(8453);
    expect(r.selfDealing).toBeNull();
    expect(r.exposure).toBeNull();
    expect(r.notes).toContain("no NablaZ source on chain 8453 (R-S189-1)");
    expect(r.notes).toContain("no Agent Credit Lines lender registered on this chain");
    const sources = new Set(r.facts.map((f: any) => f.source));
    expect(sources).toEqual(new Set(["metamask:delegation", "metamask:redemption", "metamask:delegation_payment"]));
    for (const f of r.facts) {
      expect(f.label).toMatch(/^\((a|b|c|d|e)\) /);
      expect(f.cite).toMatchObject({ chainId: 8453 });
      expect(f.reproduce).toMatch(/^cast /);
      expect(JSON.stringify(f).toLowerCase()).not.toMatch(/"label":"[^"]*\bagent/);
    }
    const reds = runs[8453]!.tables.external_redemptions.filter((x) => x.root_delegator === lc("0x92397432579b91B6De49f0f14AfF64628912667D"));
    expect(r.facts.filter((f: any) => f.source === "metamask:redemption")).toHaveLength(reds.length);
  });

  it("Arbitrum SPM account: the spend is a payment fact labelled (a) per period", () => {
    const r = reads[`42161-${WINDOWS[42161].spmAccount}`];
    const pay = r.facts.filter((f: any) => f.source === "coinbase:spend_permission_payment");
    expect(pay.length).toBeGreaterThan(0);
    for (const f of pay) expect(f.label).toBe("(a) allowance, per period");
  });
});

describe("GET /read: <field>Utc beside every epoch (R-S205-5)", () => {
  it("each epoch-second field in the served facts carries its Utc sibling, computed by the reader", () => {
    let seen = 0;
    const walk = (o: unknown, spm: boolean): void => {
      if (Array.isArray(o)) return o.forEach((x) => walk(x, false));
      if (o === null || typeof o !== "object") return;
      const r = o as Record<string, unknown>;
      if (typeof r.source === "string" && r.terms && typeof r.terms === "object") return walk(r.terms, r.source === "coinbase:spend_permission");
      for (const [k, v] of Object.entries(r)) {
        if ((EPOCH_KEYS as readonly string[]).includes(k) || (spm && (k === "start" || k === "end"))) {
          expect(r, k).toHaveProperty(`${k}Utc`, utcOf(v));
          seen++;
        }
        walk(v, false);
      }
    };
    for (const r of Object.values(reads)) walk(r.facts, false);
    console.log(`R-S205-5: ${seen} epoch fields checked in the served /read facts`);
  });
});

describe.each([42161, 8453] as const)("GET /feed and GET /ready/head, chain %i (R-S213-1, S213 B1)", (chainId) => {
  const t = () => runs[chainId]!.tables;
  const f = () => feeds[chainId]!;
  const items = () => f().pages.flatMap((p) => p.items);

  it("/ready/head is 200 with an empty body once a bounded index has reached its end block", () => {
    expect(f().ready).toEqual({ status: 200, body: "" });
  });

  it("a bad limit or cursor is a 400 with an error, never a page", () => {
    for (const b of f().bad) {
      expect(b.status, b.query).toBe(400);
      expect(JSON.parse(b.body), b.query).toHaveProperty("error");
    }
  });

  it("pages walk the window newest first with no gap or repeat; every page names asOfBlock for the chain", () => {
    for (const p of f().pages) {
      expect(p.asOfBlock).toEqual({ [String(chainId)]: String(WINDOWS[chainId].to) });
      expect(p.items.length).toBeLessThanOrEqual(37);
    }
    const key = (i: any) => [BigInt(i.timestamp), i.chainId, BigInt(i.block), i.logIndex, ["account", "grant", "payment", "grant-seen-at-use", "revocation"].indexOf(i.kind)];
    const all = items();
    for (let k = 1; k < all.length; k++) {
      const a = key(all[k - 1]);
      const b = key(all[k]);
      const j = a.findIndex((x, n) => x !== b[n]);
      expect(j, `items ${k - 1} and ${k} share a key`).toBeGreaterThanOrEqual(0);
      expect(a[j]! > b[j]!, `item ${k} is not older than item ${k - 1}`).toBe(true);
    }
  });

  it("one item per spend permission or delegation and per payment, each from the tables; payments cite both halves", () => {
    const all = items();
    // S251: a permission's kind is the log that first named it; only an approval is a grant.
    const PERMISSION_KINDS = ["grant", "grant-seen-at-use", "revocation"];
    const grants = all.filter((i) => PERMISSION_KINDS.includes(i.kind));
    const firstSeen = new Map(t().external_permissions.map((r) => [`${r.tx_hash}-${r.log_index}`, String(r.first_seen)]));
    for (const g of grants) expect(g.kind).toBe(({ approval: "grant", use: "grant-seen-at-use", redemption: "grant-seen-at-use", revocation: "revocation" } as Record<string, string>)[firstSeen.get(`${g.citations[0].tx}-${g.citations[0].logIndex}`)!]);
    const payments = all.filter((i) => i.kind === "payment");
    expect(all.filter((i) => i.kind === "account")).toEqual([]); // external sources only: no NablaZ record
    expect(grants.length).toBe(t().external_permissions.length);
    expect(payments.length).toBe(t().external_payments.length);
    expect(payments.length).toBeGreaterThan(0);
    const perms = new Map(t().external_permissions.map((r) => [String(r.id), r]));
    for (const p of payments) {
      const row = t().external_payments.find((r) => r.tx_hash === p.citations[1].tx && Number(r.log_index) === p.citations[1].logIndex)!;
      expect(row, JSON.stringify(p)).toBeDefined();
      expect(p.source).toBe(row.source === "spm" ? "coinbase:spend_permission_payment" : "metamask:delegation_payment");
      expect(p.subject).toBe(lc(row.payer));
      expect(p.citations.map((c: any) => c.role)).toEqual(["authorization", "settlement"]);
      const perm = perms.get(`${chainId}-${row.source === "spm" ? "spm" : "dm"}-${lc(row.permission_id)}`);
      if (perm) expect(p.citations[0]).toEqual({ role: "authorization", block: String(perm.block_number), time: String(perm.block_timestamp), tx: perm.tx_hash, logIndex: Number(perm.log_index) });
      else expect(p.citations[0]).toEqual({ role: "authorization", notDeterminable: "not determinable: authorization not indexed" });
    }
    for (const g of grants) expect(["coinbase:spend_permission", "metamask:delegation"]).toContain(g.source);
    for (const i of all) {
      expect(i.timestampUtc).toBe(utcOf(i.timestamp));
      expect(i.chainId).toBe(chainId);
    }
  });

  it("no amount field and no count or total anywhere in the response", () => {
    const keys = new Set<string>();
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (o === null || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o)) {
        keys.add(k);
        walk(v);
      }
    };
    walk(f().pages);
    for (const k of keys) expect(k, k).not.toMatch(/amount|value|principal|fee|count|total|sum|share/i);
  });
});

// The canonical-lineage check (ProtocolConfig.currentAccountImpl() at the head) reads live state: it is a monitor, in
// test/monitor/lineage.monitor.test.ts (R-S221-3).
