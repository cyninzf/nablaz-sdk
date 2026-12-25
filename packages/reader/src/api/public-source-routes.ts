// What GET /read, GET /feed and GET /count serve of public-source entries (src/api/public-source.ts), each only with
// NABLAZ_PUBLIC_SOURCE=on. Off: the read's route is not there (publicSourceRead gives null and the path falls through to
// what the reader answers without it), no statement is issued, and /feed and /count carry no public-source key at all.
// On: every answer carries the label and the notices (NOTICES), and the entries are never mixed into the record's own
// items or counts (the feed gives them their own block; /count their own population).
//
// GET /read/public-source/:owner[?repo=<name>][&entry=gh-aw-run-<id>]: one organization's entries (or one repository's,
// or one entry), newest first, at most READ_MAX. An entry that is not there answers a plain not-found, the same bytes
// whether it was never listed or was removed. The path has the front's /read/<x>/<y> shape (packages/mcp/src/http.ts
// READ_PATH), so the front needs no change: it relays, and the reader decides.

import { ENTRY_ID, GH_AW_LABEL, NOTICES, countBlock, publicSourceEnabled, readView } from "./public-source.ts";
import { READ_MAX, counts, entriesOf, entryById, recentEntries, type Exec } from "./public-source-store.ts";

export const PUBLIC_SOURCE_READ_PATH = "/read/public-source/:owner";
export const FEED_PUBLIC_SOURCE_MAX = 50;
/** GitHub's own rules for an owner login and a repository name. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
export const STORE_NOT_READY = "the public-source store is not migrated on this database";

export type PublicSourceDeps = { enabled?: () => boolean; exec: Exec };
type Answer = { status: 200 | 400 | 404 | 503; body: unknown };

const missingTable = (e: unknown) => /does not exist|undefined_table|42P01/.test(String((e as { message?: unknown })?.message ?? e) + String((e as { code?: unknown })?.code ?? ""));

export const NOT_FOUND = { error: "not found" } as const;

/** The answer, or null with the flag off: no such route. */
export async function publicSourceRead(d: PublicSourceDeps, owner: string, q: { repo?: string; entry?: string }): Promise<Answer | null> {
  if (!(d.enabled ?? publicSourceEnabled)()) return null;
  if (!OWNER.test(owner)) return { status: 400, body: { error: "not a GitHub organization login" } };
  if (q.repo !== undefined && !REPO.test(q.repo)) return { status: 400, body: { error: "not a GitHub repository name" } };
  if (q.entry !== undefined && !ENTRY_ID.test(q.entry)) return { status: 400, body: { error: "not a public-source entry id (gh-aw-run-<run id>)" } };
  try {
    const rows = q.entry ? [await entryById(d.exec, q.entry)].filter((x) => x !== null) : await entriesOf(d.exec, owner, q.repo ?? null);
    const mine = rows.filter((r) => {
      const e = JSON.parse(r.body) as { subject: { owner: string; repo: string } };
      return e.subject.owner.toLowerCase() === owner.toLowerCase() && (q.repo === undefined || e.subject.repo.toLowerCase() === q.repo.toLowerCase());
    });
    if (q.entry && !mine.length) return { status: 404, body: NOT_FOUND };
    return {
      status: 200,
      body: {
        label: GH_AW_LABEL,
        ownerSigned: false,
        ...NOTICES,
        subject: { owner, repo: q.repo ?? null },
        entries: mine.map(readView),
        more: !q.entry && rows.length >= READ_MAX,
      },
    };
  } catch (e) {
    if (missingTable(e)) return { status: 503, body: { ready: false, reason: STORE_NOT_READY } };
    throw e;
  }
}

/** GET /feed's own block (flag on only): the newest entries, each a short item, apart from the record's items. */
export async function feedPublicSource(d: PublicSourceDeps, limit: number) {
  if (!(d.enabled ?? publicSourceEnabled)()) return undefined;
  try {
    const rows = await recentEntries(d.exec, Math.min(limit, FEED_PUBLIC_SOURCE_MAX));
    return {
      label: GH_AW_LABEL,
      ...NOTICES,
      population: "apart from items, never counted with them",
      items: rows.map((r) => {
        const v = readView(r);
        const e = v.entry;
        return {
          kind: "public-source entry",
          label: e.label,
          id: e.id,
          subject: `${e.subject.owner}/${e.subject.repo}`,
          occurredAt: e.occurredAt,
          readAt: e.readAt,
          source: e.source,
          note: e.note,
          independence: e.independence,
          removalContact: e.removalContact,
          action: e.facts.actions.map((a) => `${a.value.kind} #${a.value.number}`),
          outcome: e.facts.outcome.value.outcome,
          acceptedBy: e.facts.outcome.value.acceptedBy,
          permission: e.facts.permission.value.label,
          run: e.run.url,
          read: `/read/public-source/${e.subject.owner}?entry=${e.id}`,
          sourceStatus: v.sourceStatus,
        };
      }),
    };
  } catch (e) {
    if (missingTable(e)) return { label: GH_AW_LABEL, ready: false, reason: STORE_NOT_READY, items: [] };
    throw e;
  }
}

/** GET /count's own population, refreshed in the background so a request reads memory only (as /count's live count). */
export function publicSourceCounter(d: PublicSourceDeps) {
  let last: ReturnType<typeof countBlock> | { kind: "public-source entry"; label: string; ready: false; reason: string } | null = null;
  return {
    async refresh() {
      if (!(d.enabled ?? publicSourceEnabled)()) return;
      try {
        last = countBlock(await counts(d.exec));
      } catch (e) {
        last = { kind: "public-source entry", label: GH_AW_LABEL, ready: false, reason: missingTable(e) ? STORE_NOT_READY : "count failed" };
      }
    },
    snapshot: () => ((d.enabled ?? publicSourceEnabled)() ? last : null),
  };
}
