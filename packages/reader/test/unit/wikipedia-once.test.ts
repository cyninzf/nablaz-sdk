// The command "once" (scripts/wikipedia-source/run.ts) against a made-up Wikipedia (wikipedia-fake.ts): what becomes an
// entry and what never does, no person anywhere, the limits on requests, being told to wait or to stop, and running twice.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCK, MAX_ENTRIES, once } from "../../scripts/wikipedia-source/run";
import { removeAsked } from "../../scripts/wikipedia-source/store";
import { GAP_MS, MAX_REFUSALS, USER_AGENT, retryAfterMs, sleep } from "../../scripts/wikipedia-source/wikipedia";
import type { Exec } from "../../src/api/wikipedia-source";
import { Fake, NOW, SECRETS, sha1, store } from "./wikipedia-fake";

let s: Awaited<ReturnType<typeof store>>;
let f: Fake;
beforeAll(async () => void (s = await store()), 60_000);
afterAll(() => s.close());
beforeEach(async () => {
  await s.clear();
  f = new Fake();
});
afterEach(() => void vi.restoreAllMocks());

const run = async (o: Parameters<Fake["io"]>[0] = {}, x: Exec = s.x) => {
  const r = await once(x, f.io(o));
  if (!r.ran) throw new Error(r.reason);
  return r;
};
const rows = () => s.x("select * from public.nablaz_wikipedia_entries order by agent_version");
const ids = async () => (await rows()).map((r) => Number(r.agent_version));

describe("an entry", () => {
  it("holds the three versions and fingerprints, the article, the time, the seconds, the approval's version, latest and when read", async () => {
    f.undoing(100, { title: "An article", seconds: 7 });
    expect(await run()).toMatchObject({ stopped: null, botRight: "held", livingCategory: "in use", changes: { seen: 1, written: 1 }, entries: { listed: 1, notReadFor48Hours: 0 } });
    const [r] = await rows();
    expect(r).toMatchObject({
      before_sha1: sha1("good 100"), undone_sha1: sha1("bad 100"), agent_sha1: sha1("good 100"), article_title: "An article", seconds_after: 7, latest: true,
    });
    expect([r!.before_version, r!.undone_version, r!.agent_version, r!.article_id, r!.approval_version].map(Number)).toEqual([101, 102, 103, 100, 1230350619]);
    expect(new Date(r!.undone_at as string).getTime()).toBe(NOW - 3_600_000);
    expect(new Date(r!.checked_at as string).getTime()).toBeGreaterThan(NOW);
  });
  it("no entry: the undoing is not proven by fingerprint", async () => {
    f.undoing(100, { afterText: "another text" });
    f.undoing(200, { undoneText: "good 200" }); // the undone edit changed nothing
    f.undoing(300).revs[1]!.parent = 0; // the undone edit made the article: there is no version before it
    // Two edits undone at once: the version before the last of them is not what the article went back to.
    const two = f.undoing(400);
    two.revs[0]!.text = "bad too";
    expect((await run()).changes).toMatchObject({ seen: 4, written: 0, notListed: { "not proven": 4 } });
    expect(await ids()).toEqual([]);
  });
  it("no entry: the article is about a living person", async () => {
    f.undoing(100, { living: true });
    f.undoing(200);
    expect((await run()).changes).toMatchObject({ written: 1, notListed: { "about a living person": 1 } });
    expect(await ids()).toEqual([203]);
  });
  it("no entry: the category or the fingerprint cannot be read", async () => {
    f.undoing(100);
    const broken: ((b: Record<string, any>) => unknown)[] = [
      (b) => (b.query.pages[0].categories = "unreadable"),
      (b) => (b.warnings = { categories: { warnings: "x" } }),
      (b) => delete b.batchcomplete,
      (b) => b.query.pages[0].revisions.forEach((r: any) => delete r.sha1),
    ];
    for (const br of broken) {
      f.over = (q) => {
        if (!q.get("revids")) return null;
        const b = f.plain(q);
        if (b.query.pages) br(b);
        return b;
      };
      expect((await run()).changes, String(br)).toMatchObject({ written: 0, notListed: { "not read": 1 } });
    }
    f.over = () => null;
    expect((await run()).changes.written).toBe(1); // and it is listed once they can be
  });
  for (const k of [0, 1, 2])
    it(`no entry: version ${["before", "undone", "after"][k]} is hidden or gone`, async () => {
      f.undoing(100).revs[k]!.hidden = true;
      f.undoing(200).revs[k]!.missing = true;
      f.undoing(300);
      await run();
      expect(await ids()).toEqual([303]);
    });
  it("no new entries when the bot right is gone or cannot be read, or the category of living people is not in use", async () => {
    f.undoing(100);
    f.groups = ["reviewer"];
    expect(await run()).toMatchObject({ botRight: "NOT HELD: no new entries", changes: { seen: 0 } });
    f.groups = null;
    expect(await run()).toMatchObject({ botRight: "not readable: no new entries", changes: { seen: 0 } });
    f.groups = ["bot"];
    f.livingSize = 12;
    expect(await run()).toMatchObject({ livingCategory: "NOT IN USE: no new entries", changes: { seen: 0 } });
    expect(await ids()).toEqual([]);
  });
});

