import { test } from "node:test";
import assert from "node:assert/strict";
import { reducePull } from "../src/enrich.ts";
import { fact } from "../src/facts.ts";

const body = (author: string, mergedBy: string | null) => ({
  user: { login: author, id: 1, avatar_url: "https://avatars.githubusercontent.com/u/1" },
  state: mergedBy ? "closed" : "open",
  merged: !!mergedBy,
  merged_at: mergedBy ? "2026-12-12T10:00:00Z" : null,
  closed_at: mergedBy ? "2026-12-12T10:00:00Z" : null,
  merged_by: mergedBy ? { login: mergedBy, name: "Frank Fixture", email: "frank@example.invalid" } : null,
  body: "Co-authored-by: Frank Fixture <frank@example.invalid>",
});

test("the API answer is reduced to classes: no login, name or email is kept", () => {
  const r = reducePull("5#1", "devin", 200, body("devin-ai-integration[bot]", "frank-fixture-person"), "e");
  const text = JSON.stringify(r);
  for (const p of ["frank", "Frank", "example.invalid", "avatars"]) assert.ok(!text.includes(p), p);
  assert.equal(r.authorIsAgent, true);
  assert.equal(r.mergedBy, "a maintainer");
});

test("merger classes: the agent itself, a bot, a maintainer; the author must be the agent's account", () => {
  assert.equal(reducePull("k", "devin", 200, body("devin-ai-integration[bot]", "devin-ai-integration[bot]")).mergedBy, "the agent itself");
  assert.equal(reducePull("k", "devin", 200, body("devin-ai-integration[bot]", "mergify[bot]")).mergedBy, "a bot");
  assert.equal(reducePull("k", "devin", 200, body("some-person", null)).authorIsAgent, false);
});

test("a fact from the API record says merged by a maintainer and cites the API", () => {
  const pr = {
    key: "5#1", agent: "devin", repoId: 5, number: 1,
    opened: { eventId: "9", hour: "2026-12-10-10", action: "opened", time: "2026-12-10T10:00:00Z", repoId: 5, number: 1, actor: { kind: "agent" as const, agent: "devin" } },
    api: reducePull("5#1", "devin", 200, body("devin-ai-integration[bot]", "frank-fixture-person")),
  };
  const f = fact(pr, "acme-fixture-org/app", "2026-12-19T23:00:00.000Z");
  assert.equal(f.terms.state, "merged");
  assert.equal(f.terms.mergedBy, "a maintainer");
  assert.equal(f.terms.mergedAt, "2026-12-12T10:00:00Z");
  assert.ok(!JSON.stringify(f).includes("frank"));
  assert.ok(!JSON.stringify(f).includes("enforced"));
});
