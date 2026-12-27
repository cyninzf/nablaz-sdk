// Makes src/token-upgrades.ts again from the chain and fails if it differs: every block in which a listed token's proxy
// emitted its upgrade event, from the token's creation to one fixed block per chain.
//
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/token-upgrades.ts <sources.json>          checks
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/token-upgrades.ts <sources.json> --write  writes,
//     through the last block both nodes call final
//
// sources.json is kept out of the repository. Per chain id: "logs", two RPC nodes of different operators, each with "url",
// "range" (the most blocks it takes in one request), "perMinute" (the most requests it allows) and "one" (true if it takes
// that range for one token at a time only); "state", RPC nodes that have old state, and "stateFrom", the first block they
// have it for (default 0); with --write, "through" to fix the last block. "answers" is a file that keeps the finished
// ranges, so a run that broke off goes on; without it every range is asked again. Prints no URL.
//
// A token is in the file only if both hold:
//   (a) both nodes give the same events: block, log index, transaction and implementation;
//   (b) the events link up with the proxy's slot: at the end of each event's block the slot holds the event's
//       implementation; it still holds it one block before the next event; and at the fixed block it holds the last one.
//       Before the first event it holds what it held at creation, or at the first block with state, where the list then starts.
// A token that fails either, or whose chain has no sources, is left out, named, and keeps the one-block check
// (src/standard-tokens.ts). What this cannot see: upgrades that BOTH nodes left out and that end on the same code again.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { getAddress, type Address, type Hex } from "viem";
import { STANDARD_TOKENS, type StandardToken } from "../src/standard-tokens.ts";
import { TOKEN_UPGRADES, UPGRADES_THROUGH, type TokenUpgrades } from "../src/token-upgrades.ts";

type Node = { url: string; range: number; perMinute: number; one?: boolean };
type Source = { logs: [Node, Node]; state: string[]; stateFrom?: number; through?: number };
type Event = { token: string; block: number; index: number; tx: string; implementation: Address };
const [file, flag] = process.argv.slice(2);
if (!file || (flag !== undefined && flag !== "--write")) throw new Error("usage: token-upgrades.ts <sources.json> [--write]");
const sources = JSON.parse(readFileSync(file, "utf8")) as Partial<Record<string, Source>> & { answers?: string };
const kept = new Map<string, Event[]>();
if (sources.answers && existsSync(sources.answers)) for (const l of readFileSync(sources.answers, "utf8").split("\n").filter(Boolean)) kept.set(...(JSON.parse(l) as [string, Event[]]));
const hex = (n: number) => ("0x" + n.toString(16)) as Hex;
const word = (w: string) => getAddress(("0x" + w.slice(-40)) as Hex);
const key = (e: Event) => [e.block, e.index, e.tx, e.implementation].join(" ");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc(urls: string | string[], method: string, params: unknown[], turn: () => Promise<unknown> = async () => {}): Promise<unknown> {
  const list = [urls].flat();
  let why = "";
  for (let i = 0; i < 25; i++) {
    let wait = Math.min(1_000 * 2 ** i, 60_000);
    await turn();
    try {
      const r = await fetch(list[i % list.length]!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(40_000) });
      wait = Math.max(wait, 1_000 * Number(r.headers.get("retry-after") ?? 0));
      const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
      if (j.result !== undefined && j.result !== null) return j.result;
      why = r.status === 429 ? "too many requests" : (j.error?.message ?? "no result");
    } catch (e) {
      why = (e as Error).name;
    }
    if (i === 4) console.error("asked 5 times: " + method + ": " + why.replace(/https?:\S+/g, "<url>"));
    await pause(wait);
  }
  throw new Error(method + " did not answer: " + why.replace(/https?:\S+/g, "<url>"));
}

/** Each upgrade event names the new implementation first: in topic 1 where it is indexed, else in the data. */
const implementationOf = (topics: string[], data: string) => word(topics[1] ?? data.slice(0, 66));

