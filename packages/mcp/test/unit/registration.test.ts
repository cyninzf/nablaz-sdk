// The registration surfaces (S201): the ERC-8004 registration file served by the front at
// GET /.well-known/agent-registration.json (EIP-8004's own path, R-S201-6), byte for byte from packages/mcp/static/, and server.json for the
// MCP Registry. Every other /.well-known path stays 404. The registry address is compared with the committed
// generated file (S186-L1/L2: copied, never typed). The prose fields follow the copy discipline (DoR §10).

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MCP_PATH, REGISTRATION_PATH, readHttpServer } from "../../src/http.ts";
import { readServer } from "../../src/server.ts";
import erc8004 from "../../../reader/src/generated/erc8004.json";

const FILE = readFileSync(new URL("../../static/agent-registration.json", import.meta.url));
const SERVER_JSON = JSON.parse(readFileSync(new URL("../../../../server.json", import.meta.url), "utf8")) as Record<string, unknown>;
/** The registration-v1 type string, as EIP-8004 states it (fetched from eips.ethereum.org, S201). */
const EIP_8004_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

const server = readHttpServer({ readerUrl: "http://127.0.0.1:1" });
let base = "";
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("GET /.well-known/agent-registration.json", () => {
  it("(a) 200, application/json, and the body is the committed file, byte for byte", async () => {
    expect(REGISTRATION_PATH).toBe("/.well-known/agent-registration.json");
    const r = await fetch(`${base}/.well-known/agent-registration.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(Buffer.from(await r.arrayBuffer()).equals(FILE)).toBe(true);
  });

  it("(b) type is the EIP string; registrations[0] binds agentId 1650 to the generated 42161 IdentityRegistry", async () => {
    const body = (await (await fetch(`${base}/.well-known/agent-registration.json`)).json()) as {
      type: string;
      registrations: { agentId: number; agentRegistry: string }[];
    };
    expect(body.type).toBe(EIP_8004_TYPE);
    expect(body.registrations).toHaveLength(1);
    expect(body.registrations[0]!.agentId).toBe(1650);
    expect(body.registrations[0]!.agentRegistry).toBe(`eip155:42161:${erc8004.chains["42161"].IdentityRegistry}`);
  });

  it("(c) every other /.well-known path is 404", async () => {
    for (const p of ["/.well-known/", "/.well-known/anything-else", "/.well-known/agent-registration.json/x", "/.well-known/AGENT-REGISTRATION.JSON"]) {
      expect((await fetch(`${base}${p}`)).status, p).toBe(404);
    }
  });

  it("the superseded path is 404, not a redirect (it was never published)", async () => {
    const r = await fetch(`${base}/.well-known/erc8004-registration.json`, { redirect: "manual" });
    expect(r.status).toBe(404);
  });

  it("only GET serves it", async () => {
    expect((await fetch(`${base}/.well-known/agent-registration.json`, { method: "POST" })).status).toBe(404);
  });
});

describe("the MCP handshake name and version are server.json's", () => {
  it("serverInfo at initialize, over Streamable HTTP and over a direct transport", async () => {
    const http = new Client({ name: "t", version: "0" });
    await http.connect(new StreamableHTTPClientTransport(new URL(`${base}${MCP_PATH}`)));
    const direct = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([readServer().connect(b), direct.connect(a)]);
    try {
      const want = { name: SERVER_JSON.name, version: SERVER_JSON.version };
      for (const c of [http, direct]) expect(c.getServerVersion()).toMatchObject(want);
    } finally {
      await http.close();
      await direct.close();
    }
  });
});

describe("copy discipline in both files (DoR §10)", () => {
  // Banned as self-description, "first"/"only", "integrated with", and chain names in prose. Machine-readable
  // identifiers (eip155:42161, URLs) are data, not prose: only the prose fields are checked.
  const BANNED = [/\bscore\b/i, /trust score/i, /reputation/i, /receipts?/i, /credit bureau/i, /proven income/i, /\bdeposit/i, /\bfirst\b/i, /\bonly\b/i, /integrated with/i, /\barbitrum\b/i, /\bbase\b/i, /\bethereum\b/i, /\boptimism\b/i, /\blive\b/i, /\d{2,}/];
  const reg = JSON.parse(FILE.toString("utf8")) as Record<string, unknown>;
  const prose = [reg.name, reg.description, SERVER_JSON.description, SERVER_JSON.title].filter((x): x is string => typeof x === "string");

  it("no banned word, no count, in any prose field", () => {
    expect(prose.length).toBeGreaterThanOrEqual(3);
    for (const s of prose) for (const b of BANNED) expect(s, `${b} in "${s}"`).not.toMatch(b);
  });

  it("the registration file has no image field (no hosted image exists)", () => {
    expect(reg).not.toHaveProperty("image");
  });

  it("server.json: name, remote and repository as dispatched", () => {
    expect(SERVER_JSON.name).toBe("io.nablaz/reader");
    expect(SERVER_JSON.remotes).toEqual([{ type: "streamable-http", url: "https://read.nablaz.io/mcp" }]);
    expect(SERVER_JSON.repository).toEqual({ url: "https://github.com/cyninzf/nablaz-sdk", source: "github" });
  });
});

// S227 strings event (retro-sweep: the record is the whole AI agent economy, on and off chain; today's citation
// home is an instrument fact, never a definition). Supersession, kept here only so the change is legible:
//   MCP description, was:          "Read NablaZ's open record: agent actions under permission, cited onchain. Evidence, not a verdict."
//   registration description, was: "...the actions an account took under permission with onchain citations, readable by anyone..."
// S238 rewrite (R-S237-8, staged for the reopen vehicle): name "NablaZ" -> "NablaZ Agent", services removed, and
//   registration description, was: "NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is credit you own. ..." (its reader sentence is kept verbatim)
// Ruled strings: byte-exact, no case or punctuation latitude.
describe("ruled description bytes (S227)", () => {
  const MCP_DESCRIPTION = "Read NablaZ's open record: agent actions under permission, cited. Evidence, not a verdict.";
  const REGISTRATION_DESCRIPTION =
    "NablaZ's own agent. It acts under the permissions its holder grants, within limits set before any action runs, and every action it takes is written to the open record. This identity's record is served by the NablaZ open reader: the actions an account took under permission with citations, readable by anyone over HTTP and MCP. Evidence, not a verdict.";

  const read = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");
  const marketplace = JSON.parse(read(".claude-plugin/marketplace.json")) as { plugins: { name: string; description?: string }[] };
  /** README: the one line under "### Using the hosted reader from Claude", after its blank line. */
  const readmeLine = (() => {
    const lines = read("README.md").split("\n");
    const h = lines.indexOf("### Using the hosted reader from Claude");
    expect(h, "README heading").toBeGreaterThanOrEqual(0);
    expect(lines[h + 1]).toBe("");
    return lines[h + 2];
  })();
  /** Gateway admission shelf (P-SBX-1): the line after its H1 and blank line. */
  const admissionLine = (() => {
    const lines = read("docs/reader/gateway-admission.md").split("\n");
    expect(lines[0]).toBe("# Gateway admission: the hosted reader per stack");
    expect(lines[1]).toBe("");
    return lines[2];
  })();
  const homes: [string, unknown][] = [
    ["server.json", SERVER_JSON.description],
    [".claude-plugin/marketplace.json", marketplace.plugins.find((p) => p.name === "nablaz")?.description],
    ["README.md", readmeLine],
    ["docs/reader/gateway-admission.md", admissionLine],
  ];

  it("the MCP description is byte-identical across its homes and is the ruled string", () => {
    for (const [home, s] of homes) expect(s, home).toBe(MCP_DESCRIPTION);
    expect(new Set(homes.map(([, s]) => s)).size).toBe(1);
  });

  it("the registration description is the ruled string", () => {
    const reg = JSON.parse(FILE.toString("utf8")) as { description: string };
    expect(reg.description).toBe(REGISTRATION_DESCRIPTION);
  });

  it("no home carries the onchain scope word", () => {
    for (const [home, s] of [...homes, ["agent-registration.json", (JSON.parse(FILE.toString("utf8")) as { description: string }).description] as const])
      expect(s, home).not.toMatch(/onchain/i);
  });
});

// S244 directory plugin fix: the directory refused the plugin with "Plugin text adds a server the plugin does not
// declare". The manifest declares the hosted reader's MCP door. Its key is a user's local alias for the server, kept as
// published and not the handshake name (server.json's, above); the URL is server.json's one remote, and that remote's
// path is MCP_PATH.
describe("plugin manifest declares the reader MCP server (S244)", () => {
  const plugin = JSON.parse(readFileSync(new URL("../../../../plugins/nablaz/.claude-plugin/plugin.json", import.meta.url), "utf8")) as {
    version: string;
    mcpServers: Record<string, { type: string; url: string }>;
  };
  const ALIAS = "nablaz-read";
  const remotes = SERVER_JSON.remotes as { type: string; url: string }[];

  it("exactly one server, under its published alias, type http, at server.json's one streamable-http remote", () => {
    expect(remotes).toHaveLength(1);
    expect(remotes[0]!.type).toBe("streamable-http");
    expect(plugin.mcpServers).toEqual({ [ALIAS]: { type: "http", url: remotes[0]!.url } });
  });

  it("the declared URL is https and ends at MCP_PATH", async () => {
    const { MCP_PATH } = await import("../../src/http.ts");
    const u = new URL(Object.values(plugin.mcpServers)[0]!.url);
    expect(u.protocol).toBe("https:");
    expect(u.pathname).toBe(MCP_PATH);
  });
});

// S244 CTO rulings 2 and 3, same vehicle: the privacy URL is the README's, and the skill's "How to call it" names
// the declared server, never a localhost one, with its error texts taken from server.ts.
describe("plugin text matches the plugin manifest (S244)", () => {
  const read = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");
  const plugin = JSON.parse(read("plugins/nablaz/.claude-plugin/plugin.json")) as {
    privacyPolicyUrl: string;
    mcpServers: Record<string, { type: string; url: string }>;
  };
  const [declaredName, declared] = Object.entries(plugin.mcpServers)[0]!;
  const skill = read("plugins/nablaz/skills/read-record/SKILL.md");
  const howTo = skill.slice(skill.indexOf("## How to call it"), skill.indexOf("The response (`packages/reader/src/api/index.ts`)"));
  const serverSrc = read("packages/mcp/src/server.ts");

  it("privacyPolicyUrl is the README's full-policy URL", () => {
    expect(plugin.privacyPolicyUrl).toBe(read("README.md").match(/Full policy: (https:\/\/\S+)/)?.[1]);
  });

  it("'How to call it' names the declared server and URL, and its HTTP door is on the same origin", () => {
    expect(howTo.length).toBeGreaterThan(0);
    expect(howTo).toContain(`\`${declaredName}\` at \`${declared.url}\``);
    expect(howTo).toContain(`curl ${new URL(declared.url).origin}/read/`);
  });

  it("no localhost URL anywhere in the skill; local running appears once, as the development note", () => {
    expect(skill).not.toMatch(/localhost|127\.0\.0\.1/);
    expect(howTo.match(/^Development note:/gm)).toHaveLength(1);
  });

  it("every error text the section quotes is in server.ts", async () => {
    const { NOT_READY_BODY, READ_TOOL } = await import("../../src/server.ts");
    expect(howTo).toContain(`MCP tool \`${READ_TOOL}\``);
    expect(howTo).toContain(`HTTP 503 ${NOT_READY_BODY}`);
    for (const s of ["the reader did not answer", "reader error (status "]) {
      expect(serverSrc).toContain(s);
      expect(howTo).toContain(s);
    }
  });
});

// S244 CTO ruling, round 3: the skill's chain list is the server's, the five-chain served set.
describe("skill chains match the server (S244)", () => {
  const read = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");

  it("the skill's Chains line lists the chains the read_subject chainId description lists, in order", () => {
    const served = read("packages/mcp/src/server.ts").match(/chainId: z\.number\(\)[^"]*\.describe\("([^"]+)"\)/)![1]!;
    const chainsLine = read("plugins/nablaz/skills/read-record/SKILL.md").match(/^Chains: ([^.]+)\./m)![1]!;
    expect([...chainsLine.matchAll(/([A-Z][A-Za-z ]*?) \((\d+)\)/g)].map((m) => `${m[2]} ${m[1]}`)).toEqual([...served.matchAll(/(\d+) \(([^)]+)\)/g)].map((m) => `${m[1]} ${m[2]}`));
  });
});
