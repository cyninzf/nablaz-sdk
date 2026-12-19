// Facts in the record's shape ({ source, label, shape, terms, cite, reproduce }) for one agent PR, and the v0 count.
// Evidence classes (design v0.1 section 2, as ruled S260): what GitHub records is "matched on a public source"; a
// branch name is "stated by the writer"; nothing here is "enforced". The permission is "not determinable".

import { AGENTS } from "./agents.ts";
import type { AgentPr } from "./ingest.ts";
import type { PullInfo } from "./enrich.ts";

/** An agent PR with GitHub's API record of its state, when read. */
export type Pr = AgentPr & { api?: PullInfo };

export const MATCHED = "matched on a public source";
export const STATED = "stated by the writer";
export const PERMISSION =
  "not determinable: GitHub shows this app acting in this repository. The exact access the repository granted it is not public.";

export type State = "merged" | "closed" | "open";

/** GitHub's API record when read (status 200); else the archive's last merge/close event in the window. */
export function stateOf(pr: Pr, before?: string): State {
  const a = pr.api;
  if (a && a.status === 200) {
    if (a.merged && a.mergedAt && (!before || a.mergedAt < before)) return "merged";
    if (a.state === "closed" && !a.merged && a.closedAt && (!before || a.closedAt < before)) return "closed";
    return "open";
  }
  if (!pr.end || pr.end.action === "reopened") return "open";
  return pr.end.action === "merged" ? "merged" : "closed";
}

/** Who merged, as a class: never a login. */
export function mergedBy(pr: Pr, before?: string): string | null {
  if (stateOf(pr, before) !== "merged") return null;
  if (pr.api && pr.api.status === 200) return pr.api.mergedBy ?? null;
  const a = pr.end!.actor;
  if (a.kind === "person") return "a maintainer";
  if (a.kind === "agent") return a.agent === pr.agent ? "the agent itself" : "another listed agent";
  return "a bot";
}

const reproduce = (hour: string, eventId: string) =>
  `curl -s https://data.gharchive.org/${hour}.json.gz | gunzip | grep -F '"id":"${eventId}"'`;

export function fact(pr: Pr, repoName: string, before?: string) {
  const a = AGENTS.find((x) => x.key === pr.agent)!;
  const state = stateOf(pr, before);
  const viaApi = !!pr.api && pr.api.status === 200;
  const endTime = viaApi ? (state === "merged" ? pr.api!.mergedAt : pr.api!.closedAt) : pr.end?.time;
  const claims = pr.opened.branchPrefix
    ? [{ claim: `head branch starts with "${pr.opened.branchPrefix}/"`, label: STATED }]
    : [];
  return {
    source: "GitHub, via GH Archive (PullRequestEvent)",
    label: MATCHED,
    shape: "agent pull request",
    terms: {
      agent: a.agent,
      account: a.login,
      app: a.app,
      repo: repoName,
      pr: pr.number,
      openedAt: pr.opened.time,
      state,
      ...(state === "merged" ? { mergedAt: endTime, mergedBy: mergedBy(pr, before) } : {}),
      ...(state === "closed" ? { closedAt: endTime } : {}),
      permission: PERMISSION,
      claims,
    },
    cite: {
      system: "github",
      url: `https://github.com/${repoName}/pull/${pr.number}`,
      opened: { archiveHour: pr.opened.hour, eventId: pr.opened.eventId },
      ...(viaApi
        ? { state: { api: `https://api.github.com/repositories/${pr.repoId}/pulls/${pr.number}`, readAt: pr.api!.fetchedAt } }
        : pr.end && state !== "open"
          ? { [state]: { archiveHour: pr.end.hour, eventId: pr.end.eventId } }
          : {}),
    },
    reproduce: reproduce(pr.opened.hour, pr.opened.eventId),
  };
}

export type Count = { opened: number; merged: number; mergedByMaintainer: number; mergedByBot: number; mergedByAgent: number; closed: number; open: number };

export function count(prs: Pr[], before?: string): Record<string, Count> {
  const out: Record<string, Count> = {};
  for (const a of AGENTS) out[a.key] = { opened: 0, merged: 0, mergedByMaintainer: 0, mergedByBot: 0, mergedByAgent: 0, closed: 0, open: 0 };
  for (const pr of prs) {
    const c = out[pr.agent]!;
    c.opened++;
    const s = stateOf(pr, before);
    c[s]++;
    const by = mergedBy(pr, before);
    if (by === "a maintainer") c.mergedByMaintainer++;
    else if (by === "a bot") c.mergedByBot++;
    else if (by) c.mergedByAgent++;
  }
  return out;
}