async function eventsFrom(name: string, node: Node, tokens: StandardToken[], through: number): Promise<Map<string, Event[]>> {
  const out = new Map(tokens.map((t) => [t.token.toLowerCase(), [] as Event[]]));
  const groups = node.one ? tokens.map((t) => [t]) : [tokens];
  const asks = groups.flatMap((group) => Array.from({ length: Math.ceil((through + 1) / node.range) }, (_, i) => ({ group, from: i * node.range })));
  // Never faster than the node allows, tries again included.
  let next = 0;
  const turn = () => pause((next = Math.max(Date.now(), next + 60_000 / node.perMinute)) - Date.now());
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let ask = asks.shift(); ask !== undefined; ask = asks.shift()) {
        const { group, from } = ask;
        const to = Math.min(through, from + node.range - 1);
        const id = [name, group.map((t) => t.symbol + t.token.slice(0, 6)).join(), from, to].join(" ");
        let events = kept.get(id);
        if (!events) {
          const logs = (await rpc(node.url, "eth_getLogs", [{ address: group.map((t) => t.token), topics: [[...new Set(group.map((t) => t.upgradeTopic))]], fromBlock: hex(from), toBlock: hex(to) }], turn)) as { address: string; topics: string[]; data: string; blockNumber: string; logIndex: string; transactionHash: string }[];
          events = logs.map((l) => ({ token: l.address.toLowerCase(), block: Number(l.blockNumber), index: Number(l.logIndex), tx: l.transactionHash, implementation: implementationOf(l.topics, l.data) }));
          if (sources.answers) appendFileSync(sources.answers, JSON.stringify([id, events]) + "\n");
        }
        for (const e of events) out.get(e.token)!.push(e);
      }
    }),
  );
  return out;
}

const sorted = (l: Event[]) => [...new Map(l.map((e) => [key(e), e])).values()].sort((a, b) => a.block - b.block || a.index - b.index);

async function prove(s: Source, t: StandardToken, a: Event[], b: Event[], through: number): Promise<{ row: TokenUpgrades; line: string }> {
  if (JSON.stringify(a.map(key)) !== JSON.stringify(b.map(key))) throw new Error("(a) the nodes differ: " + a.length + " and " + b.length + " events");
  const slotAt = async (block: number) => word((await rpc(s.state, "eth_getStorageAt", [t.token, t.implementationSlot, hex(block)])) as string);
  const hasCode = async (block: number) => ((await rpc(s.state, "eth_getCode", [t.token, hex(block)])) as string) !== "0x";
  // The creation block: the first with code. An event before it would be another contract's.
  const oldest = s.stateFrom ?? 0;
  let low = oldest;
  let high = Math.max(oldest, a[0]?.block ?? through);
  if (!(await hasCode(high))) throw new Error("no code at the first event");
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (await hasCode(mid)) high = mid;
    else low = mid + 1;
  }
  const from = low;
  const older = a.filter((e) => e.block < from);
  // One block can hold more than one event; the slot at its end is the last one's.
  const steps = a.filter((e, i) => e.block >= from && a[i + 1]?.block !== e.block);
  const first = await slotAt(from);
  if (older.length && older.at(-1)!.implementation !== first) throw new Error("(b) at block " + from + " the slot holds " + first + ", not the last older event's");
  let now = first;
  let reads = 1;
  for (const e of steps) {
    if (e.block > from) {
      const before = await slotAt(e.block - 1);
      if (before !== now) throw new Error("(b) before block " + e.block + " the slot holds " + before + ", not " + now);
      reads++;
    }
    const after = await slotAt(e.block);
    if (after !== e.implementation) throw new Error("(b) after block " + e.block + " the slot holds " + after + ", not " + e.implementation);
    now = after;
    reads++;
  }
  const end = await slotAt(through);
  if (end !== now) throw new Error("(b) at block " + through + " the slot holds " + end + ", not " + now);
  const line = "  " + t.symbol + " " + t.token + ": " + (from === oldest && oldest > 0 ? "older than block " : "created ") + from + ", " + a.length + " events" + (older.length ? " (" + older.length + " older)" : "") + ", " + (reads + 1) + " slot reads agree" + (now === t.implementation ? "; runs the listed code's address" : "; RUNS ANOTHER ADDRESS than the listed one");
  const row = { chainId: t.chainId, token: t.token, from, first, upgrades: steps.map((e) => [e.block, e.implementation] as const) };
  return { row, line };
}