describe("no person", () => {
  it("is asked for, stored, reported or logged; the made-up one was in every answer", async () => {
    const said: string[] = [];
    for (const m of ["log", "error", "warn", "info", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => void said.push(a.map(String).join(" ")));
    const sent: string[] = [];
    f.undoing(100);
    f.undoing(200, { living: true });
    const io = f.io();
    const fetch = (async (u: string, i: RequestInit) => {
      const r = await io.fetch(u, i);
      sent.push(await r.clone().text());
      return r;
    }) as unknown as typeof globalThis.fetch;
    const report = JSON.stringify([await run({ fetch }), await run({ fetch })]);
    expect(sent.filter((t) => t.includes("Made-Up Person")).length).toBeGreaterThan(3);
    const kept = JSON.stringify([await rows(), await s.x("select * from public.nablaz_wikipedia_removals")]);
    for (const x of SECRETS) for (const t of [report, kept, said.join("\n")]) expect(t).not.toContain(x);
    for (const a of f.asked) expect(`${a.q.get("rvprop")},${a.q.get("ucprop")},${a.q.get("leprop")}`).not.toMatch(/user|comment|content|tags/);
    const cols = (await s.x("select column_name from information_schema.columns where table_name like 'nablaz_wikipedia%'")).map((c) => c.column_name).join(" ");
    expect(cols).not.toMatch(/user|name|address|comment|summary|text|content/);
  });
  it("is in an error: a failed request, a refusal and an answer that is no JSON say only what this code says", async () => {
    const page = `<html>${SECRETS.join(" ")}</html>`;
    for (const [bad, words] of [
      [() => new Response(page, { status: 403 }), "Wikipedia answered 403"],
      [() => new Response(page, { status: 200 }), "an answer of Wikipedia's was not readable"],
      [() => ({ error: { code: SECRETS[0], info: page } }), "Wikipedia answered with an error"],
      [() => new Response(page, { status: 429 }), `Wikipedia refused the same request ${MAX_REFUSALS} times`],
    ] as const) {
      f = new Fake();
      f.over = bad;
      expect(await run()).toMatchObject({ stopped: words });
    }
    f = new Fake();
    const fetch = (async () => {
      throw new Error(page);
    }) as unknown as typeof globalThis.fetch;
    expect(JSON.stringify(await run({ fetch }))).not.toContain("SECRET");
  });
});

describe("the limits", () => {
  it("one request at a time, never more than 200 in any hour, across runs too, each with the reader's own User-Agent", async () => {
    for (let i = 1; i <= 900; i++) f.undoing(i * 10, { agoMin: 6 * 1440 - i });
    let open = 0;
    const io = f.io();
    const fetch = (async (u: string, i: RequestInit) => {
      expect(++open).toBe(1);
      await Promise.resolve();
      const r = await io.fetch(u, i);
      open--;
      return r;
    }) as unknown as typeof globalThis.fetch;
    // Back to back, each with every entry due again: 60 requests or so a run, and no pause but the command's own.
    for (let i = 0; i < 5; i++) {
      await run({ fetch });
      await s.x("update public.nablaz_wikipedia_entries set checked_at = '2026-12-01T00:00:00Z'");
    }
    const at = f.asked.map((a) => a.at);
    expect(at.length).toBeGreaterThan(250);
    expect(at[0]! - NOW).toBeGreaterThanOrEqual(1000); // a run waits before its first request: the last run's may be just past
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(GAP_MS);
    for (let i = 200; i < at.length; i++) expect(at[i]! - at[i - 200]!).toBeGreaterThan(3_600_000);
    expect(new Set(f.asked.map((a) => a.agent))).toEqual(new Set([USER_AGENT]));
    expect(USER_AGENT).toBe("NablaZ/0.1 (https://nablaz.io; support@nablaz.io)");
  }, 60_000);
  it("at most 7 days back and 1,000 entries in one run; the next goes on where it ended", async () => {
    f.undoing(5, { agoMin: 7 * 1440 + 10 });
    for (let i = 1; i <= 1040; i++) f.undoing(i * 10, { agoMin: 6 * 1440 - i });
    expect((await run()).changes.written).toBe(MAX_ENTRIES);
    expect((await run()).changes.written).toBe(40);
    const got = await ids();
    expect(got.length).toBe(1040);
    expect(got).not.toContain(8);
  }, 60_000);
  it("a run ends when its requests are used up, and keeps what it wrote", async () => {
    for (let i = 1; i <= 200; i++) f.undoing(i * 10);
    const r = await run({ maxRequests: 6 });
    expect(r).toMatchObject({ stopped: "this run's requests are used up", requests: 6 });
    expect((await ids()).length).toBe(50);
  });
});

describe("told to wait", () => {
  const once429 = (h: Record<string, string>, status = 429) => {
    f.undoing(100);
    f.over = (_, n) => (n === 1 ? new Response("", { status, headers: h }) : null);
  };
  it("429 with Retry-After in seconds: it waits that long, then asks the same again", async () => {
    once429({ "retry-after": "4000" });
    expect(await run()).toMatchObject({ stopped: null, refused: 1, changes: { written: 1 } });
    expect(f.asked[1]!.at - f.asked[0]!.at).toBeGreaterThanOrEqual(4_000_000);
    expect(f.asked[1]!.q.toString()).toBe(f.asked[0]!.q.toString());
  });
  it("429 with Retry-After as a date", async () => {
    once429({ "retry-after": new Date(NOW + 7_200_000).toUTCString() });
    await run();
    expect(f.asked[1]!.at).toBeGreaterThanOrEqual(NOW + 7_200_000);
    expect([retryAfterMs("5", NOW), retryAfterMs("soon", NOW), retryAfterMs(null, NOW), retryAfterMs("", NOW)]).toEqual([5000, null, null, null]);
  });
  it("429 without Retry-After: a minute, then twice that each time, and the run ends after five in a row", async () => {
    f.over = () => new Response("", { status: 429 });
    expect(await run()).toMatchObject({ requests: MAX_REFUSALS, refused: MAX_REFUSALS, changes: { seen: 0 } });
    const gaps = f.asked.slice(1).map((a, i) => a.at - f.asked[i]!.at);
    expect(gaps).toEqual([60_000, 120_000, 240_000, 480_000]);
  });
  it("the API's own maxlag, and 503, are waits too; every request offers maxlag", async () => {
    f.undoing(100);
    f.over = (_, n) => (n === 1 ? new Response(JSON.stringify({ error: { code: "maxlag" } }), { headers: { "retry-after": "90" } }) : n === 2 ? new Response("", { status: 503, headers: { "retry-after": "200" } }) : null);
    expect(await run()).toMatchObject({ refused: 2, changes: { written: 1 } });
    expect(f.asked[1]!.at - f.asked[0]!.at).toBeGreaterThanOrEqual(90_000);
    expect(f.asked[2]!.at - f.asked[1]!.at).toBeGreaterThanOrEqual(200_000);
    for (const a of f.asked) expect(a.q.get("maxlag")).toBe("5");
  });
});

describe("told to stop", () => {
  it("it asks nothing more, keeps what it wrote, and the next run goes on", async () => {
    for (let i = 1; i <= 120; i++) f.undoing(i * 10);
    const c = new AbortController();
    f.over = (q, n) => (n === 6 ? (c.abort(), null) : null);
    expect(await run({ signal: c.signal })).toMatchObject({ stopped: "told to stop" });
    const asked = f.asked.length;
    expect(asked).toBe(6);
    expect((await ids()).length).toBe(50);
    await run();
    expect((await ids()).length).toBe(120);
  });
  it("a wait ends at once", async () => {
    const c = new AbortController();
    const t = Date.now();
    setTimeout(() => c.abort(), 20);
    await sleep(3_600_000, c.signal);
    expect(Date.now() - t).toBeLessThan(5_000);
  });
});

describe("run twice", () => {
  it("one after the other, and both at once without the lock: no entry twice, and nothing written over", async () => {
    for (let i = 1; i <= 30; i++) f.undoing(i * 10);
    await run();
    const first = await ids();
    await run();
    expect(await ids()).toEqual(first);
    await s.clear();
    const free: Exec = (t, p) => (/advisory/.test(t) ? Promise.resolve([{ ok: true }]) : s.x(t, p));
    const g = new Fake();
    g.pages = f.pages;
    const [a, b] = await Promise.all([once(free, f.io()), once(free, g.io())]);
    expect((a as any).changes.written + (b as any).changes.written).toBe(30);
    expect(await ids()).toEqual(first);
  });
  it("a second run beside one at work asks nothing and writes nothing", async () => {
    f.undoing(100);
    const held: Exec = (t, p) => (/pg_try_advisory_lock/.test(t) ? Promise.resolve([{ ok: false }]) : s.x(t, p));
    expect(await once(held, f.io())).toEqual({ ran: false, reason: "another run is at work" });
    expect(f.asked).toEqual([]);
    expect(await ids()).toEqual([]);
  });
  it("the lock is given back, after a failure too", async () => {
    const seen: string[] = [];
    const x: Exec = (t, p) => {
      seen.push(t);
      return /max\(undone_at\)/.test(t) ? Promise.reject(new Error("lost")) : s.x(t, p);
    };
    await expect(once(x, f.io())).rejects.toThrow("lost");
    expect(seen.at(-1)).toContain(`pg_advisory_unlock(${LOCK})`);
  });
  it("an entry removed, then met again by a run, stays gone; by its number it is not even asked for", async () => {
    f.undoing(100, { title: "One" });
    f.undoing(200, { title: "Two" });
    f.undoing(300, { title: "Three" });
    await run();
    await removeAsked(s.x, { entry: "103" });
    await removeAsked(s.x, { article: "Two" });
    f.asked = [];
    expect((await run()).changes).toMatchObject({ seen: 1, written: 0, notListed: { "removed on request or already listed": 1 } });
    expect(await ids()).toEqual([303]);
    expect(f.asked.some((a) => a.q.get("revids")?.split("|").includes("103"))).toBe(false);
  });
});

describe("the command", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const cli = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "scripts/wikipedia-source/wikipedia-source.ts", ...args], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH!, ...env } });
  it("does nothing with the switch off, whatever else is given, and refuses what it does not know", () => {
    for (const v of [undefined, "ON", "1", "true"]) {
      const r = cli(["once", "--db", "/nonexistent/x"], v ? { NABLAZ_WIKIPEDIA_SOURCE: v } : {});
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("NABLAZ_WIKIPEDIA_SOURCE is not on");
    }
    for (const a of [[], ["remove"], ["remove", "article"], ["once", "twice"], ["once", "--db"]]) expect(cli(a, { NABLAZ_WIKIPEDIA_SOURCE: "on" }).stderr).toContain("commands:");
  }, 60_000);
  it("prints a database failure's code, never the address it was given", () => {
    const r = cli(["remove", "entry", "5"], { NABLAZ_WIKIPEDIA_DATABASE_URL: "postgres://SECRET-USER:SECRET-WORD@127.0.0.1:1/x" });
    expect(r.stderr.trim()).toBe("failed: ECONNREFUSED");
    expect(r.stdout).toBe("");
  });
});
