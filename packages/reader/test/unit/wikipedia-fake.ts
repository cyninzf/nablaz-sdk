// A Wikipedia made up for the tests (scripts/wikipedia-source/): articles with versions, the API's answers in its own
// form, and a made-up person in every field it can send one in. A clock that moves only when the command waits. Not a
// test file itself. No request leaves the tests.

import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { wikipedia, type Io } from "../../scripts/wikipedia-source/wikipedia.ts";
import { createTables } from "../../scripts/wikipedia-source/store.ts";
import type { Exec } from "../../src/api/wikipedia-source.ts";

export const PERSON = "Made-Up Person";
export const ADDRESS = "203.0.113.77";
export const PERSON_ID = 987654321;
export const SUMMARY = "SECRET-SUMMARY";
export const TEXT = "SECRET-ARTICLE-TEXT";
export const SECRETS = [PERSON, "Made-Up", ADDRESS, String(PERSON_ID), SUMMARY, TEXT];

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
export const NOW = Date.parse("2026-12-30T12:00:00Z");
export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

type Rev = { id: number; parent: number; at: string; text: string; hidden?: boolean; missing?: boolean };
export type Page = { id: number; title: string; ns: number; living: boolean; revs: Rev[] };
type Over = (q: URLSearchParams, n: number) => Response | Record<string, unknown> | null;

export class Fake {
  pages: Page[] = [];
  asked: { q: URLSearchParams; at: number; agent: string | null }[] = [];
  groups: string[] | null = ["bot", "reviewer"];
  livingSize = 1_159_703;
  over: Over = () => null;
  t: number;
  waits: number[] = [];
  constructor(now = NOW) {
    this.t = now;
  }
  /** An article with one undoing: before, the undone edit, the agent's change `seconds` after it. Ids n0+1, +2, +3. */
  undoing(n0: number, o: { title?: string; agoMin?: number; seconds?: number; living?: boolean; afterText?: string; undoneText?: string } = {}): Page {
    const at = this.t - (o.agoMin ?? 60) * 60_000;
    const p: Page = {
      id: n0, title: o.title ?? `Article ${n0}`, ns: 0, living: o.living ?? false,
      revs: [
        { id: n0 + 1, parent: 0, at: iso(at - 86_400_000), text: `good ${n0}` },
        { id: n0 + 2, parent: n0 + 1, at: iso(at - (o.seconds ?? 4) * 1000), text: o.undoneText ?? `bad ${n0}` },
        { id: n0 + 3, parent: n0 + 2, at: iso(at), text: o.afterText ?? `good ${n0}` },
      ],
    };
    this.pages.push(p);
    return p;
  }
  private person = { user: PERSON, userid: PERSON_ID, anon: true, actor: ADDRESS, comment: `${SUMMARY} by ${PERSON} (${ADDRESS})`, parsedcomment: `${SUMMARY} ${PERSON}`, content: `${TEXT} ${PERSON}`, tags: [PERSON] };
  private answer(q: URLSearchParams): Record<string, unknown> {
    const out: Record<string, any> = { batchcomplete: true, query: {} };
    if (q.get("list") === "usercontribs") {
      const all = this.pages.filter((p) => p.ns === 0).flatMap((p) => p.revs.slice(2).filter((r) => !r.missing).map((r) => ({ ...this.person, user: "ClueBot NG", pageid: p.id, revid: r.id, parentid: r.parent, ns: 0, title: p.title, timestamp: r.at })));
      const rows = all.filter((r) => r.timestamp >= q.get("ucstart")!).sort((a, b) => (a.timestamp === b.timestamp ? a.revid - b.revid : a.timestamp < b.timestamp ? -1 : 1));
      const from = Number(q.get("uccontinue") ?? 0);
      const size = Number(q.get("uclimit"));
      out.query.usercontribs = rows.slice(from, from + size);
      if (from + size < rows.length) Object.assign(out, { batchcomplete: undefined, continue: { uccontinue: String(from + size), continue: "-||" } });
    }
    if (q.get("list") === "logevents") {
      out.query.logevents = this.groups ? [{ ...this.person, type: "rights", action: "rights", timestamp: "2011-05-15T08:31:33Z", params: { oldgroups: [], newgroups: this.groups } }] : [];
      out.query.pages = [{ pageid: 1, ns: 14, title: "Category:Living people", categoryinfo: { pages: this.livingSize } }];
    }
    if (q.get("revids")) {
      const ids = q.get("revids")!.split("|").map(Number);
      const bad: Record<string, unknown> = {};
      const pages = new Map<number, any>();
      for (const id of ids) {
        const p = this.pages.find((x) => x.revs.some((r) => r.id === id));
        const r = p?.revs.find((y) => y.id === id);
        if (!p || !r || r.missing) {
          bad[id] = { revid: id, missing: true };
          continue;
        }
        const live = p.revs.filter((y) => !y.missing);
        if (!pages.has(p.id)) pages.set(p.id, { pageid: p.id, ns: p.ns, title: p.title, lastrevid: live.at(-1)!.id, ...(p.living ? { categories: [{ ns: 14, title: "Category:Living people" }] } : {}), revisions: [] });
        pages.get(p.id).revisions.push({ ...this.person, revid: r.id, parentid: r.parent, timestamp: r.at, ...(r.hidden ? { sha1hidden: true } : { sha1: sha1(r.text) }) });
      }
      if (Object.keys(bad).length) out.query.badrevids = bad;
      if (pages.size) out.query.pages = [...pages.values()];
    }
    return out;
  }
  io(o: Partial<Io> = {}): Io {
    return {
      now: () => this.t,
      sleep: async (ms, signal) => {
        if (signal?.aborted) return;
        this.waits.push(ms);
        this.t += ms;
      },
      fetch: (async (url: string, init: RequestInit) => {
        const u = new URL(url);
        this.asked.push({ q: u.searchParams, at: this.t, agent: new Headers(init.headers).get("user-agent") });
        if (u.origin + u.pathname !== "https://en.wikipedia.org/w/api.php") throw new Error("another address");
        const o2 = this.over(u.searchParams, this.asked.length);
        if (o2 instanceof Response) return o2;
        return new Response(JSON.stringify(o2 ?? this.answer(u.searchParams)), { status: 200 });
      }) as unknown as typeof fetch,
      ...o,
    };
  }
  client(o: Partial<Io> = {}) {
    return wikipedia(this.io(o));
  }
  /** What the plain answer to a query is, for a test that changes one thing in it. */
  plain(q: URLSearchParams) {
    return this.answer(q) as Record<string, any>;
  }
}

/** One database for a test file (starting one is slow); `clear` empties the two tables between tests. */
export async function store() {
  const pg = new PGlite();
  const x: Exec = async (t, p) => (await pg.query(t, p as unknown[])).rows as Record<string, unknown>[];
  await createTables(x);
  return { pg, x, clear: () => pg.exec("truncate public.nablaz_wikipedia_entries, public.nablaz_wikipedia_removals"), close: () => pg.close() };
}
