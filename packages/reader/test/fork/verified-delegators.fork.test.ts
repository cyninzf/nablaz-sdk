// One test for each verified-account row of Polygon and Linea (src/verified-delegators.ts): on a fork of the chain at a
// fixed block, the contract has the listed code, version and manager; an account on that code, redeemed through the real
// DelegationManager, moves exactly the amount its permission lists, and the reader's own rules name the permission on
// that payment; a call it cannot make reverts; one in try mode names nothing; and only the manager may hand it a call.
//
// Off unless READER_FORK_TOKENS=on, as standard-tokens.fork.test.ts is: the CI fork job does not set these chains' RPC
// variables. Once on it does not skip: a variable that is not set fails.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { concat, createPublicClient, encodeAbiParameters, encodeFunctionData, getAddress, http, keccak256, numberToHex, pad, parseAbi, parseAbiParameters, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAINS } from "../../src/chains";
import { wholeTxEvidence } from "../../src/counted-match";
import { REDEEMED_DELEGATION_TOPIC, ROOT_AUTHORITY, TRANSFER_TOPIC, assignBatchTransfers, type Caveat, type ReceiptLogLike } from "../../src/delegation";
import { STANDARD_TOKENS, assignmentEvidenceForTx } from "../../src/standard-tokens";
import { DELEGATION_MANAGER, ERC1967_IMPLEMENTATION_SLOT, PINNED_PROXY, VERIFIED_DELEGATORS, type VerifiedDelegator } from "../../src/verified-delegators";
import { resetR11, verifyRoots } from "../../src/verified-root";
import { exactExecution } from "../unit/dm-builders";
import rootEvidence from "../fixtures/s253-root-evidence.json" with { type: "json" };
import { startAnvil, type Anvil } from "./harness";

const ON = process.env.READER_FORK_TOKENS === "on";
/** The last block of 2026-12-25 UTC on each chain. */
const FORK_BLOCK: Record<number, number> = { 137: 99_691_778, 59144: 32_994_337 };
const ROWS = VERIFIED_DELEGATORS.filter((r) => r.chainId in FORK_BLOCK);
/** The pinned proxy's code, from its recorded root on Base. */
const PROXY_CODE = Object.entries((rootEvidence as { reads: Record<string, unknown> }).reads).find(([k, v]) => k.startsWith("getCode:") && k.includes(PINNED_PROXY.seenAt.root.toLowerCase()) && keccak256(v as Hex) === PINNED_PROXY.codeHash)?.[1] as Hex;

const ACCOUNT = parseAbi([
  "function VERSION() view returns (string)",
  "function delegationManager() view returns (address)",
  "function executeFromExecutor(bytes32 mode, bytes executionCalldata) payable returns (bytes[])",
]);
const INIT_HYBRID = parseAbi(["function initialize(address owner, string[] keyIds, uint256[] xValues, uint256[] yValues)"]);
const INIT_MULTISIG = parseAbi(["function initialize(address[] signers, uint256 threshold)"]);
const REDEEM = parseAbi(["function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)"]);
const CONTEXT = parseAbiParameters("(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]");
const ERC20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const TYPES = {
  Delegation: [
    { name: "delegate", type: "address" },
    { name: "delegator", type: "address" },
    { name: "authority", type: "bytes32" },
    { name: "caveats", type: "Caveat[]" },
    { name: "salt", type: "uint256" },
  ],
  Caveat: [
    { name: "enforcer", type: "address" },
    { name: "terms", type: "bytes" },
  ],
} as const;
const DEFAULT: Hex = `0x${"00".repeat(32)}`;
const TRY: Hex = `0x0001${"00".repeat(30)}`;
const REDEEMER = getAddress("0x00000000000000000000000000000000a11ce004");
const PAYEE = getAddress("0x00000000000000000000000000000000a11ce005");
const HAS = 1_000_000n;
const PAID = 123_457n;

