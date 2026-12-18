// The representative searches of S254 record search (src/api/search.ts): timed by scripts/search-measure.ts and planned by
// scripts/search-preflight.ts, the gate before NABLAZ_SEARCH=on. One list, so the gate plans what was timed. `hot` and
// `quiet` are address prefixes: a busy payer's and a rarely seen address's (the measurement reads them from its data;
// the gate's defaults are the S254 run's).
//
// S255: an amount or a prefix needs a time window of at most 31 days (src/api/search.ts WINDOW_REQUIRED), so every case
// that is searched is dated; the undated shapes S254 timed are refusedCases(), which the gate checks are refused. A
// 31-day window alone is planned on every served chain, and a common exact amount ($0.01 USDC on Base) over 31 days.

export const SERVED_CHAINS = [42161, 8453, 137, 10, 59144] as const;

export function searchCases(hot = "0x3b065e", quiet = "0xc4f36a"): [string, Record<string, string>][] {
  return [
    ['"about $12 last Tuesday": one day, $11-$13, every chain', { from: "2026-12-08", to: "2026-12-08", amountMin: "11", amountMax: "13" }],
    ["the homepage example: Oct 25 2026, exactly $0.01", { from: "2026-10-25", to: "2026-10-25", amountMin: "0.01", amountMax: "0.01" }],
    ["a common exact amount over 31 days: $0.01 USDC on Base", { chain: "8453", token: "USDC", from: "2026-11-01", to: "2026-12-01", amountMin: "0.01", amountMax: "0.01" }],
    [`a quiet address prefix (${quiet}) within 31 days, every chain`, { counterparty: quiet, from: "2026-11-01", to: "2026-12-01" }],
    [`a busy payer's prefix (${hot}) within 31 days`, { counterparty: hot, from: "2026-11-01", to: "2026-12-01" }],
    ["an amount over 31 days: $1.00-$1.25, every chain", { amountMin: "1", amountMax: "1.25", from: "2026-11-01", to: "2026-12-01" }],
    ...SERVED_CHAINS.map((c): [string, Record<string, string>] => [`a 31-day window alone on chain ${c}, no other filter`, { chain: String(c), from: "2026-11-01", to: "2026-12-01" }]),
  ];
}

/** The undated shapes: each must be refused at the door (400, WINDOW_REQUIRED), never planned or run. */
export function refusedCases(hot = "0x3b065e"): [string, Record<string, string>][] {
  return [
    ["a common exact amount, no date: $0.01 USDC on Base", { chain: "8453", token: "USDC", amountMin: "0.01", amountMax: "0.01" }],
    ["an amount alone, all time: $1.00-$1.25, every chain", { amountMin: "1", amountMax: "1.25" }],
    [`an address prefix alone (${hot}), all time`, { counterparty: hot }],
  ];
}
