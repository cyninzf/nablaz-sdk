import { createConfig, factory } from "ponder";
import { getAbiItem, parseAbi } from "viem";
import { enabledChains, externalStart, hasExternal, hasNabla, nablaStart, recordV2Start, recordV3Start, sourcesOn, type EnabledChain, type ExternalSource, type NablaContracts } from "./src/chains";
import { DelegationManagerAbi } from "./src/delegation";
import { indexerTransport, rpcUrls } from "./src/rpc";
import { AgentCreditLineAbi, IdentityRegistryAbi, ReputationRegistryAbi, SpendPermissionManagerAbi } from "./src/external-abis";
import { NablaRecordV3Abi } from "./src/record-v3";
import { AccountRegistryV6Abi, NablaAccountFactoryPermanentAbi, NablaRecordAbi, NablaRecordV2Abi } from "@nablaz/sdk/abis";

// Every source is parameterized by chain (src/chains.ts). Only enabled chains are configured; a NablaZ
// source is registered only on chains that have one (R-S189-1).
// Optional overrides, used by the tests: READER_START_BLOCK, READER_END_BLOCK, READER_PGLITE_DIR,
// READER_CHAINS (chain ids, comma-separated), READER_SOURCES ("nabla", "external" or both, comma-separated),
// READER_EXTERNAL_FROM (src/chains.ts).
// RPC: two URLs per chain, routed by src/rpc.ts (R-S192-8). Base polls every 2 s (POLLING_MS), a polling interval,
// not Base's block time: that is ~0.2 s as measured (S213 A1), so one poll spans ~10 Base blocks. Arbitrum keeps
// Ponder's 1 s default, since Ponder fetches every new block individually there and a longer interval saves no calls.
// Database: Postgres when DATABASE_URL is set (the hosted instance), else PGlite. On Postgres, every connection
// Ponder opens sets its own session memory at startup (R-S212-4), never the cluster's configuration (R-S204-2):
// the index rebuild a resume runs is where the 1 GB database ran out of memory (S211). The startup parameter
// needs the direct host (DATABASE_URL); a PgBouncer pool refuses it. Ponder's readonly pool (the API) sets its
// own work_mem after connecting, which overrides the one here. Not in the build id: Ponder hashes only the
// config's ordering, contracts, accounts and blocks.
// S259 B3: every connection of all four pools (admin, user, readonly, sync; Ponder spreads poolConfig into each,
// database/index.ts) also gets POOL_LIVENESS. TCP keepAlive, so a connection whose network path died while it sat idle
// (Ponder holds one transaction open across a whole batch, chain calls included) is found dead by the kernel instead
// of on the next write; a connect timeout, so neither a new connection nor a wait for a free pool slot hangs forever;
// a maximum lifetime, so no connection lives on indefinitely (pg-pool closes it when released, never mid-transaction).
// Ponder's own idle_in_transaction_session_timeout (1 hour, utils/pg.ts) is kept: it is above the longest legitimate
// batch transaction (about 3 minutes measured on V3, S259 A3).
// USDC Transfer is not indexed wholesale: the redemption handler reads the tx receipt (R-S189-5).

const UpgradedAbi = parseAbi(["event Upgraded(address indexed implementation)"]);
const UsdcAbi = parseAbi(["event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"]);

const factoryCreated = getAbiItem({ abi: NablaAccountFactoryPermanentAbi, name: "AccountCreated" });
const registryCreated = getAbiItem({ abi: AccountRegistryV6Abi, name: "AccountCreated" });

const envBlock = (name: string) => {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : Number(v);
};
const startOverride = envBlock("READER_START_BLOCK");
const endOverride = envBlock("READER_END_BLOCK");

const chainsOn = enabledChains();
// Polygon PoS: ~2 s blocks; one poll per block, like Base's interval (R-S221-8 #2 steady-state basis).
// OP Mainnet: 2 s blocks (S230 re-read window: 1,296,000 blocks in 30 days). Linea: Base's 2 s interval (S230 chain
// join; its block time was not measured).
const POLLING_MS: Record<number, number> = { 8453: 2_000, 137: 2_000, 10: 2_000, 59144: 2_000 };