it("the six rows this file runs, and the pinned proxy's code", () => {
  expect(ROWS.map((r) => `${r.chainId} ${r.name}`)).toEqual([137, 59144].flatMap((c) => ["EIP7702StatelessDeleGator", "HybridDeleGator", "MultiSigDeleGator"].map((n) => `${c} ${n}`)));
  expect(keccak256(PROXY_CODE)).toBe(PINNED_PROXY.codeHash);
});

for (const chainId of [...new Set(ROWS.map((r) => r.chainId))])
  describe.skipIf(!ON)(`listed account codes on ${CHAINS[chainId]!.name}, forked at ${FORK_BLOCK[chainId]}`, () => {
    const usdc = STANDARD_TOKENS.find((t) => t.chainId === chainId && t.symbol === "USDC")!.token;
    let anvil: Anvil;
    let c: ReturnType<typeof createPublicClient>;
    const raw = (method: string, params: unknown[]) => c.request({ method, params } as never) as Promise<any>;
    const send = async (from: Address, to: Address, data: Hex) => {
      const hash = (await raw("eth_sendTransaction", [{ from, to, data, gas: "0x1e8480" }])) as Hex;
      return c.waitForTransactionReceipt({ hash, pollingInterval: 200 });
    };
    const balance = (a: Address) => c.readContract({ address: usdc, abi: ERC20, functionName: "balanceOf", args: [a] });
    beforeAll(async () => {
      anvil = await startAnvil(FORK_BLOCK[chainId]!, process.env[CHAINS[chainId]!.rpcEnv]);
      c = createPublicClient({ transport: http(anvil.url, { timeout: 120_000, retryCount: 0 }) });
      for (const a of [REDEEMER, DELEGATION_MANAGER]) {
        await raw("anvil_setBalance", [a, numberToHex(10n ** 18n)]);
        await raw("anvil_impersonateAccount", [a]);
      }
    });
    afterAll(async () => void (await anvil?.stop()));

    /** A fresh account on the row's code, holding HAS of the chain's USDC, and the key that signs for it. */
    async function account(r: VerifiedDelegator) {
      const signer = privateKeyToAccount(generatePrivateKey());
      if (r.pointer === "eip7702-designator") {
        await raw("anvil_setCode", [signer.address, concat(["0xef0100", r.implementation])]);
        await raw("anvil_dealERC20", [signer.address, usdc, numberToHex(HAS)]);
        return { address: signer.address, signer };
      }
      const address = privateKeyToAccount(generatePrivateKey()).address;
      await raw("anvil_setCode", [address, PROXY_CODE]);
      await raw("anvil_setStorageAt", [address, ERC1967_IMPLEMENTATION_SLOT, pad(r.implementation, { size: 32 })]);
      const init = r.name === "HybridDeleGator" ? encodeFunctionData({ abi: INIT_HYBRID, args: [signer.address, [], [], []] }) : encodeFunctionData({ abi: INIT_MULTISIG, args: [[signer.address], 1n] });
      expect((await send(REDEEMER, address, init)).status).toBe("success");
      await raw("anvil_dealERC20", [address, usdc, numberToHex(HAS)]);
      return { address, signer };
    }
    const pay = (amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [PAYEE, amount] });
    const single = (amount: bigint) => concat([usdc, numberToHex(0n, { size: 32 }), pay(amount)]);

    /** One signed permission of the account to REDEEMER, redeemed through the manager. */
    async function redeem(a: Awaited<ReturnType<typeof account>>, amount: bigint, mode: Hex, caveats: Caveat[]) {
      const d = { delegate: REDEEMER, delegator: a.address, authority: ROOT_AUTHORITY, caveats, salt: BigInt(generatePrivateKey()) };
      const signature = await a.signer.signTypedData({ domain: { name: "DelegationManager", version: "1", chainId, verifyingContract: DELEGATION_MANAGER }, types: TYPES, primaryType: "Delegation", message: d });
      const input = encodeFunctionData({ abi: REDEEM, args: [[encodeAbiParameters(CONTEXT, [[{ ...d, signature }]])], [mode], [single(amount)]] });
      return { input, receipt: await send(REDEEMER, DELEGATION_MANAGER, input) };
    }
    /** What the reader stores for the transaction: its verdict on the account, and each payment's assignment. */
    async function read({ input, receipt }: Awaited<ReturnType<typeof redeem>>, root: Address) {
      resetR11();
      const logs: ReceiptLogLike[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
      const tx = { hash: receipt.transactionHash, to: receipt.to, input };
      const block = { number: receipt.blockNumber, hash: receipt.blockHash };
      const verdicts = await verifyRoots(c as never, { chainId, manager: DELEGATION_MANAGER, blockNumber: block.number, blockHash: block.hash, tx, logs });
      const evidence = await assignmentEvidenceForTx(c as never, chainId, block, { hash: tx.hash, from: receipt.from }, logs);
      const at = logs.find((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC)!.logIndex;
      const { assignments } = assignBatchTransfers(logs, DELEGATION_MANAGER, at, undefined, undefined, {
        ...evidence,
        rootCheck: (x) => verdicts.get(x.toLowerCase())!,
        whole: wholeTxEvidence({ ...tx, status: receipt.status, logsBloom: receipt.logsBloom }, logs, DELEGATION_MANAGER),
      });
      return { verdict: verdicts.get(root.toLowerCase()), payments: assignments.map((p) => [p.transfer.to, p.transfer.amount, p.assignment]) };
    }

    for (const r of ROWS.filter((x) => x.chainId === chainId))
      it(`${r.name} (${r.codeHash.slice(0, 10)}…): moves exactly what is listed, or reverts, and only for the manager`, async () => {
        expect(keccak256((await c.getCode({ address: r.implementation }))!)).toBe(r.codeHash);
        const view = (functionName: "VERSION" | "delegationManager") => c.readContract({ address: r.implementation, abi: ACCOUNT, functionName });
        expect([await view("VERSION"), await view("delegationManager")]).toEqual(["1.3.0", DELEGATION_MANAGER]);

        const a = await account(r);
        const paid = await redeem(a, PAID, DEFAULT, [exactExecution(usdc, PAYEE, PAID)]);
        expect(paid.receipt.status).toBe("success");
        expect(paid.receipt.logs.filter((l) => l.topics[0] === TRANSFER_TOPIC)).toHaveLength(1);
        expect(await balance(a.address)).toBe(HAS - PAID);
        expect(await read(paid, a.address)).toEqual({ verdict: { pass: true }, payments: [[PAYEE, PAID, "terms"]] });

        // More than it holds: the redemption reverts, with no log and nothing moved; it never reports a call not made.
        const over = await redeem(a, HAS, DEFAULT, [exactExecution(usdc, PAYEE, HAS)]);
        expect([over.receipt.status, over.receipt.logs.length]).toEqual(["reverted", 0]);

        // Try mode: the same failure is swallowed, the redemption's event is there, and the reader reads no terms.
        const tried = await redeem(a, HAS, TRY, []);
        expect(tried.receipt.status).toBe("success");
        expect(await read(tried, a.address)).toMatchObject({ verdict: { pass: false, reason: "try-mode" }, payments: [] });

        // Only the manager may hand the account a call.
        const direct = (amount: bigint) => encodeFunctionData({ abi: ACCOUNT, functionName: "executeFromExecutor", args: [DEFAULT, single(amount)] });
        expect((await send(REDEEMER, a.address, direct(1n))).status).toBe("reverted");
        expect((await send(DELEGATION_MANAGER, a.address, direct(1n))).status).toBe("success");
        expect(await balance(a.address)).toBe(HAS - PAID - 1n);
      });
  });
