// R11 (S254 relay 2, ruling 4): a root check that could not be completed because a read still failed after the
// transport's retries is reported to Sentry once, as one event per (chain, tx, root). The event carries the chain,
// block, tx, root, which read failed and the rule's own sentence. It never carries an error from the transport (an
// RPC error can carry its endpoint), an RPC URL, or the DSN. Off unless SENTRY_DSN is set. Never throws; never
// awaited by the handler beyond a bounded send.

export type R11IncompleteRow = { id: string; chainId: number; blockNumber: bigint; txHash: string; root: string; read: string; failure: string; detail: string };

const sent = new Set<string>();
const TIMEOUT_MS = 3000;

/** The envelope endpoint and public key of a DSN (https://KEY@HOST/PROJECT), or null if it does not parse. */
export function sentryTarget(dsn: string | undefined): { url: string; key: string } | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!u.username || !project || !/^\d+$/.test(project.split("/").pop()!)) return null;
    const base = project.split("/").slice(0, -1).join("/");
    return { url: `${u.protocol}//${u.host}/${base ? `${base}/` : ""}api/${project.split("/").pop()}/envelope/`, key: u.username };
  } catch {
    return null;
  }
}

/** The Sentry event for one row: a warning, fingerprinted by the row, so a replay after a restart groups with it. */
export function r11Event(row: R11IncompleteRow, eventId: string) {
  return {
    event_id: eventId,
    level: "warning",
    platform: "node",
    logger: "r11",
    message: { formatted: `R11: the check could not be completed (${row.read})` },
    fingerprint: ["r11-incomplete", row.id],
    tags: { rule: "R11", chain: String(row.chainId), read: row.read, failure: row.failure },
    extra: { block: row.blockNumber.toString(), tx: row.txHash, root: row.root, detail: row.detail },
  };
}

/** Reports a transport row once per process (the caller also reports only a row it inserted). */
export async function reportR11Incomplete(row: R11IncompleteRow, env: Record<string, string | undefined> = process.env, post: typeof fetch = fetch): Promise<boolean> {
  if (row.failure !== "transport" || sent.has(row.id)) return false;
  const target = sentryTarget(env.SENTRY_DSN);
  if (!target) return false;
  sent.add(row.id);
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(r11Event(row, eventId))].join("\n");
  try {
    const r = await post(target.url, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_client=nablaz-reader/1, sentry_key=${target.key}` },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return r.ok;
  } catch {
    return false; // a failed report is not retried and never fails indexing
  }
}

/** Tests: forget which rows were reported. */
export function resetR11Reports() {
  sent.clear();
}