/**
 * S259 B3: node-postgres options on every pool connection (see the header). keepAliveInitialDelayMillis 30 s: the first
 * probe after 30 s idle; the kernel's interval and count then apply (Linux defaults 75 s x 9, so a dead path is found
 * in about 12 minutes, under the stall alarm's 20, src/api/stall-watch.ts). connectionTimeoutMillis 60 s: a connect,
 * or a wait for a free slot, that takes longer fails and is retried by Ponder instead of hanging. maxLifetimeSeconds
 * 1800: a connection is replaced after 30 minutes, when it is next released.
 */
export const POOL_LIVENESS = { keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 60_000, maxLifetimeSeconds: 1_800 } as const;
const sources = sourcesOn();

/** One entry per chain that `pick` accepts; each with its own start block unless overridden. */
function on<T extends object>(pick: (c: EnabledChain) => boolean, build: (c: EnabledChain) => T, start: (c: EnabledChain) => number) {
  return Object.fromEntries(
    chainsOn
      .filter(pick)
      .map((c) => [c.name, { ...build(c), startBlock: startOverride ?? start(c), ...(endOverride ? { endBlock: endOverride } : {}) }]),
  );
}
const nablaOn = (c: EnabledChain) => sources.has("nabla") && hasNabla(c);
/**
 * NablaRecordV2 starts at its own deploy block, after the other NablaZ sources. A window that ends before it
 * (READER_END_BLOCK, e.g. the fork tests' pre-G1 range) leaves V2 out on that chain: Ponder refuses start > end.
 */
const recordV2On = (c: EnabledChain) =>
  nablaOn(c) && (endOverride === undefined || (startOverride ?? recordV2Start(c)!) <= endOverride);
/** NablaRecordV3 (record-v3.md §7 R1), the same window rule as V2. Arbitrum only (src/chains.ts, RECORD_V3_ARBITRUM). */
const recordV3On = (c: EnabledChain) =>
  nablaOn(c) && (endOverride === undefined || (startOverride ?? recordV3Start(c)!) <= endOverride);
const externalOn = () => sources.has("external");
/** An external source, on every enabled chain that carries it (Polygon: DelegationManager only, R-S221-8). */
function external<S extends Exclude<ExternalSource, "creditLineLenders">>(source: S) {
  return on(
    // A window that ends before the source's start (READER_END_BLOCK; e.g. a Base window below the EIP-3009 rail's
    // 66,158,097) leaves it out on that chain: Ponder refuses start > end.
    (c) => externalOn() && hasExternal(c, source) && (endOverride === undefined || (startOverride ?? externalStart(c, source)!) <= endOverride),
    (c) => ({ address: c.external[source]! }),
    (c) => externalStart(c, source)!,
  );
}
type NablaChain = EnabledChain & { nabla: NablaContracts };
function perChain<T extends object>(build: (c: NablaChain) => T) {
  return on(nablaOn, (c) => build(c as NablaChain), (c) => nablaStart(c)!);
}

