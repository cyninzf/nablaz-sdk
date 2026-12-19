import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENTS, agentOf, isBot } from "../src/agents.ts";

test("every listed agent has a bot account, an app and public sources", () => {
  assert.deepEqual(AGENTS.map((a) => a.key), ["copilot", "codex", "devin", "cursor", "claude", "jules"]);
  for (const a of AGENTS) {
    assert.ok(a.sources.some((s) => s.startsWith("https://github.com/apps/")), a.key);
    assert.ok(a.login === "Copilot" || a.login.endsWith("[bot]"), a.key);
  }
});

test("agent matching is exact on the account, case-insensitive, and never by a prefix or a lookalike", () => {
  assert.equal(agentOf("Copilot")?.key, "copilot");
  assert.equal(agentOf("copilot")?.key, "copilot");
  assert.equal(agentOf("devin-ai-integration[bot]")?.key, "devin");
  assert.equal(agentOf("google-labs-jules[bot]")?.key, "jules");
  assert.equal(agentOf("claude[bot]")?.key, "claude");
  assert.equal(agentOf("claude"), undefined); // a person's login that happens to read "claude"
  assert.equal(agentOf("cursor"), undefined);
  assert.equal(agentOf("copilot-swe-agent[bot]"), undefined); // GitHub reports this bot as "Copilot"
  assert.equal(agentOf("devin-ai-integration"), undefined);
  assert.equal(agentOf("dependabot[bot]"), undefined);
  assert.equal(agentOf(undefined), undefined);
});

test("bots and people are told apart by the [bot] suffix; anything else is a person", () => {
  assert.equal(isBot("dependabot[bot]"), true);
  assert.equal(isBot("Copilot"), true);
  assert.equal(isBot("some-person"), false);
});
