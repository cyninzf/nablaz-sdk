// The representative searches of S254 record search (src/api/search.ts): timed by scripts/search-measure.ts and planned by
// scripts/search-preflight.ts, the gate before NABLAZ_SEARCH=on. One list, so the gate plans what was timed. `hot` and
// `quiet` are address prefixes: a busy payer's and a rarely seen address's (the measurement reads them from its data;
// the gate's defaults are the S254 run's).

export function searchCases(hot = "0x3b065e", quiet = "0xc4f36a"): [string, Record<string, string>][] {
  return [
    ['"about $12 last Tuesday": one day, $11-$13, every chain', { from: "2026-12-08", to: "2026-12-08", amountMin: "11", amountMax: "13" }],
    ["the homepage example: Oct 25 2026, exactly $0.01", { from: "2026-10-25", to: "2026-10-25", amountMin: "0.01", amountMax: "0.01" }],
    [`a quiet address prefix alone (${quiet}), every chain, all time`, { counterparty: quiet }],
    [`a busy payer's prefix (${hot}) within 31 days`, { counterparty: hot, from: "2026-11-01", to: "2026-12-01" }],
    ["an amount alone, all time: $1.00-$1.25, every chain", { amountMin: "1", amountMax: "1.25" }],
    ["a 31-day window alone on Base, no other filter", { chain: "8453", from: "2026-11-01", to: "2026-12-01" }],
  ];
}
