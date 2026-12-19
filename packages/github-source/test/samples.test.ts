import { test } from "node:test";
import assert from "node:assert/strict";
import { pickSamples } from "../src/run.ts";

const row = (agent: string, i: number) => ({ pr: { key: `${agent}${i}`, agent, repoId: 1, number: i, opened: { eventId: "e", hour: "h", action: "opened", time: `2026-12-${String(10 + (i % 9)).padStart(2, "0")}T00:00:00Z`, repoId: 1, number: i, actor: { kind: "agent" as const, agent } } } });

test("samples: exactly n when there are enough, spread over agents", () => {
  const rows = [...Array.from({ length: 40 }, (_, i) => row("devin", i)), ...Array.from({ length: 3 }, (_, i) => row("cursor", i)), row("claude", 1)];
  const s = pickSamples(rows, 20);
  assert.equal(s.length, 20);
  assert.equal(s.filter((r) => r.pr.agent === "cursor").length, 3);
  assert.equal(s.filter((r) => r.pr.agent === "claude").length, 1);
  assert.equal(new Set(s.map((r) => r.pr.key)).size, 20);
});
