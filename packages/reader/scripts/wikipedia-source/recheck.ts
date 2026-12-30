// Entries read again, and the removal that follows by itself. An entry goes, for good, when Wikipedia hides or no longer
// has any of its three versions, when its article is gone or is no article any more, and when the article is about a
// living person (then the whole article goes). What the answer does not settle changes nothing: the entry keeps the time
// it was last read, and is not served once that is 48 hours old.

import { ENTRIES, type Exec } from "../../src/api/wikipedia-source.ts";
import { dropArticle, dropEntry, insideRemoval, markChecked } from "./store.ts";
import { BATCH, type Version, type Wikipedia } from "./wikipedia.ts";

export const YOUNG_DAYS = 7;
/** Read again when last read this long ago: under the hour and the day, so an hourly run never skips one. */
export const YOUNG_AFTER_MIN = 30;
export const OLD_AFTER_HOURS = 23;

export type Verdict = "kept" | "hidden" | "gone" | "living" | "removed" | "unread";
type Three = [Version | "gone" | undefined, Version | "gone" | undefined, Version | "gone" | undefined];

/** What an answer says of three versions of one article: the agent's, the undone one, the one before. */
export function standingOf(v: Three, articleId?: number): Exclude<Verdict, "removed"> {
  if (v.some((x) => x === "gone")) return "gone";
  const read = v.filter((x): x is Version => x !== undefined && x !== "gone");
  if (read.some((x) => x.sha1 === null)) return "hidden";
  if (read.some((x) => !x.article || x.articleId !== (articleId ?? read[0]!.articleId))) return "gone";
  if (read.some((x) => x.living === true)) return "living";
  return read.length < 3 || read.some((x) => x.living === null) ? "unread" : "kept";
}

export async function recheck(x: Exec, w: Wikipedia, which: "young" | "old", now: number, tally: Record<Verdict, number>) {
  const edge = new Date(now - YOUNG_DAYS * 86_400_000).toISOString();
  const due = new Date(now - (which === "young" ? YOUNG_AFTER_MIN * 60_000 : OLD_AFTER_HOURS * 3_600_000)).toISOString();
  const rows = await x(`select agent_version, undone_version, before_version, agent_sha1, undone_sha1, before_sha1, article_id from ${ENTRIES} where undone_at ${which === "young" ? ">" : "<="} $1 and checked_at < $2 order by checked_at, agent_version`, [edge, due]);
  const each = Math.floor(BATCH / 3);
  for (let i = 0; i < rows.length; i += each) {
    const group = rows.slice(i, i + each).map((r) => ({ ids: [r.agent_version, r.undone_version, r.before_version].map(Number) as [number, number, number], sha1: [r.agent_sha1, r.undone_sha1, r.before_sha1], articleId: Number(r.article_id) }));
    const { at, found } = await w.versions(group.flatMap((g) => g.ids));
    for (const g of group) {
      const three = g.ids.map((id) => found.get(id)) as Three;
      let v: Verdict = standingOf(three, g.articleId);
      const a = three[0] as Version;
      if (v === "kept" && three.some((t, k) => (t as Version).sha1 !== g.sha1[k])) v = "gone";
      if (v === "kept" && (await insideRemoval(x, { agentVersion: g.ids[0], articleId: g.articleId, articleTitle: a.title }))) v = "removed";
      if (v === "kept") await markChecked(x, g.ids[0], { title: a.title, latest: a.latest, at });
      else if (v === "living") {
        await dropArticle(x, { id: g.articleId, title: (three.find((t) => t && t !== "gone") as Version).title });
      } else if (v !== "unread") await dropEntry(x, g.ids[0]);
      tally[v]++;
    }
  }
}
