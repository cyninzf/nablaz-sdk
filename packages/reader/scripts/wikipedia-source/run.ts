// One run of the command ("once"). In this order, so that what must go goes first:
//   1. every entry younger than 7 days is read again (recheck.ts);
//   2. does the account still hold its bot right, and is the category of living people still in use? If not, or if
//      either cannot be read, nothing new is listed, and the report says so. Asked in every run, so more than daily;
//   3. new entries: ClueBot NG's changes to articles, oldest first, from the newest entry's time less an hour, at most
//      7 days back, at most 1,000 entries;
//   4. older entries not read for a day.
// Safe to run twice: one run at a time by a lock, and an entry's key is the agent's version number. Stopped at any
// point, it keeps what it has written, and the next run goes on from there. The report holds counts only.

import { ENTRIES, type Exec } from "../../src/api/wikipedia-source.ts";
import { recheck, standingOf, YOUNG_DAYS, type Verdict } from "./recheck.ts";
import { known, putEntry } from "./store.ts";
import { BATCH, Stopped, wikipedia, type Io, type Version, type Wikipedia } from "./wikipedia.ts";

export const MAX_ENTRIES = 1000;
export const OVERLAP_MS = 3_600_000;
/** The advisory lock one run holds on its database connection. */
export const LOCK = 2_781_230_619;

const NOT_LISTED = ["not proven", "about a living person", "hidden or gone", "not read", "removed on request or already listed"] as const;
type Why = (typeof NOT_LISTED)[number];

async function addNew(x: Exec, w: Wikipedia, now: number, r: { seen: number; written: number; notListed: Record<Why, number> }) {
  const newest = (await x(`select max(undone_at) as t from ${ENTRIES}`))[0]?.t;
  const from = Math.max(now - YOUNG_DAYS * 86_400_000, newest ? new Date(newest as string).getTime() - OVERLAP_MS : 0);
  let next: string | null = null;
  do {
    const page: Awaited<ReturnType<Wikipedia["changes"]>> = await w.changes(new Date(from).toISOString().replace(/\.\d{3}Z$/, "Z"), next);
    next = page.next;
    const have = await known(x, page.changes.map((c) => c.id));
    const fresh = page.changes.filter((c) => !have.has(c.id));
    r.seen += fresh.length;
    const cands = fresh.filter((c) => c.parent > 0);
    r.notListed["not proven"] += fresh.length - cands.length;
    // The agent's version and the one it undid, then the one before that: each article's versions in one answer.
    const read = new Map<number, Version | "gone">();
    let at = "";
    const load = async (ids: number[]) => {
      const want = [...new Set(ids)].filter((i) => i > 0 && !read.has(i));
      for (let i = 0; i < want.length; i += BATCH) {
        const a = await w.versions(want.slice(i, i + BATCH));
        at ||= a.at;
        for (const [k, v] of a.found) read.set(k, v);
      }
    };
    await load(cands.flatMap((c) => [c.id, c.parent]));
    const parentOf = (id: number) => {
      const v = read.get(id);
      return v && v !== "gone" ? v.parent : 0;
    };
    await load(cands.map((c) => parentOf(c.parent)));
    for (const c of cands) {
      const three = [read.get(c.id), read.get(c.parent), read.get(parentOf(c.parent))] as Parameters<typeof standingOf>[0];
      const s = standingOf(three);
      if (s !== "kept") {
        const first = three[1] !== undefined && three[1] !== "gone" && three[1].parent === 0;
        r.notListed[s === "living" ? "about a living person" : s === "unread" ? (first ? "not proven" : "not read") : "hidden or gone"]++;
        continue;
      }
      const [a, u, b] = three as [Version, Version, Version];
      const seconds = Math.round((Date.parse(a.at) - Date.parse(u.at)) / 1000);
      if (a.parent !== u.id || a.sha1 !== b.sha1 || u.sha1 === b.sha1 || !(seconds >= 0)) {
        r.notListed["not proven"]++;
        continue;
      }
      const wrote = await putEntry(x, {
        agentVersion: a.id, undoneVersion: u.id, beforeVersion: b.id, agentSha1: a.sha1!, undoneSha1: u.sha1!, beforeSha1: b.sha1!,
        articleId: a.articleId, articleTitle: a.title, undoneAt: a.at, secondsAfter: seconds, latest: a.latest, checkedAt: at,
      });
      if (wrote) r.written++;
      else r.notListed["removed on request or already listed"]++;
      if (r.written >= MAX_ENTRIES) return;
    }
  } while (next);
}

export async function once(x: Exec, io: Io) {
  if ((await x(`select pg_try_advisory_lock(${LOCK}) as ok`))[0]?.ok !== true) return { ran: false as const, reason: "another run is at work" };
  try {
    const w = wikipedia(io);
    const now = io.now();
    const tally = (): Record<Verdict, number> => ({ kept: 0, hidden: 0, gone: 0, living: 0, removed: 0, unread: 0 });
    const report = {
      ran: true as const,
      startedAt: new Date(now).toISOString(),
      finishedAt: "",
      stopped: null as string | null,
      botRight: "not read" as "held" | "NOT HELD: no new entries" | "not read" | "not readable: no new entries",
      livingCategory: "not read" as "in use" | "NOT IN USE: no new entries" | "not read",
      young: tally(),
      old: tally(),
      changes: { seen: 0, written: 0, notListed: Object.fromEntries(NOT_LISTED.map((k) => [k, 0])) as Record<Why, number> },
      requests: 0,
      refused: 0,
      entries: { listed: 0, notReadFor48Hours: 0 },
    };
    try {
      await recheck(x, w, "young", now, report.young);
      const s = await w.standing();
      report.botRight = s.bot === true ? "held" : s.bot === false ? "NOT HELD: no new entries" : "not readable: no new entries";
      report.livingCategory = s.livingCategory ? "in use" : "NOT IN USE: no new entries";
      if (s.bot === true && s.livingCategory) await addNew(x, w, now, report.changes);
      await recheck(x, w, "old", now, report.old);
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      report.stopped = e.message;
    }
    ({ requests: report.requests, refused: report.refused } = w.count());
    const edge = new Date(io.now() - 48 * 3_600_000).toISOString();
    const [n] = await x(`select count(*)::int as n, (count(*) filter (where checked_at <= $1))::int as late from ${ENTRIES}`, [edge]);
    report.entries = { listed: Number(n?.n), notReadFor48Hours: Number(n?.late) };
    report.finishedAt = new Date(io.now()).toISOString();
    return report;
  } finally {
    await x(`select pg_advisory_unlock(${LOCK})`);
  }
}
