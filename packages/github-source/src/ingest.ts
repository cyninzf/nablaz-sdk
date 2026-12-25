// GH Archive ingest: each hour's file is streamed and gunzipped in memory, every line passes sanitize() at once, and
// only agent-opened PRs and the merge/close events of PRs are kept, in memory. No raw line is ever written.

import { get } from "node:https";
import { createGunzip } from "node:zlib";
import { sanitize, type PrEvent } from "./sanitize.ts";

export type HourResult = { hour: string; status: number; lines: number; kept: number };

/** Streams one hour; calls `onEvent` for every kept event. Resolves the hour's HTTP status and line count. */
export function readHour(hour: string, onEvent: (e: PrEvent) => void, host = "https://data.gharchive.org"): Promise<HourResult> {
  return new Promise((resolve, reject) => {
    get(`${host}/${hour}.json.gz`, { headers: { "user-agent": "nablaz-github-source/0 (GH Archive reader)" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) {
        res.resume();
        return resolve({ hour, status, lines: 0, kept: 0 });
      }
      let buf = "";
      let lines = 0;
      let kept = 0;
      const take = (l: string) => {
        if (!l) return;
        lines++;
        const e = sanitize(l, hour);
        if (e) {
          kept++;
          onEvent(e);
        }
      };
      const g = res.pipe(createGunzip());
      g.setEncoding("utf8");
      g.on("data", (c: string) => {
        buf += c;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          take(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      g.on("end", () => {
        take(buf);
        resolve({ hour, status, lines, kept });
      });
      g.on("error", reject);
      res.on("error", reject);
    }).on("error", reject);
  });
}

/** A PR opened by a listed agent, with its last merge or close seen in the window. */
export type AgentPr = {
  key: string;
  agent: string;
  repoId: number;
  number: number;
  opened: PrEvent;
  /** The last of merged / closed / reopened seen after the opening (by time). */
  end?: PrEvent;
};

/** Collects events across hours (in any order) and joins them per PR. */
export class Collector {
  opened = new Map<string, PrEvent>();
  ends = new Map<string, PrEvent>();
  add(e: PrEvent) {
    const k = `${e.repoId}#${e.number}`;
    if (e.action === "opened") {
      if (e.actor.kind === "agent") {
        const prev = this.opened.get(k);
        if (!prev || e.time < prev.time) this.opened.set(k, e);
      }
      return;
    }
    const prev = this.ends.get(k);
    if (!prev || e.time > prev.time) this.ends.set(k, e);
  }
  prs(): AgentPr[] {
    return [...this.opened.entries()].map(([key, o]) => {
      const end = this.ends.get(key);
      const pr: AgentPr = { key, agent: (o.actor as { agent: string }).agent, repoId: o.repoId, number: o.number, opened: o };
      if (end && end.time >= o.time) pr.end = end;
      return pr;
    });
  }
}

/** Runs `f` over `items` with at most `n` in flight. */
export async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const j = i++;
        out[j] = await f(items[j]!);
      }
    }),
  );
  return out;
}
