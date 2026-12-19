import { test } from "node:test";
import assert from "node:assert/strict";
import { hourName, inWindow, windowBounds, windowHours } from "../src/window.ts";

const last = new Date("2026-12-19T21:37:00Z");

test("GH Archive hour names are not zero-padded in the hour", () => {
  assert.equal(hourName(new Date("2026-12-18T03:00:00Z")), "2026-12-18-3");
  assert.equal(hourName(new Date("2026-12-18T15:59:00Z")), "2026-12-18-15");
  assert.equal(hourName(new Date("2026-01-05T00:00:00Z")), "2026-01-05-0");
});

test("the window is 720 hours, 30 days, ending at the last published hour", () => {
  const h = windowHours(last);
  assert.equal(h.length, 720);
  assert.equal(h.at(-1), "2026-12-19-21");
  assert.equal(h[0], "2026-11-19-22");
  assert.equal(new Set(h).size, 720);
  assert.deepEqual(windowBounds(last), { from: "2026-11-19T22:00:00.000Z", to: "2026-12-19T22:00:00.000Z" });
});

test("inWindow: inclusive start, exclusive end", () => {
  assert.equal(inWindow("2026-11-19T22:00:00Z", last), true);
  assert.equal(inWindow("2026-11-19T21:59:59Z", last), false);
  assert.equal(inWindow("2026-12-19T21:59:59Z", last), true);
  assert.equal(inWindow("2026-12-19T22:00:00Z", last), false);
});
