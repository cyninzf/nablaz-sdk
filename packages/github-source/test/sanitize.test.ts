import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitize } from "../src/sanitize.ts";
import { Collector } from "../src/ingest.ts";
import { fact } from "../src/facts.ts";

const lines = readFileSync(new URL("./fixtures/events.jsonl", import.meta.url), "utf8").trim().split("\n");
// Every person-identifying string in the fixture: logins, names, emails, profile and avatar URLs.
const PERSONAL = ["jane-fixture-person", "Jane Fixture", "jane@example.invalid", "bob-fixture-owner", "carol-fixture", "dave-fixture-person", "9000001", "9000002", "avatars.githubusercontent"];

test("a fixture with logins comes out clean: no person's login, name, email or profile survives sanitize", () => {
  const kept = lines.map((l) => sanitize(l, "2026-12-10-10")).filter((e) => e !== null);
  const text = JSON.stringify(kept);
  for (const p of PERSONAL) assert.ok(!text.includes(p), `leaked: ${p}`);
  assert.equal(kept.length, 4); // two person events reduced to a class, two agent openings; private and other types dropped
  assert.deepEqual(kept.map((e) => e!.actor.kind), ["person", "agent", "person", "agent"]);
});

test("facts built from the fixture carry no person's data either", () => {
  const c = new Collector();
  for (const l of lines) {
    const e = sanitize(l, "2026-12-10-10");
    if (e) c.add(e);
  }
  const prs = c.prs();
  assert.equal(prs.length, 2);
  const text = JSON.stringify(prs.map((p) => fact(p, "acme-fixture-org/app")));
  for (const p of PERSONAL) assert.ok(!text.includes(p), `leaked: ${p}`);
  const devin = prs.find((p) => p.agent === "devin")!;
  const f = fact(devin, "acme-fixture-org/app");
  assert.equal(f.terms.state, "merged");
  assert.equal(f.terms.mergedBy, "a maintainer");
  assert.deepEqual(f.terms.claims, [{ claim: 'head branch starts with "devin/"', label: "stated by the writer" }]);
  assert.match(f.terms.permission, /^not determinable: GitHub shows this app acting in this repository\. The exact access the repository granted it is not public\.$/);
  assert.ok(!JSON.stringify(f).includes("enforced"));
});

test("a branch name is kept only as a known agent prefix", () => {
  const copilot = sanitize(lines[3]!, "h")!;
  assert.equal(copilot.branchPrefix, undefined); // "carol-fixture/..." is dropped
  assert.equal(sanitize(lines[1]!, "h")!.branchPrefix, "devin");
});
