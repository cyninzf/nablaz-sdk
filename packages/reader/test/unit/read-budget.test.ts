// S251 findings 14 and 16 (serving halves): one read's chain work is bounded, and a failed chain read says a fixed
// phrase in the body, its detail logged only (src/api/read-budget.ts).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUDGET_EXHAUSTED, READ_BUDGET, READ_FAILED, readBudget, readFailed } from "../../src/api/read-budget";
import { bannedHits } from "../../lib/wording";

const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
const grounding = src.slice(src.indexOf("const raterData = (rater: Hex, upTo: bigint)"), src.indexOf("notes.push(FEEDBACK_URI_NOT_READ"));

describe("S251 finding 16: a failed chain read's text stays in the log", () => {
  it("the body gets the fixed phrase; the RPC's message (with provider detail) goes to the log only", () => {
    const logs: string[] = [];
    const e = new Error("HTTP request failed.\nURL: https://provider.example/v2/SECRETKEY\nRequest body: {}");
    expect(readFailed("grounding: rater read failed on base", e, (m) => logs.push(m))).toEqual({ error: READ_FAILED });
    expect(JSON.stringify(readFailed("x", e, () => {}))).not.toContain("SECRETKEY");
    expect(logs).toEqual(["grounding: rater read failed on base: HTTP request failed."]);
  });

  it("no grounding catch serves the error's own message (source)", () => {
    expect(grounding).not.toMatch(/error: String\(\(e as Error\)\.message/);
    expect(grounding.match(/readFailed\(`grounding: /g)).toHaveLength(3);
  });
});

describe("S251 finding 14: a work budget per subject read", () => {
  it("grants at most the call budget, then refuses, and says how many it refused", () => {
    const b = readBudget({ groundings: 2, ms: 60_000 }, () => 0);
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, false, false]);
    expect(b.notes()).toEqual(["feedback grounding: 2 feedbacks not determinable: this read's work budget (2 feedbacks or 60 s of chain reads) ran out"]);
  });

  it("refuses once the time budget is spent, however few were grounded; no refusal, no note", () => {
    let t = 0;
    const b = readBudget({ groundings: 100, ms: 1_000 }, () => t);
    expect(b.take()).toBe(true);
    t = 1_000;
    expect(b.take()).toBe(false);
    expect(b.notes()[0]).toMatch(/^feedback grounding: 1 feedback not determinable/);
    expect(readBudget().notes()).toEqual([]);
    expect(READ_BUDGET).toEqual({ groundings: 50, ms: 20_000 });
    expect(bannedHits(b.notes()[0]! + BUDGET_EXHAUSTED + READ_FAILED)).toEqual([]);
  });

  it("GET /read takes the budget before each feedback's chain reads, newest first, and notes it (source)", () => {
    expect(grounding).toMatch(/const within = budget\.take\(\);\n\s*const data = within \? await raterData\(/);
    expect(grounding).toMatch(/const walletAtFeedback = within\n\s*\? await walletAt\(/);
    expect(grounding).toMatch(/for \(const f of newestFirst\)/);
    expect(src).toContain("notes.push(FEEDBACK_URI_NOT_READ, NATIVE_NOT_READ, ...budget.notes());");
  });
});
