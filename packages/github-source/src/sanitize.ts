// Ingest's first and only contact with a raw GH Archive line. It returns the few fields the source keeps and nothing
// else. No person's login, name, email or profile survives it: the actor is reduced to a class (a listed agent, a
// bot, a person), the repository to its numeric id (its name carries the owner's login, which may be a person's;
// names are taken later from the GitHub API and only for organizations), and the branch name to an agent prefix or
// nothing. Nothing is written to disk before this function has run on a line.

import { agentOf, BRANCH_PREFIXES, isBot } from "./agents.ts";

export type ActorClass = { kind: "agent"; agent: string } | { kind: "bot" } | { kind: "person" };

/** The kept form of one PullRequestEvent. */
export type PrEvent = {
  eventId: string;
  hour: string;
  action: string;
  time: string;
  repoId: number;
  number: number;
  actor: ActorClass;
  /** The first segment of the head branch, kept only when it is a known agent prefix (a claim by the writer). */
  branchPrefix?: string;
};

const ACTIONS = new Set(["opened", "merged", "closed", "reopened"]);

/** A raw line, or null when it is not a public PullRequestEvent with one of the kept actions. */
export function sanitize(line: string, hour: string): PrEvent | null {
  // Fast path: most lines are other event types.
  if (!line.includes('"PullRequestEvent"')) return null;
  let e: any;
  try {
    e = JSON.parse(line);
  } catch {
    return null;
  }
  if (e?.type !== "PullRequestEvent" || e.public !== true) return null;
  const action = String(e.payload?.action ?? "");
  if (!ACTIONS.has(action)) return null;
  const repoId = Number(e.repo?.id);
  const number = Number(e.payload?.number ?? e.payload?.pull_request?.number);
  if (!Number.isSafeInteger(repoId) || !Number.isSafeInteger(number)) return null;
  const login: string | undefined = e.actor?.login;
  const a = agentOf(login);
  const actor: ActorClass = a ? { kind: "agent", agent: a.key } : isBot(login) ? { kind: "bot" } : { kind: "person" };
  const out: PrEvent = { eventId: String(e.id), hour, action, time: String(e.created_at), repoId, number, actor };
  const ref = e.payload?.pull_request?.head?.ref;
  if (typeof ref === "string") {
    const first = ref.split("/")[0]!.toLowerCase();
    if (first in BRANCH_PREFIXES && ref.includes("/")) out.branchPrefix = BRANCH_PREFIXES[first];
  }
  return out;
}
