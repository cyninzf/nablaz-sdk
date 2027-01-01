// EVERYDAY AGENT WORK, first source: ClueBot NG on English Wikipedia (docs/wikipedia-source.md). ClueBot NG is an AI
// agent that finds vandalism and undoes it. One entry = one edit it undid on one article, proven by fingerprint: the
// article after its change has the SHA-1 it had before the edit it undid, and the undone edit has another.
//
// This file is what the reader serves: GET /read/wikipedia/cluebot-ng, a block of its own on /feed's first page and a
// group of its own on /count. Reads only. Everything that writes, and the table of removals, is the command's
// (scripts/wikipedia-source/): no route reads that table, so something removed and something never listed get the same
// bytes. An entry that Wikipedia was not asked about for SERVED_HOURS is in no answer.
//
// Never here, because never stored: a person's name, address or user id, an edit's summary, any text of an article.
//
// OFF unless WIKIPEDIA_SOURCE_ENV is exactly "on": the route is not there, no statement is issued, and /feed and /count
// are byte for byte what they are without this file. In src/api/**: outside Ponder's build id.

export const WIKIPEDIA_SOURCE_ENV = "NABLAZ_WIKIPEDIA_SOURCE";
export const wikipediaSourceEnabled = (env: Record<string, string | undefined> = process.env) => env[WIKIPEDIA_SOURCE_ENV] === "on";

export type Exec = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export const ENTRIES = "public.nablaz_wikipedia_entries";
/** The version of the approval page every entry cites: Wikipedia:Bots/Requests for approval/ClueBot NG. */
export const APPROVAL_VERSION = 1230350619;
export const SERVED_HOURS = 48;
export const FEED_WIKIPEDIA_MAX = 50;
export const WIKIPEDIA_READ_PATH = "/read/wikipedia/cluebot-ng";
export const WIKIPEDIA_CACHE_CONTROL = "public, max-age=300";
export const EVERYDAY = "everyday agent work";
export const NOT_FOUND = { error: "not found" } as const;
const STORE_NOT_READY = "the store is not ready";

/** The words of an entry. */
const sentences = (article: string) => ({
  agent: "ClueBot NG, an AI agent that checks Wikipedia edits",
  action: `Undid an edit on “${article}”`,
  task: "Approved task: find vandalism on Wikipedia, and undo it.",
  approval: "Approved on Wikipedia, Dec 3 2010.",
  unknown: "NablaZ has not checked whether this edit was vandalism.",
  source: "Read from a public source. NablaZ has no signature from the agent’s operator, and is independent of Wikipedia.",
});

const utc = (v: unknown) => new Date(v instanceof Date ? v : String(v)).toISOString().replace(/\.\d{3}Z$/, "Z");

/** One entry as served. The website is built against these names. */
export function entryView(r: Record<string, unknown>) {
  const [before, undone, after] = [Number(r.before_version), Number(r.undone_version), Number(r.agent_version)];
  const article = String(r.article_title);
  return {
    id: String(after),
    article,
    undoneAt: utc(r.undone_at),
    readAt: utc(r.checked_at),
    secondsAfter: Number(r.seconds_after),
    latest: r.latest === true,
    links: {
      change: `https://en.wikipedia.org/w/index.php?diff=${after}&oldid=${undone}`,
      approval: `https://en.wikipedia.org/w/index.php?oldid=${Number(r.approval_version)}`,
    },
    versions: { before, undone, after },
    fingerprints: { before: String(r.before_sha1), undone: String(r.undone_sha1), after: String(r.agent_sha1) },
    sentences: sentences(article),
  };
}
export type EntryView = ReturnType<typeof entryView>;

const FRESH = `checked_at > now() - interval '${SERVED_HOURS} hours'`;
const NEWEST = "order by undone_at desc, agent_version desc";

type Deps = { enabled?: () => boolean; exec: Exec };
const on = (d: Deps) => (d.enabled ?? wikipediaSourceEnabled)();
/** A failure as logged: the database's code only, never its message. */
const failed = (where: string, e: unknown) => console.error(`wikipedia source: ${where} failed: ${String((e as { code?: unknown })?.code ?? "no code").slice(0, 20)}`);

/** The answer, or null with the switch off: no such route. */
export async function wikipediaRead(d: Deps, entry: string | undefined): Promise<{ status: 200 | 404 | 503; body: unknown; cacheControl: string } | null> {
  if (!on(d)) return null;
  const answer = (status: 200 | 404 | 503, body: unknown) => ({ status, body, cacheControl: status === 503 ? "no-store" : WIKIPEDIA_CACHE_CONTROL });
  try {
    if (entry !== undefined && !/^[1-9][0-9]{0,14}$/.test(entry)) return answer(404, NOT_FOUND);
    const rows = entry === undefined ? await d.exec(`select * from ${ENTRIES} where ${FRESH} ${NEWEST}`) : await d.exec(`select * from ${ENTRIES} where agent_version = $1 and ${FRESH}`, [entry]);
    if (entry !== undefined && !rows.length) return answer(404, NOT_FOUND);
    return answer(200, { source: "wikipedia", agent: "cluebot-ng", entries: rows.map(entryView) });
  } catch (e) {
    failed("read", e);
    return answer(503, { ready: false, reason: STORE_NOT_READY });
  }
}

/** GET /feed's own block: the newest entries, apart from the record's items. A failure here never fails the feed. */
export async function feedWikipedia(d: Deps, limit: number) {
  if (!on(d)) return undefined;
  const head = { label: EVERYDAY, source: "wikipedia", agent: "cluebot-ng", read: WIKIPEDIA_READ_PATH };
  try {
    return { ...head, entries: (await d.exec(`select * from ${ENTRIES} where ${FRESH} ${NEWEST} limit $1`, [Math.min(limit, FEED_WIKIPEDIA_MAX)])).map(entryView) };
  } catch (e) {
    failed("feed", e);
    return { ...head, ready: false, entries: [] };
  }
}

type CountGroup = { label: string; population: string; ready: true; entries: number; bySource: { wikipedia: number } } | { label: string; ready: false };
/** GET /count's own group, refreshed in the background: a request reads memory only, as /count's live count. */
export function wikipediaCounter(d: Deps) {
  let last: CountGroup = { label: EVERYDAY, ready: false };
  return {
    async refresh() {
      if (!on(d)) return;
      try {
        const n = Number((await d.exec(`select count(*)::int as n from ${ENTRIES} where ${FRESH}`))[0]?.n ?? 0);
        last = { label: EVERYDAY, population: "counted apart, never in live or dated", ready: true, entries: n, bySource: { wikipedia: n } };
      } catch (e) {
        failed("count", e);
        last = { label: EVERYDAY, ready: false };
      }
    },
    snapshot: () => (on(d) ? last : null),
  };
}
