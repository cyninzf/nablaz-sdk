// The ingester's GitHub REST reader. At most MAX_CONCURRENT requests in flight; search and code search paced under their
// per-minute limits; a secondary rate limit STOPS the run (SecondaryLimit), never retried; a refused credential stops it
// too. The credential is given by the caller (credential.ts) and never printed.
//
// An answer never leaves `read`: the caller gives a `pick`, and only what it returns is kept. The answer's own text is
// not returned, cached, logged, written to disk or put in an error message.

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

export class CredentialRefused extends Error {
  constructor() {
    super("GitHub refused the credential (401): run stopped");
  }
}

export type Kind = "core" | "search" | "code";
export type Cost = { calls: number; byKind: Record<Kind, number>; status: Record<string, number>; primaryWaits: number; secondaryLimit: string | null };

export function github(opts: { token: string; searchGapMs?: number; codeGapMs?: number; maxRequests?: number; fetch?: typeof fetch }) {
  const f = opts.fetch ?? fetch;
  const gap: Record<Kind, number> = { core: 0, search: opts.searchGapMs ?? 3000, code: opts.codeGapMs ?? 6500 };
  const last: Record<Kind, number> = { core: 0, search: 0, code: 0 };
  const cost: Cost = { calls: 0, byKind: { core: 0, search: 0, code: 0 }, status: {}, primaryWaits: 0, secondaryLimit: null };
  const kept = new Map<string, Promise<{ status: number; value: unknown }>>();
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

  async function once<T>(path: string, pick: (answer: any) => T, as: "json" | "text"): Promise<{ status: number; value: T | null }> {
    const k = kindOf(path);
    const where = path.split("?")[0]!;
    for (let attempt = 0; ; attempt++) {
      if (cost.secondaryLimit) throw new SecondaryLimit(cost.secondaryLimit, where);
      if (opts.maxRequests !== undefined && cost.calls >= opts.maxRequests) throw new RequestCap(opts.maxRequests);
      await pace(k);
      await take();
      let status: number;
      let headers: Headers;
      let text: string;
      try {
        // Counted when sent, so requests in flight are inside the cap.
        if (opts.maxRequests !== undefined && cost.calls >= opts.maxRequests) throw new RequestCap(opts.maxRequests);
        cost.calls++;
        cost.byKind[k]++;
        const res = await f("https://api.github.com" + path, {
          headers: {
            accept: as === "text" ? "application/vnd.github.raw" : "application/vnd.github+json",
            authorization: `Bearer ${opts.token}`,
            "user-agent": "nablaz-public-source-ingest",
            "x-github-api-version": "2022-11-28",
          },
        });
        status = res.status;
        headers = res.headers;
        text = await res.text();
      } catch (e) {
        if (e instanceof RequestCap) throw e;
        if (attempt < 2) continue;
        throw new Error(`GitHub did not answer on ${where}`);
      } finally {
        give();
      }
      cost.status[String(status)] = (cost.status[String(status)] ?? 0) + 1;
      if (status === 401) throw new CredentialRefused();
      if (status === 403 || status === 429) {
        if (/secondary rate limit/i.test(text) || headers.get("retry-after")) {
          cost.secondaryLimit = new Date().toISOString();
          throw new SecondaryLimit(cost.secondaryLimit, where);
        }
        if (headers.get("x-ratelimit-remaining") === "0" && attempt < 2) {
          cost.primaryWaits++;
          const reset = Number(headers.get("x-ratelimit-reset") ?? 0) * 1000;
          await new Promise((r) => setTimeout(r, Math.max(1000, reset - Date.now() + 2000)));
          continue;
        }
      }
      if (status !== 200) return { status, value: null };
      let answer: unknown = text;
      if (as === "json")
        try {
          answer = JSON.parse(text);
        } catch {
          throw new Error(`GitHub answered something that is not JSON on ${where}`); // the parser's own message quotes the text
        }
      return { status, value: pick(answer) };
    }
  }

  /**
   * One GET. `pick` takes the fields wanted out of a 200 answer (JSON, or the file's text with as: "text"); any other
   * status gives null. `keep`: the picked value is kept for this run under the path (the same pick each time).
   */
  function read<T>(path: string, pick: (answer: any) => T, o: { as?: "json" | "text"; keep?: boolean } = {}): Promise<{ status: number; value: T | null }> {
    const as = o.as ?? "json";
    if (!o.keep) return once(path, pick, as);
    const hit = kept.get(path) as Promise<{ status: number; value: T | null }> | undefined;
    if (hit) return hit;
    const p = once(path, pick, as);
    kept.set(path, p);
    p.catch(() => kept.delete(path));
    return p;
  }
  return { read, cost };
}
export type GitHub = ReturnType<typeof github>;
