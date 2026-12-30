// Removal of a Wikipedia entry (scripts/wikipedia-source/store.ts, recheck.ts): by request, and by itself. What is
// removed leaves every answer and never comes back; the answers cannot tell it from what was never listed.

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { feedWikipedia, wikipediaCounter, wikipediaRead } from "../../src/api/wikipedia-source";
import { recheck, type Verdict } from "../../scripts/wikipedia-source/recheck";
import { REMOVALS, WIKIPEDIA_DDL, putEntry, removeAsked, titleOf, type Entry } from "../../scripts/wikipedia-source/store";
import { Fake, SECRETS, sha1, store, type Page } from "./wikipedia-fake";

let s: Awaited<ReturnType<typeof store>>;
let f: Fake;
beforeAll(async () => void (s = await store()), 60_000);
afterAll(() => s.close());
beforeEach(async () => {
  await s.clear();
  f = new Fake(Date.now()); // the served answers go by the database's clock
});

const entryOf = (p: Page, over: Partial<Entry> = {}): Entry => {
  const [b, u, a] = p.revs as [any, any, any];
  return { agentVersion: a.id, undoneVersion: u.id, beforeVersion: b.id, agentSha1: sha1(a.text), undoneSha1: sha1(u.text), beforeSha1: sha1(b.text), articleId: p.id, articleTitle: p.title, undoneAt: a.at, secondsAfter: 4, latest: true, checkedAt: new Date(f.t - 3_600_000).toISOString(), ...over };
};
const add = (n0: number, o: Parameters<Fake["undoing"]>[1] = {}) => {
  const p = f.undoing(n0, o);
  return putEntry(s.x, entryOf(p)).then((w) => (expect(w).toBe(true), p));
};
const d = () => ({ enabled: () => true, exec: s.x });
const listed = async () => ((await wikipediaRead(d(), undefined))!.body as any).entries.map((e: any) => Number(e.id)).sort((a: number, b: number) => a - b);
const again = async (which: "young" | "old" = "young", over = {}) => {
  const tally: Record<Verdict, number> = { kept: 0, hidden: 0, gone: 0, living: 0, removed: 0, unread: 0 };
  await recheck(s.x, f.client(over), which, f.t, tally);
  return tally;
};
/** No answer names it, and its own answer has the bytes of one never listed. */
async function leftEveryAnswer(id: number, title: string) {
  const never = await wikipediaRead(d(), "424242");
  expect(await wikipediaRead(d(), String(id))).toEqual(never);
  expect(never).toMatchObject({ status: 404, body: { error: "not found" } });
  const c = wikipediaCounter(d());
  await c.refresh();
  for (const a of [await wikipediaRead(d(), undefined), await feedWikipedia(d(), 50), c.snapshot()]) {
    expect(JSON.stringify(a)).not.toContain(String(id));
    expect(JSON.stringify(a)).not.toContain(title);
  }
  return c.snapshot();
}

describe("the tables", () => {
  it("are the migration's, statement for statement", () => {
    const file = readFileSync(new URL("../../migrations/s278-0001-wikipedia-source.sql", import.meta.url), "utf8");
    const plain = (t: string) => t.replace(/^--.*$/gm, "").replace(/\s+/g, " ").trim();
    expect(plain(file)).toBe(plain(WIKIPEDIA_DDL.map((x) => `${x};`).join("\n")));
  });
  it("refuse an undoing that is not proven", async () => {
    const e = entryOf(f.undoing(100));
    await expect(putEntry(s.x, { ...e, agentSha1: sha1("other") })).rejects.toThrow();
    await expect(putEntry(s.x, { ...e, undoneSha1: e.beforeSha1 })).rejects.toThrow();
  });
});

describe("removal on request", () => {
  it("one entry: it leaves every answer, what is beside it stays, and it never comes back", async () => {
    const p = await add(100, { title: "One" });
    await add(200, { title: "Two" });
    expect(await listed()).toEqual([103, 203]);
    expect(await removeAsked(s.x, { entry: "103" })).toEqual({ entriesRemoved: 1 });
    expect(await leftEveryAnswer(103, "One")).toMatchObject({ entries: 1 });
    expect(await putEntry(s.x, entryOf(p))).toBe(false);
    expect(await listed()).toEqual([203]);
    // The same article may still be listed with another undoing.
    expect(await putEntry(s.x, { ...entryOf(p), agentVersion: 150 })).toBe(true);
  });
  for (const by of ["title", "title as an address has it", "id"] as const)
    it(`one article, by ${by}: every entry on it goes, later ones too, under its new title too`, async () => {
      const p = await add(100, { title: "Some article" });
      await putEntry(s.x, { ...entryOf(p), agentVersion: 150 });
      await add(200, { title: "Two" });
      expect(await removeAsked(s.x, by === "id" ? { articleId: "100" } : { article: by === "title" ? "Some article" : "some_article" })).toEqual({ entriesRemoved: 2 });
      await leftEveryAnswer(103, "Some article");
      expect(await listed()).toEqual([203]);
      expect(await putEntry(s.x, { ...entryOf(p), agentVersion: 160 })).toBe(false);
      expect(await putEntry(s.x, { ...entryOf(p), agentVersion: 161, articleTitle: "New title" })).toBe(false);
      expect(await putEntry(s.x, { ...entryOf(p), agentVersion: 162, articleId: 999 })).toBe(false);
    });
  it("what is not listed can be removed before it ever is, and a removal can be asked twice", async () => {
    const p = f.undoing(100, { title: "Not yet" });
    for (let i = 0; i < 2; i++) expect(await removeAsked(s.x, { article: "Not yet" })).toEqual({ entriesRemoved: 0 });
    expect(await putEntry(s.x, entryOf(p))).toBe(false);
  });
  it("an entry whose article is later renamed to a removed title goes when it is read again", async () => {
    const p = await add(100, { title: "Before" });
    await removeAsked(s.x, { article: "After" });
    p.title = "After";
    expect(await again()).toMatchObject({ removed: 1, kept: 0 });
    await leftEveryAnswer(103, "After");
  });
  it("refuses what is no id, and keeps only fingerprints", async () => {
    for (const r of [{ entry: "0" }, { entry: "12a" }, { articleId: "x" }, { article: " _ " }]) await expect(removeAsked(s.x, r)).rejects.toThrow(/not an|no article/);
    await add(100, { title: "Some article" });
    await removeAsked(s.x, { article: "Some article" });
    const kept = await s.x(`select * from ${REMOVALS}`);
    expect(kept.length).toBe(2);
    for (const k of kept) expect(Object.keys(k).sort()).toEqual(["key", "removed_at"]);
    expect(JSON.stringify(kept)).not.toContain("Some article");
    expect(titleOf("some_article  x")).toBe("Some article x");
  });
});

