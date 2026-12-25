// The agent list (S260 G1-G4): coding agents named by their GitHub App / bot account only. The dated file is the
// record; this module only reads it. A person's account is never listed.
import list from "../agents.2026-12-19.json" with { type: "json" };

export type Agent = (typeof list.agents)[number];
export const AGENTS_AS_OF: string = list.asOf;
export const AGENTS: readonly Agent[] = list.agents;

const byLogin = new Map(AGENTS.map((a) => [a.login.toLowerCase(), a]));

/** The listed agent whose account is `login`, matched exactly (GitHub logins are case-insensitive). */
export function agentOf(login: string | undefined | null): Agent | undefined {
  return login ? byLogin.get(login.toLowerCase()) : undefined;
}

/** True for a GitHub App bot account (login ends in "[bot]") or a listed agent. Anything else counts as a person. */
export function isBot(login: string | undefined | null): boolean {
  return !!login && (/\[bot\]$/i.test(login) || agentOf(login) !== undefined);
}

/**
 * Branch-name prefixes an agent's own branches are known to start with. A branch name is a claim written by whoever
 * pushed it ("stated by the writer"), never evidence of who acted. Only these first segments are ever kept: any other
 * branch name is dropped at ingest, since it can carry a person's name.
 */
export const BRANCH_PREFIXES: Record<string, string> = { copilot: "copilot", codex: "codex", devin: "devin", cursor: "cursor", claude: "claude", jules: "jules" };
