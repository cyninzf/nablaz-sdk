import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce, verdict } from "../src/repos.ts";

const body = (stars: number, ownerType: string, login: string, priv = false) => ({ stargazers_count: stars, private: priv, full_name: `${login}/r`, owner: { login, type: ownerType } });

test("star filter: 100 and over pass, 99 does not", () => {
  assert.deepEqual(verdict(reduce(1, 200, body(100, "Organization", "acme"), "e")), { keep: true, name: "acme/r" });
  assert.deepEqual(verdict(reduce(1, 200, body(99, "Organization", "acme"), "e")), { keep: false, reason: "under 100 stars" });
});

test("private, missing and our own repositories are excluded", () => {
  assert.equal(verdict(reduce(1, 200, body(500, "Organization", "acme", true), "e")).keep, false);
  assert.equal(verdict(reduce(1, 404, null, undefined)).keep, false);
  assert.deepEqual(verdict(reduce(1, 200, body(500, "User", "cyninzf"), "e")), { keep: false, reason: "our own repository" });
  assert.equal(verdict(undefined).keep, false);
});

test("a user-owned repository passes with its name withheld, and the cache never stores the name", () => {
  const r = reduce(1, 200, body(5000, "User", "erin-fixture-person"), "e");
  assert.ok(!JSON.stringify(r).includes("erin-fixture-person"));
  assert.deepEqual(verdict(r), { keep: true, name: null });
});
