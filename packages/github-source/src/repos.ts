// The repository filter: public, 100+ stars, not ours. Read from the GitHub REST API by numeric repository id, one call
// per repository, cached on disk with its ETag and refreshed with If-None-Match (a 304 does not count against the rate
// limit). The cache holds a repository's name only when its owner is an Organization: a user-owned repository's name
// is its owner's login, so it is never stored or emitted.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MIN_STARS = 100;
/** Our own accounts: their repositories are excluded (G4). */
export const OWN_OWNERS = new Set(["cyninzf", "nablaz", "nablaz-labs"]);

export type RepoInfo = {
  id: number;
  status: number;
  etag?: string;
  fetchedAt: string;
  stars?: number;
  private?: boolean;
  ownerType?: "Organization" | "User" | string;
  own?: boolean;
  /** owner/name, only for an Organization's repository. */
  name?: string;
};

export type Verdict = { keep: true; name: string | null } | { keep: false; reason: string };

/** The filter's decision for one repository. A User-owned repository can pass, but its name is withheld. */
export function verdict(r: RepoInfo | undefined): Verdict {
  if (!r) return { keep: false, reason: "not looked up" };
  if (r.status === 404 || r.status === 451) return { keep: false, reason: "not found (deleted, renamed away or private)" };
  if (r.status !== 200 && r.status !== 304) return { keep: false, reason: `lookup failed (${r.status})` };
  if (r.private !== false) return { keep: false, reason: "not public" };
  if (r.own) return { keep: false, reason: "our own repository" };
  if ((r.stars ?? 0) < MIN_STARS) return { keep: false, reason: "under 100 stars" };
  return { keep: true, name: r.ownerType === "Organization" && r.name ? r.name : null };
}

/** Reduces an API answer to the kept fields. The owner's login is read only to test G4 and Organization. */
export function reduce(id: number, status: number, body: any, etag: string | undefined, now = new Date()): RepoInfo {
  const out: RepoInfo = { id, status, fetchedAt: now.toISOString() };
  if (etag) out.etag = etag;
  if (status === 200 && body) {
    out.stars = Number(body.stargazers_count ?? 0);
    out.private = body.private === true;
    out.ownerType = String(body.owner?.type ?? "");
    out.own = OWN_OWNERS.has(String(body.owner?.login ?? "").toLowerCase());
    if (out.ownerType === "Organization") out.name = String(body.full_name);
  }
  return out;
}

export class RepoCache {
  map = new Map<number, RepoInfo>();
  calls = 0;
  notModified = 0;
  readonly file: string;
  constructor(file: string) {
    this.file = file;
    if (existsSync(file)) for (const r of JSON.parse(readFileSync(file, "utf8")) as RepoInfo[]) this.map.set(r.id, r);
  }
  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify([...this.map.values()]) + "\n");
  }
  /** Looks up `id` (conditional when cached). Stops early, keeping the cached value, when the rate limit runs low. */
  async lookup(id: number, token: string | undefined, maxAgeMs = 24 * 3_600_000): Promise<RepoInfo | undefined> {
    const prev = this.map.get(id);
    if (prev && Date.now() - Date.parse(prev.fetchedAt) < maxAgeMs) return prev;
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "nablaz-github-source/0" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (prev?.etag) headers["if-none-match"] = prev.etag;
    this.calls++;
    const res = await fetch(`https://api.github.com/repositories/${id}`, { headers });
    const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? "1");
    if (res.status === 304 && prev) {
      this.notModified++;
      const next = { ...prev, fetchedAt: new Date().toISOString() };
      this.map.set(id, next);
      return next;
    }
    if (res.status === 403 || res.status === 429) throw new Error(`GitHub API refused (${res.status}); stopping`);
    const body = res.status === 200 ? await res.json() : (await res.text(), null);
    const info = reduce(id, res.status, body, res.headers.get("etag") ?? undefined);
    this.map.set(id, info);
    if (remaining < 200) throw new Error(`GitHub API rate limit low (${remaining} left); stopping`);
    return info;
  }
}
