// Runs the spend guard (lib/build-guard.ts) as a relay on 127.0.0.1, started by scripts/reader-start.sh when
// READER_BUILD_BUDGET_UNITS is set. POST /<env name> is counted, then sent on to that variable's own URL.
// It listens only once the count is loaded and writable. When it ends, for any reason, the build ends with it.
// Prints units and method names, never a URL or a key.
//   READER_BUILD_BUDGET_UNITS=<units> BUILD_SCHEMA=<schema> node --experimental-strip-types scripts/build-guard.ts <port>

import { createServer } from "node:http";
// @ts-expect-error: pg ships no types; only Pool.query is used here.
import pg from "pg";
import { BuildStop, Guard, checkLegs, databaseStore, methodsOf, parseBudget } from "../lib/build-guard.ts";
import { enabledChains } from "../src/chains.ts";

const SEND_TIMEOUT_MS = 60_000;
const SUMMARY_EVERY_MS = 600_000;
const say = (s: string) => console.error("build guard: " + s);

let guard: Guard | undefined;
let ending = false;
async function end(e: unknown): Promise<never> {
  // Only the guard's own words are printed: another error's text could hold an address.
  const why = e instanceof BuildStop ? e.message : "a fault in the guard (" + ((e as Error)?.name ?? "unknown") + ")";
  if (!ending) {
    ending = true;
    setTimeout(() => process.exit(64), 5_000).unref();
    say("STOPPED for good: " + why + (guard ? "; " + guard.summary() : ""));
    await guard?.close().catch(() => say("the last count was not saved; the stored one is not lower than the real one"));
    process.exit(64);
  }
  return new Promise<never>(() => {});
}
process.on("uncaughtException", (e) => void end(e));
process.on("unhandledRejection", (e) => void end(e));

try {
  const budget = parseBudget(process.env.READER_BUILD_BUDGET_UNITS);
  const chains = enabledChains();
  const legs = (pick: (c: (typeof chains)[number]) => string) => Object.fromEntries(chains.map((c) => [pick(c), process.env[pick(c)] ?? ""]));
  const metered = legs((c) => c.groundingRpcEnv);
  checkLegs(metered, legs((c) => c.rpcEnv));

  if (!process.env.DATABASE_URL) throw new BuildStop("there is no database to keep the count in");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 10_000, query_timeout: 15_000, application_name: "build-guard" });
  pool.on("error", () => {}); // An idle connection that drops; the next write opens another, or fails and ends the build.
  const g = (guard = new Guard(databaseStore((sql, values) => pool.query(sql, values), process.env.BUILD_SCHEMA ?? ""), budget));
  await g.open();

  const server = createServer(async (req, res) => {
    try {
      const url = metered[(req.url ?? "/").slice(1)];
      if (req.method !== "POST" || !url) return void res.writeHead(404).end();
      const parts: Buffer[] = [];
      for await (const p of req) parts.push(p as Buffer);
      const body = Buffer.concat(parts).toString();
      await g.charge(methodsOf(body));
      let status = 502;
      let answer = Buffer.from("the metered RPC did not answer");
      let type = "text/plain";
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, redirect: "error", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        answer = Buffer.from(await r.arrayBuffer());
        status = r.status;
        type = r.headers.get("content-type") ?? type;
        const retry = r.headers.get("retry-after");
        if (retry) res.setHeader("retry-after", retry);
      } catch {
        // Not reached or not answered in time: the 502 above. It stays counted.
      }
      res.writeHead(status, { "content-type": type }).end(answer);
    } catch (e) {
      // A caller that went away before its body was read sent nothing on; everything else ends the build.
      if (!(e instanceof BuildStop) && req.destroyed && !req.complete) return;
      await end(e);
    }
  });
  server.listen(Number(process.argv[2]), "127.0.0.1", () => say("on; " + g.summary()));
  setInterval(() => say(g.summary()), SUMMARY_EVERY_MS).unref();
} catch (e) {
  await end(e);
}