describe("removal by itself", () => {
  const cases: [string, keyof Record<Verdict, number>, (p: Page) => void][] = [
    ["the agent's version is hidden", "hidden", (p) => (p.revs[2]!.hidden = true)],
    ["the undone version is hidden", "hidden", (p) => (p.revs[1]!.hidden = true)],
    ["the version before is hidden", "hidden", (p) => (p.revs[0]!.hidden = true)],
    ["the agent's version is deleted", "gone", (p) => (p.revs[2]!.missing = true)],
    ["the undone version is deleted", "gone", (p) => (p.revs[1]!.missing = true)],
    ["the version before is deleted", "gone", (p) => (p.revs[0]!.missing = true)],
    ["the article is gone", "gone", (p) => p.revs.forEach((r) => (r.missing = true))],
    ["the article is moved out of the articles", "gone", (p) => (p.ns = 118)],
    ["the article becomes one about a living person", "living", (p) => (p.living = true)],
  ];
  for (const [what, why, change] of cases)
    for (const which of ["young", "old"] as const)
      it(`${what} (${which}): the entry goes, and stays gone when Wikipedia has it back`, async () => {
        const o = { title: "One", agoMin: which === "young" ? 60 : 8 * 1440 };
        const p = f.undoing(100, o);
        const checkedAt = new Date(f.t - 25 * 3_600_000).toISOString();
        await putEntry(s.x, entryOf(p, { checkedAt }));
        await putEntry(s.x, entryOf(f.undoing(200, { ...o, title: "Two" }), { checkedAt }));
        const was = structuredClone(p);
        change(p);
        expect(await again(which)).toMatchObject({ [why]: 1, kept: 1 });
        await leftEveryAnswer(103, "One");
        expect(await listed()).toEqual([203]);
        Object.assign(p, was);
        expect(await putEntry(s.x, entryOf(p))).toBe(false);
      });
  it("an article about a living person goes whole: no later undoing on it is listed", async () => {
    const p = await add(100, { title: "One" });
    p.living = true;
    await again();
    p.living = false;
    expect(await putEntry(s.x, { ...entryOf(p), agentVersion: 150 })).toBe(false);
  });
  it("what the answer does not settle removes nothing and does not count as read", async () => {
    await add(100);
    const before = await s.x("select checked_at from public.nablaz_wikipedia_entries");
    const broken: ((b: Record<string, any>) => unknown)[] = [
      (b) => delete b.batchcomplete,
      (b) => (b.warnings = { categories: { warnings: "x" } }),
      (b) => (b.query.pages[0].categories = "unreadable"),
      (b) => delete b.query.pages[0].revisions[1].sha1,
      (b) => b.query.pages[0].revisions.pop(),
      (b) => delete b.query,
    ];
    for (const br of broken) {
      f.over = (q) => {
        const b = f.plain(q);
        br(b);
        return b;
      };
      expect(await again(), String(br)).toMatchObject({ unread: 1, kept: 0, gone: 0, hidden: 0 });
    }
    expect(await s.x("select checked_at from public.nablaz_wikipedia_entries")).toEqual(before);
    expect(await listed()).toEqual([103]);
  });
  it("an entry read again carries the time it was read, the article's present title, and whether the change is the latest", async () => {
    const p = await add(100);
    p.title = "Renamed";
    p.revs.push({ id: 190, parent: 103, at: p.revs[2]!.at, text: "later" });
    expect(await again()).toMatchObject({ kept: 1 });
    const [e] = ((await wikipediaRead(d(), "103"))!.body as any).entries;
    expect(e).toMatchObject({ article: "Renamed", latest: false, readAt: new Date(f.t).toISOString().replace(/\.\d{3}Z$/, "Z") });
  });
  it("sixty entries take four requests, and no person is in the tables", async () => {
    for (let i = 1; i <= 60; i++) await add(i * 100);
    expect(await again()).toMatchObject({ kept: 60 });
    expect(f.asked.length).toBe(4);
    const all = JSON.stringify([await s.x("select * from public.nablaz_wikipedia_entries"), await s.x(`select * from ${REMOVALS}`)]);
    for (const x of SECRETS) expect(all).not.toContain(x);
  });
});
