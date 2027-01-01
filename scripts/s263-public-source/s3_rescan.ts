// Source 3 frame: reads GH Archive hours 2026-11-19-23 .. 2026-12-19-22 with sanitize() and Collector of
// packages/github-source, and writes every agent-opened PR before any filter by stars (repo numeric id, PR number, agent,
// the opened event's id and hour, the last end event). No login, name or text is kept: sanitize() reduces each line first.
//   GHSRC=<path to packages/github-source/src at commit f20e3ff> node --experimental-strip-types s3_rescan.ts <out.json>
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
