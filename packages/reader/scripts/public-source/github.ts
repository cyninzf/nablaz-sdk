// S263 phase 1 ingester: the GitHub REST reader. At most MAX_CONCURRENT requests in flight; search and code search
// paced under their per-minute limits; a secondary rate limit STOPS the run (SecondaryLimit), never retried; the token
// is read from GITHUB_TOKEN and never printed. Answers are cached in memory for one run only (nothing on disk: raw
// answers carry people's logins).

export const MAX_CONCURRENT = 4;

export class SecondaryLimit extends Error {
  at: string;
  constructor(at: string, path: string) {
    super(`secondary rate limit at ${at} on ${path}: run stopped`);
    this.at = at;
  }
}
export class RequestCap extends Error {
  constructor(cap: number) {
    super(`request cap ${cap} reached: run stopped`);
  }
}

export type Kind = "core" | "search" | "code";
export type Cost = { calls: number; byKind: Record<Kind, number>; status: Record<string, number>; primaryWaits: number; secondaryLimit: string | null };

export function github(opts: { token: string; searchGapMs?: number; codeGapMs?: number; maxRequests?: number; fetch?: typeof fetch }) {
  const f = opts.fetch ?? fetch;
  const gap: Record<Kind, number> = { core: 0, search: opts.searchGapMs ?? 3000, code: opts.codeGapMs ?? 6500 };
  const last: Record<Kind, number> = { core: 0, search: 0, code: 0 };
  const cost: Cost = { calls: 0, byKind: { core: 0, search: 0, code: 0 }, status: {}, primaryWaits: 0, secondaryLimit: null };
  const cache = new Map<string, Promise<{ status: number; text: string }>>();
  let inFlight = 0;
  const waiters: (() => void)[] = [];
  const take = async () => {
    while (inFlight >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r));
    inFlight++;
  };
  const give = () => {
    inFlight--;
    waiters.shift()?.();
  };
  let paceChain: Promise<void> = Promise.resolve();
  const pace = (k: Kind) => {
    if (!gap[k]) return Promise.resolve();
    const p = paceChain.then(async () => {
      const wait = last[k] + gap[k] - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last[k] = Date.now();
    });
    paceChain = p;
    return p;
  };
  const kindOf = (path: string): Kind => (path.startsWith("/search/code") ? "code" : path.startsWith("/search/") ? "search" : "core");

  async function raw(path: string, accept = "application/vnd.github+json"): Promise<{ status: number; text: string }> {
    const key = accept + " " + path;
    const hit = cache.get(key);
    if (hit) return hit;
    const p = (async () => {
      const k = kindOf(path);
      for (let attempt = 0; ; attempt++) {
        if (cost.secondaryLimit) throw new SecondaryLimit(cost.secondaryLimit, path.split("?")[0]!);
        if (opts.maxRequests !== undefined && cost.calls >= opts.maxRequests) throw new RequestCap(opts.maxRequests);
        await pace(k);
        await take();
        let res: Response;
        try {
          res = await f("https://api.github.com" + path, {
            headers: { accept, authorization: `Bearer ${opts.token}`, "user-agent": "nablaz-public-source-ingest", "x-github-api-version": "2022-11-28" },
          });
        } catch (e) {
          give();
          if (attempt < 2) continue;
          throw e;
        }
        const text = await res.text();
        give();
        cost.calls++;
        cost.byKind[k]++;
        cost.status[String(res.status)] = (cost.status[String(res.status)] ?? 0) + 1;
        if (res.status === 403 || res.status === 429) {
          if (/secondary rate limit/i.test(text) || res.headers.get("retry-after")) {
            cost.secondaryLimit = new Date().toISOString();
            throw new SecondaryLimit(cost.secondaryLimit, path.split("?")[0]!);
          }
          if (res.headers.get("x-ratelimit-remaining") === "0" && attempt < 2) {
            cost.primaryWaits++;
            const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
            await new Promise((r) => setTimeout(r, Math.max(1000, reset - Date.now() + 2000)));
            continue;
          }
        }
        return { status: res.status, text };
      }
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    return p;
  }
  async function json<T = any>(path: string): Promise<{ status: number; body: T | null }> {
    const r = await raw(path);
    return { status: r.status, body: r.status === 200 ? (JSON.parse(r.text) as T) : null };
  }
  return { raw, json, cost };
}
export type GitHub = ReturnType<typeof github>;
