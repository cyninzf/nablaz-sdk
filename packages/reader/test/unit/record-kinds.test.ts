// Every record kind has a ruling (src/api/record-kinds.ts): served in GET /feed and GET /count as a feed kind, or not
// served, with the reason. A kind added to src/derive.ts without one fails here.

import { describe, expect, it } from "vitest";
import { bannedHits } from "../../lib/wording";
import { KIND_NAMES, UNPRICEABLE } from "../../src/derive";
import { RECORD_FILTER, kindOf } from "../../src/api/count";
import { FEED_KINDS, FEED_RECORD_KINDS } from "../../src/api/feed";
import { RECORD_KIND_RULINGS, UNNAMED_KIND_RULING, missingRulings, rulingText } from "../../src/api/record-kinds";

const ALL = [...KIND_NAMES, UNPRICEABLE];

describe("the list of record kinds", () => {
  it("names every kind the reader names, and no other", () => {
    expect(missingRulings(ALL)).toEqual([]);
    expect(Object.keys(RECORD_KIND_RULINGS).sort()).toEqual([...ALL].sort());
  });

  it("a kind with no ruling is reported by name", () => {
    expect(missingRulings([...ALL, "A_NEW_KIND"])).toEqual(["A_NEW_KIND"]);
    // A name every object inherits is not a ruling.
    expect(missingRulings(["toString"])).toEqual(["toString"]);
  });

  it("each reads as \"served as ...\" or \"not served, because ...\", with a real feed kind or a reason", () => {
    for (const [name, r] of [...Object.entries(RECORD_KIND_RULINGS), ["(unnamed)", UNNAMED_KIND_RULING] as const]) {
      const text = rulingText(r);
      expect(text, name).toMatch(/^(served as (account|grant|payment|grant-seen-at-use|revocation|action)|not served, because .{15,})$/);
      if ("servedAs" in r) expect(FEED_KINDS, name).toContain(r.servedAs);
      expect(bannedHits(text), name).toEqual([]);
    }
  });

  it("four kinds are served: ACCOUNT_OPENED, GRANT_SET, GRANT_REVOKED and ACTION_STATEMENT", () => {
    expect(FEED_RECORD_KINDS).toEqual({ ACCOUNT_OPENED: "account", GRANT_SET: "grant", GRANT_REVOKED: "revocation", ACTION_STATEMENT: "action" });
  });

  it("/feed and /count follow the one list: the same kinds, nothing the list does not serve", () => {
    for (const name of ALL) {
      const r = RECORD_KIND_RULINGS[name];
      const served = "servedAs" in r ? r.servedAs : null;
      expect((FEED_RECORD_KINDS as Record<string, string>)[name] ?? null, name).toBe(served);
      expect(kindOf("record_entries", { chain_id: 1, k: name, n: 1 }), name).toBe(served);
      expect(RECORD_FILTER.includes(`'${name}'`), name).toBe(served !== null);
    }
    expect(kindOf("record_entries", { chain_id: 1, k: null, n: 1 })).toBeNull();
    expect(kindOf("record_entries", { chain_id: 1, k: "toString", n: 1 })).toBeNull();
  });
});
