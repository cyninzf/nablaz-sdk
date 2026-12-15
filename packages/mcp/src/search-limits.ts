// S255 search hardening, the front's part (packages/reader/src/api/search.ts holds the rest): one per-caller budget
// for record search, shared by GET /search and the MCP tool search_record, and the words the front answers a reader
// search timeout with. The reader listens on 127.0.0.1 only, so the caller (its address, MCP_CLIENT_IP_HEADER) is known
// here, not there; the limiter is the front's own fixed one-minute window (http.ts), extended to say when to retry.
// The window is per front process and per caller: it starts at the front's first request and restarts every 60 s for
// every caller at once (not a sliding window), and two front processes would count apart. stdio (main.ts) has no
// caller limiter: its one caller is the local process that started it, against a reader it points at itself; the
// reader's own limits (the slots, the statement limit, the deadline) still hold for it.

/**
 * Searches per caller per minute, GET /search and search_record together (S255). Why 10: a search holds at most one
 * connection of Ponder's read-only pool at a time (9 at its default size: 30 - 2 internal, split three ways under
 * `ponder start`), each statement for at most the reader's 3 s (SEARCH_TIMEOUT_MS) and the whole search for at most its
 * 10 s (SEARCH_DEADLINE_MS, S255 round 2: from admission, the checkpoint read included). Ten a minute bounds one caller
 * at 10 × 10 s = 100 s of one connection per minute, at most 1.7 of the 9, in the worst case; a person refining a search
 * does well under one every 6 s. Within the front's 60 requests per minute for every door (DEFAULT_RATE_LIMIT_PER_MIN).
 */
export const SEARCH_RATE_LIMIT_PER_MIN = 10;

/** The refusal past the search budget: a 429 at GET /search, the same words from search_record. */
export const searchLimitText = (retryAfter: number, perMin = SEARCH_RATE_LIMIT_PER_MIN) =>
  `search rate limit exceeded: at most ${perMin} searches a minute per caller (GET /search and search_record together); try again in ${retryAfter} s`;

/**
 * The reader's refusals of a search (packages/reader/src/api/search.ts SEARCH_REFUSALS, the same words): a 503 whose
 * SEARCH_TIMEOUT_HEADER names which. timeout: a statement past its 3 s limit; deadline: the search past its 10 s in
 * all; busy: too many searches at once in the reader. The front never relays a reader 5xx body, so it answers with its
 * own copy of the words (packages/reader/test/unit/search-hardening.test.ts checks they are equal).
 */
export const SEARCH_TIMEOUT_ERROR =
  "the search took too long (more than 3 s) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again";
export const SEARCH_REFUSALS = {
  timeout: SEARCH_TIMEOUT_ERROR,
  deadline:
    "the search took too long (more than 10 s in all) and was stopped before it finished, so nothing is reported: narrow the dates (a shorter from-to window) and search again",
  busy: "search is busy (too many searches at once), so nothing was searched: try again in a few seconds",
} as const;
export type SearchRefusal = keyof typeof SEARCH_REFUSALS;
export const SEARCH_TIMEOUT_HEADER = "x-nablaz-search";
export const SEARCH_TIMEOUT_MARK = "timeout";
/**
 * S255 round 2: the reader's other marked 503s on GET /search (packages/reader/src/api/search.ts SEARCH_UNAVAILABLE),
 * each with {"ready":false}: "off", the reader's NABLAZ_SEARCH is not on (this front's is: a flag mismatch); "not-ready",
 * no checkpoint for a searched chain yet. The front answers both as not ready, never as an internal error.
 */
export const SEARCH_UNAVAILABLE = ["off", "not-ready"] as const;
export type SearchUnavailable = (typeof SEARCH_UNAVAILABLE)[number];
export function searchUnavailableOf(status: number, headers: Headers): SearchUnavailable | null {
  const mark = headers.get(SEARCH_TIMEOUT_HEADER);
  return status === 503 && (SEARCH_UNAVAILABLE as readonly (string | null)[]).includes(mark) ? (mark as SearchUnavailable) : null;
}
/** The line the front logs when the reader says search is off while the front relays it. */
export const searchFlagMismatch = (door: string) => `search flag mismatch on ${door}: this front has NABLAZ_SEARCH=on, the reader answered "off"`;

/**
 * S255 round 2: how long a search's readiness check (the reader's /ready/head, before GET /search is relayed) may take
 * at the front, ms. The reader's own budget starts when GET /search reaches it, so this wait has its own short limit;
 * past it the reader is "unreachable" (502 at GET /search, "the reader did not answer" from search_record).
 */
export const SEARCH_READY_TIMEOUT_MS = 2_000;

/** The reader's marked refusal on a 503, or null for any other answer (an unmarked 5xx stays an internal error). */
export function searchRefusalOf(status: number, headers: Headers): SearchRefusal | null {
  const mark = headers.get(SEARCH_TIMEOUT_HEADER);
  return status === 503 && mark !== null && Object.hasOwn(SEARCH_REFUSALS, mark) ? (mark as SearchRefusal) : null;
}

/**
 * A fixed one-minute window per key: the front's limiter (http.ts), returning 0 when the request is allowed, else the
 * whole seconds until the window ends (at least 1), the Retry-After value.
 */
export function windowLimiter(perMin: number, now: () => number = Date.now): (key: string) => number {
  let windowStart = now();
  const counts = new Map<string, number>();
  return (key: string): number => {
    const t = now();
    if (t - windowStart >= 60_000) {
      windowStart = t;
      counts.clear();
    }
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= perMin ? 0 : Math.max(1, Math.ceil((windowStart + 60_000 - t) / 1000));
  };
}