const through: Record<number, number> = {};
const chainIds = [...new Set(STANDARD_TOKENS.map((t) => t.chainId))];
const perChain = await Promise.all(
  chainIds.map(async (chainId) => {
    const s = sources[chainId];
    const tokens = STANDARD_TOKENS.filter((t) => t.chainId === chainId && t.upgradeTopic !== null);
    if (!s) {
      console.log("chain " + chainId + ": no sources given; not listed, so " + tokens.map((t) => t.symbol + " " + t.token).join(", ") + " keep the one-block check");
      return [];
    }
    const finals = await Promise.all(s.logs.map(async (n) => Number(((await rpc(n.url, "eth_getBlockByNumber", ["finalized", false])) as { number: string }).number)));
    const last = flag ? (s.through ?? Math.min(...finals)) : UPGRADES_THROUGH[chainId]!;
    if (last > Math.min(...finals)) throw new Error("block " + last + " of chain " + chainId + " is not final yet");
    through[chainId] = last;
    const [a, b] = await Promise.all(s.logs.map((n, i) => eventsFrom(chainId + " " + i, n, tokens, last)));
    const proven: TokenUpgrades[] = [];
    const lines = ["chain " + chainId + ", through block " + last];
    for (const t of tokens) {
      const k = t.token.toLowerCase();
      try {
        const p = await prove(s, t, sorted(a!.get(k)!), sorted(b!.get(k)!), last);
        proven.push(p.row);
        lines.push(p.line);
      } catch (e) {
        lines.push("  " + t.symbol + " " + t.token + ": NOT PROVEN, " + (e as Error).message);
      }
    }
    console.log(lines.join("\n"));
    return proven;
  }),
);
const proven = perChain.flat();
const left = STANDARD_TOKENS.filter((t) => t.upgradeTopic !== null).length - proven.length;

if (flag) {
  const rows = proven.map((p) => "  { chainId: " + p.chainId + ", token: " + JSON.stringify(p.token) + ", from: " + p.from + ", first: " + JSON.stringify(p.first) + ", upgrades: [" + p.upgrades.map(([b, i]) => "[" + b + ", " + JSON.stringify(i) + "]").join(", ") + "] },");
  const text = readFileSync(new URL("../src/token-upgrades.ts", import.meta.url), "utf8");
  const head = text.slice(0, text.indexOf("export const UPGRADES_THROUGH"));
  writeFileSync(
    new URL("../src/token-upgrades.ts", import.meta.url),
    head + "export const UPGRADES_THROUGH: Readonly<Record<number, number>> = " + JSON.stringify(Object.fromEntries(chainIds.map((c) => [c, through[c]]))).replace(/"/g, "").replace(/([:,])/g, "$1 ").replace("{", "{ ").replace("}", " }") + ";\n\n" + "export const TOKEN_UPGRADES: readonly TokenUpgrades[] = [\n" + rows.join("\n") + "\n];\n",
  );
  console.log("written: " + proven.length + " tokens; not proven: " + left);
} else {
  const same = JSON.stringify(proven) === JSON.stringify(TOKEN_UPGRADES);
  console.log(same ? "src/token-upgrades.ts is what the chain says: " + proven.length + " tokens" : "src/token-upgrades.ts DIFFERS from the chain");
  if (!same) process.exitCode = 1;
}
