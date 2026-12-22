// Source 3 frame: re-reads PR #80's exact window (GH Archive hours 2026-11-19-23 .. 2026-12-19-22) with #80's own
// sanitize() and Collector, and writes every agent-opened PR before #80's star filter (repo numeric id, PR number, agent,
// the opened event's id and hour, the last end event). No login, name or text is kept: sanitize() reduces each line first.
//   GHSRC=<path to packages/github-source/src at f20e3ff, PR #80> node --experimental-strip-types s3_rescan.ts <out.json>
import { writeFileSync } from "node:fs";

const src = process.env.GHSRC!;
const { Collector, pool, readHour } = await import(src + "/ingest.ts");
const { windowHours } = await import(src + "/window.ts");
const hours: string[] = windowHours(new Date("2026-12-19T22:00:00Z"), 720);
const c = new Collector();
let lines = 0;
const missing: string[] = [];
await pool(hours, 8, async (h: string) => {
  const r = await readHour(h, (e: any) => c.add(e));
  lines += r.lines;
  if (r.status !== 200) missing.push(h);
});
const prs = c.prs().map((p: any) => ({ key: p.key, agent: p.agent, repoId: p.repoId, number: p.number, openedEventId: p.opened.eventId, openedHour: p.opened.hour, openedAt: p.opened.time, branchPrefix: p.opened.branchPrefix ?? null, end: p.end ? { action: p.end.action, eventId: p.end.eventId, hour: p.end.hour, time: p.end.time, by: p.end.actor.kind } : null }));
writeFileSync(process.argv[2]!, JSON.stringify({ first: hours[0], last: hours[hours.length - 1], hours: hours.length, missing, lines, prs }));
console.log(JSON.stringify({ hours: hours.length, missing: missing.length, lines, prs: prs.length }));
