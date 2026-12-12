// S251 (findings 14 and 16, serving halves): what GET /read spends on chain reads for one subject, and what it says
// when one fails.
//
// - Budget: feedback grounding reads the chain per feedback (the rater's transfers, the agent's bindings, the wallet
//   at the feedback), so a subject with many feedbacks made one request do unbounded work. Each read now grounds at
//   most READ_BUDGET.groundings feedbacks within READ_BUDGET.ms; the rest are "not determinable", and a note says how
//   many and why. The facts that are served are unchanged.
// - Failure text: a failed chain read says READ_FAILED in the body. The RPC's own error text (which can carry provider
//   detail) goes to the server's log only.

export const READ_FAILED = "chain read failed";
export const BUDGET_EXHAUSTED = "not read: this read's work budget ran out";
export const READ_BUDGET = { groundings: 50, ms: 20_000 } as const;
export type ReadBudgetLimits = { groundings: number; ms: number };

/** The body's error for a failed chain read; the detail is logged, never served. */
export function readFailed(where: string, e: unknown, log: (m: string) => void = console.error): { error: string } {
  log(`${where}: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
  return { error: READ_FAILED };
}

/** A budget for one read: take() before each feedback grounding; false once either limit is reached. */
export function readBudget(limits: ReadBudgetLimits = READ_BUDGET, now: () => number = Date.now) {
  const start = now();
  let used = 0;
  let refused = 0;
  return {
    take(): boolean {
      if (used >= limits.groundings || now() - start >= limits.ms) {
        refused++;
        return false;
      }
      used++;
      return true;
    },
    /** The note for the feedbacks the budget refused; none when it refused none. */
    notes(): string[] {
      if (refused === 0) return [];
      return [
        `feedback grounding: ${refused} feedback${refused === 1 ? "" : "s"} not determinable: this read's work budget (${limits.groundings} feedbacks or ${limits.ms / 1000} s of chain reads) ran out`,
      ];
    },
  };
}
