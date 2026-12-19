// API enrichment of a kept PR (G3: GH Archive first, the API only to enrich): GitHub's own record of its state, read
// from GET /repositories/{id}/pulls/{number}, one call per PR, cached with its ETag and refreshed conditionally. The
// answer is reduced at once: the author is kept only as "is this agent's account", the merger only as a class
// (the agent, another listed agent, a bot, a maintainer). No login, name, email or profile is kept.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { agentOf, isBot } from "./agents.ts";

export type PullInfo = {
  key: string;
  status: number;
  etag?: string;
  fetchedAt: string;
  /** The PR's author is the listed agent's account. */
  authorIsAgent?: boolean;
  state?: "open" | "closed";
  merged?: boolean;
  mergedAt?: string | null;
  closedAt?: string | null;
  mergedBy?: "the agent itself" | "another listed agent" | "a bot" | "a maintainer" | null;
};

/** Reduces an API answer for the PR `key` (repoId#number) opened by agent `agentKey`. */
export function reducePull(key: string, agentKey: string, status: number, body: any, etag?: string, now = new Date()): PullInfo {
  const out: PullInfo = { key, status, fetchedAt: now.toISOString() };
  if (etag) out.etag = etag;
  if (status !== 200 || !body) return out;
  out.authorIsAgent = agentOf(body.user?.login)?.key === agentKey;
  out.state = body.state === "open" ? "open" : "closed";
  out.merged = body.merged === true || !!body.merged_at;
  out.mergedAt = body.merged_at ?? null;
  out.closedAt = body.closed_at ?? null;
  if (out.merged) {
    const by: string | undefined = body.merged_by?.login;
    const a = agentOf(by);
    out.mergedBy = !by ? null : a ? (a.key === agentKey ? "the agent itself" : "another listed agent") : isBot(by) ? "a bot" : "a maintainer";
  } else out.mergedBy = null;
  return out;
}

export class PullCache {
  map = new Map<string, PullInfo>();
  calls = 0;
  notModified = 0;
  readonly file: string;
  constructor(file: string) {
    this.file = file;
    if (existsSync(file)) for (const r of JSON.parse(readFileSync(file, "utf8")) as PullInfo[]) this.map.set(r.key, r);
  }
  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify([...this.map.values()]) + "\n");
  }
  async lookup(repoId: number, number: number, agentKey: string, token: string | undefined, maxAgeMs = 6 * 3_600_000): Promise<PullInfo> {
    const key = `${repoId}#${number}`;
    const prev = this.map.get(key);
    if (prev && Date.now() - Date.parse(prev.fetchedAt) < maxAgeMs) return prev;
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "nablaz-github-source/0" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (prev?.etag) headers["if-none-match"] = prev.etag;
    this.calls++;
    const res = await fetch(`https://api.github.com/repositories/${repoId}/pulls/${number}`, { headers });
    if (res.status === 304 && prev) {
      this.notModified++;
      const next = { ...prev, fetchedAt: new Date().toISOString() };
      this.map.set(key, next);
      return next;
    }
    if (res.status === 403 || res.status === 429) throw new Error(`GitHub API refused (${res.status}); stopping`);
    const body = res.status === 200 ? await res.json() : (await res.text(), null);
    const info = reducePull(key, agentKey, res.status, body, res.headers.get("etag") ?? undefined);
    this.map.set(key, info);
    const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? "1");
    if (remaining < 200) throw new Error(`GitHub API rate limit low (${remaining} left); stopping`);
    return info;
  }
}
