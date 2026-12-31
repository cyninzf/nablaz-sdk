// S277: the repository's first page is what search engines and other AIs read about NablaZ. It speaks to a person who knows
// nothing about blockchains; how the reader works stands in docs/reader/manual.md. (On Dec 31 2026 the page held 157 such
// words and five networks near its top, and Google's AI described NablaZ by them.)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../../../../README.md", import.meta.url), "utf8");
const WORDS = /\b(on-?chain|blockchains?|crypto\w*|x402|erc-?\d+|eip-?\d+|smart (?:accounts?|contracts?)|usdc|stablecoins?|wallets?|arbitrum|base mainnet|polygon|optimism|linea|ethereum|evm|chain ?ids?|chains?|contracts?|tokens?|metamask|coinbase|rpc|gas|yield|credit)\b/gi;

describe("the first page", () => {
  it("opens with the two fixed sentences", () => {
    expect(page.split("\n")[2]).toBe("NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.");
  });
  it("says how the record is kept in one sentence, and no more: at most four blockchain words, no network by name", () => {
    const hits = page.match(WORDS) ?? [];
    expect(hits.length, hits.join(", ")).toBeLessThanOrEqual(4);
    expect(page).not.toMatch(/arbitrum|polygon|optimism|linea|op mainnet/i);
  });
  it("links to the manual, which holds everything the page held before", () => {
    expect(page).toContain("(docs/reader/manual.md)");
    const manual = readFileSync(new URL("../../../../docs/reader/manual.md", import.meta.url), "utf8");
    for (const h of ["## What it reads", "## Record V3", "## Hosted read", "## Running it locally", "## x402"]) expect(manual).toContain(h);
  });
});
