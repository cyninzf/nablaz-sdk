// The command's one way to Wikipedia: https://en.wikipedia.org/w/api.php, no key and no account. One request at a time.
//
// GAP_MS apart, counted from the end of the last one and waited before the first one too. With one run at a time (the
// lock in run.ts) no hour holds more than 200 requests, across runs as well, and nothing has to be remembered.
// Told to wait (429, 503, or the API's own maxlag), it waits as long as Retry-After says, or a minute that doubles
// without one, and asks the same again; after MAX_REFUSALS in a row it ends the run. Any other refusal ends it at once.
//
// What comes back is reduced here to the fields below. No answer, and no part of one, is kept, logged or put in an error.

export const API = "https://en.wikipedia.org/w/api.php";
export const USER_AGENT = "NablaZ/0.1 (https://nablaz.io; support@nablaz.io)";
export const GAP_MS = 18_100;
export const MAX_REQUESTS = 200;
export const MAX_REFUSALS = 5;
export const BATCH = 50;
const TIMEOUT_MS = 30_000;
const LIVING = "Category:Living people";
/** The category holds over a million articles. Far fewer means it was moved or renamed, and says nothing of an article. */
export const LIVING_MIN = 500_000;

/** The run ends here. `message` is this file's own words. */
export class Stopped extends Error {}

export type Io = { fetch: typeof fetch; now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal; maxRequests?: number };
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal?.aborted) return done();
    const end = () => (clearTimeout(t), signal?.removeEventListener("abort", end), done());
    const t = setTimeout(end, Math.min(ms, 2 ** 31 - 1));
    signal?.addEventListener("abort", end);
  });

/** Retry-After in ms: seconds or a date. Null without one, or with one that is neither. */
export function retryAfterMs(h: string | null, now: number): number | null {
  if (h === null || !h.trim()) return null;
  if (/^\d+$/.test(h.trim())) return Number(h.trim()) * 1000;
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

type Raw = Record<string, any>;
/** One version of an article. `sha1` null: Wikipedia hides its text. `living` null: its categories were not read. */
export type Version = { id: number; parent: number; at: string; sha1: string | null; articleId: number; title: string; article: boolean; latest: boolean; living: boolean | null };

export function wikipedia(io: Io) {
  let last = io.now();
  const n = { requests: 0, refused: 0 };
  const halt = () => {
    if (io.signal?.aborted) throw new Stopped("told to stop");
  };

  async function ask(params: Record<string, string>): Promise<Raw> {
    const url = `${API}?${new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "5", ...params })}`;
    for (let refusals = 0; ; ) {
      const wait = last + GAP_MS - io.now();
      if (wait > 0) await io.sleep(wait, io.signal);
      halt();
      if (n.requests >= (io.maxRequests ?? MAX_REQUESTS)) throw new Stopped("this run's requests are used up");
      n.requests++;
      let status = 0;
      let retry: number | null = null;
      let body: Raw | null = null;
      try {
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        const r = await io.fetch(url, { headers: { "user-agent": USER_AGENT }, redirect: "error", signal: io.signal ? AbortSignal.any([io.signal, timeout]) : timeout });
        status = r.status;
        retry = retryAfterMs(r.headers.get("retry-after"), io.now());
        body = status === 200 ? ((await r.json()) as Raw) : (await r.arrayBuffer(), null);
      } catch {
        halt(); // the reason of a failed request can hold what was sent back: it is dropped
        if (status === 200) throw new Stopped("an answer of Wikipedia's was not readable");
      }
      last = io.now();
      const code = typeof body?.error?.code === "string" ? body.error.code : null;
      if (status === 200 && body && code === null && !body.error) return body;
      const told = status === 0 || status === 429 || status >= 500 || code === "maxlag" || code === "ratelimited";
      n.refused++;
      if (!told) throw new Stopped(status === 200 ? "Wikipedia answered with an error" : `Wikipedia answered ${status}`);
      if (++refusals >= MAX_REFUSALS) throw new Stopped(`Wikipedia refused the same request ${MAX_REFUSALS} times`);
      await io.sleep(retry ?? 60_000 * 2 ** (refusals - 1), io.signal);
      halt();
    }
  }

  return {
    count: () => ({ ...n }),

    /**
     * Up to BATCH versions, their articles, and whether each article is about a living person. A version Wikipedia no
     * longer has is "gone"; one the answer does not settle is not in the map, and an answer that is not whole settles none.
     */
    async versions(ids: number[]): Promise<{ at: string; found: Map<number, Version | "gone"> }> {
      if (ids.length > BATCH) throw new Error(`at most ${BATCH} versions a request`);
      const found = new Map<number, Version | "gone">();
      const b = await ask({ prop: "revisions|categories|info", rvprop: "ids|timestamp|sha1", clcategories: LIVING, cllimit: "max", revids: ids.join("|") });
      const at = new Date(last).toISOString();
      if (b.batchcomplete !== true || b.warnings || b.continue || !b.query) return { at, found };
      for (const id of ids) if (b.query.badrevids?.[String(id)]?.missing === true) found.set(id, "gone");
      for (const p of (b.query.pages ?? []) as Raw[])
        for (const r of (p.revisions ?? []) as Raw[]) {
          const hidden = r.sha1hidden === true || r.texthidden === true || r.suppressed === true;
          const sha1 = typeof r.sha1 === "string" && /^[0-9a-f]{40}$/.test(r.sha1) ? r.sha1 : null;
          if (!hidden && sha1 === null) continue;
          const cats = p.categories;
          const living = cats === undefined ? false : Array.isArray(cats) ? cats.some((c: Raw) => c?.title === LIVING) : null;
          found.set(Number(r.revid), {
            id: Number(r.revid), parent: Number(r.parentid ?? 0), at: String(r.timestamp), sha1: hidden ? null : sha1,
            articleId: Number(p.pageid), title: String(p.title), article: p.ns === 0, latest: Number(p.lastrevid) === Number(r.revid), living,
          });
        }
      return { at, found };
    },

    /** One page of ClueBot NG's changes to articles, oldest first, from a time on. */
    async changes(from: string, next: string | null): Promise<{ changes: { id: number; parent: number; at: string }[]; next: string | null }> {
      const b = await ask({ list: "usercontribs", ucuser: "ClueBot NG", ucnamespace: "0", ucdir: "newer", ucstart: from, uclimit: String(BATCH), ucprop: "ids|timestamp", ...(next ? { uccontinue: next } : {}) });
      const rows = b.query?.usercontribs;
      if (!Array.isArray(rows)) throw new Stopped("an answer of Wikipedia's was not readable");
      return { changes: rows.map((c: Raw) => ({ id: Number(c.revid), parent: Number(c.parentid ?? 0), at: String(c.timestamp) })), next: typeof b.continue?.uccontinue === "string" ? b.continue.uccontinue : null };
    },

    /** Whether the account holds its bot right (its newest entry in the rights log), and whether LIVING is still in use. */
    async standing(): Promise<{ bot: boolean | null; livingCategory: boolean }> {
      const b = await ask({ list: "logevents", letype: "rights", letitle: "User:ClueBot NG", leprop: "timestamp|type|details", lelimit: "1", prop: "categoryinfo", titles: LIVING });
      const groups = b.query?.logevents?.[0]?.params?.newgroups;
      const size = b.query?.pages?.[0]?.categoryinfo?.pages;
      return { bot: Array.isArray(groups) ? groups.includes("bot") : null, livingCategory: typeof size === "number" && size >= LIVING_MIN };
    },
  };
}
export type Wikipedia = ReturnType<typeof wikipedia>;