export default createConfig({
  ordering: "omnichain",
  database: process.env.DATABASE_URL
    ? { kind: "postgres", poolConfig: { options: "-c maintenance_work_mem=32MB -c max_parallel_maintenance_workers=0 -c work_mem=16MB", ...POOL_LIVENESS } }
    : { kind: "pglite", directory: process.env.READER_PGLITE_DIR ?? ".ponder/pglite" },
  chains: Object.fromEntries(
    chainsOn.map((c) => [c.name, { id: c.chainId, rpc: indexerTransport(rpcUrls(c), {}, c.name), ...(POLLING_MS[c.chainId] ? { pollingInterval: POLLING_MS[c.chainId] } : {}) }]),
  ),
  contracts: {
    NablaRecord: {
      abi: NablaRecordAbi,
      chain: perChain((c) => ({ address: c.nabla.NablaRecord })),
    },
    // G1-A (R-S221-4): the second record address. RecordEntry's topic0 equals v1's, so both feed record_entries
    // through one handler (src/index.ts), merged per subject; ConsentRegistered / ConsentRevoked are V2's own.
    NablaRecordV2: {
      abi: NablaRecordV2Abi,
      chain: on(recordV2On, (c) => ({ address: (c as NablaChain).nabla.NablaRecordV2 }), (c) => recordV2Start(c)!),
    },
    // Record V3 (S248): the second emitter beside V2, not a successor. RecordEntryV3 has its own topic0 and 32-byte
    // ids, so it has its own decoder (src/index.ts) into the same record_entries rows, joined per subject.
    NablaRecordV3: {
      abi: NablaRecordV3Abi,
      chain: on(recordV3On, (c) => ({ address: (c as NablaChain).nabla.NablaRecordV3 }), (c) => recordV3Start(c)!),
    },
    AccountFactory: {
      abi: NablaAccountFactoryPermanentAbi,
      chain: perChain((c) => ({ address: c.nabla.NablaAccountFactoryPermanent })),
    },
    AccountRegistry: {
      abi: AccountRegistryV6Abi,
      chain: perChain((c) => ({ address: c.nabla.AccountRegistryV6 })),
    },
    // ERC-1967 Upgraded on every account proxy, discovered from either AccountCreated.
    AccountProxyViaFactory: {
      abi: UpgradedAbi,
      chain: perChain((c) => ({
        address: factory({
          address: c.nabla.NablaAccountFactoryPermanent,
          event: factoryCreated,
          parameter: "account",
        }),
      })),
    },
    AccountProxyViaRegistry: {
      abi: UpgradedAbi,
      chain: perChain((c) => ({
        address: factory({ address: c.nabla.AccountRegistryV6, event: registryCreated, parameter: "account" }),
      })),
    },
    // USDC AuthorizationUsed, all authorizers; the handler keeps only vaults discovered from
    // PAY_AUTHORIZED. A vault is never the emitter, so a Ponder factory cannot narrow this filter.
    Usdc: {
      abi: UsdcAbi,
      chain: perChain((c) => ({ address: c.usdc! })),
    },

    // ── External sources (s3 §6.4c), every enabled chain that carries them ──
    SpendPermissionManager: {
      abi: SpendPermissionManagerAbi,
      chain: external("SpendPermissionManager"),
    },
    DelegationManager: {
      abi: DelegationManagerAbi,
      chain: external("DelegationManager"),
    },
    // ERC-8004 (R-D2B-2): NewFeedback, and the agentWallet history from MetadataSet (other keys are skipped by
    // the handler).
    ReputationRegistry: {
      abi: ReputationRegistryAbi,
      chain: external("ReputationRegistry"),
    },
    IdentityRegistry: {
      abi: IdentityRegistryAbi,
      chain: external("IdentityRegistry"),
    },
    // The EIP-3009 rail (S243 rulings 2–3): every USDC AuthorizationUsed on a chain that carries it (Base, from
    // 66,158,097). A rail source, not an x402 one: the handler keeps every authorizer and records the chain-provable
    // path (src/derive.ts railSettlement). The NablaZ vault source above (Usdc) is Arbitrum's and is unchanged.
    Eip3009Rail: {
      abi: UsdcAbi,
      chain: external("Eip3009Rail"),
    },
    // Agent Credit Lines: registered only on chains with a configured lender. None today (R-S189-6: the
    // decoder and its fixtures ship anyway; a source with nothing indexed says "nothing indexed", R-S190-5).
    CreditLine: {
      abi: AgentCreditLineAbi,
      chain: on(
        (c) => externalOn() && hasExternal(c, "creditLineLenders"),
        (c) => ({ address: c.external.creditLineLenders }),
        (c) => externalStart(c, "creditLineLenders")!,
      ),
    },
  },
});
