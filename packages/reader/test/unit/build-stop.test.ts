// The stop of an index build, end to end: the real scripts/reader-start.sh, check-rpc.ts and build-guard.ts, a real
// Postgres, and a provider that counts what reaches it. Only Ponder and the front are stand-ins: "Ponder" here reads
// one-block logs from the metered leg without pause. Skipped where no Postgres server is installed.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RESERVE_UNITS, UNIT_COST } from "../../lib/build-guard.ts";
import { enabledChains } from "../../src/chains.ts";

const ROOT = new URL("../../../..", import.meta.url).pathname;
const PG_HOME = "/usr/lib/postgresql";
const PG_BIN = existsSync(PG_HOME) ? readdirSync(PG_HOME).map((v) => join(PG_HOME, v, "bin")).filter((d) => existsSync(join(d, "initdb"))).at(-1) : undefined;
const chains = enabledChains();
const LOGS = UNIT_COST.eth_getLogs!;
const SCHEMA = "deployment-01stop";

const PONDER = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const log = (s) => appendFileSync(process.env.TEST_DIR + "/ponder.log", s + "\\n");
log("start " + process.pid + " " + process.argv.slice(2).join(" "));
const mode = existsSync(process.env.TEST_DIR + "/mode") ? readFileSync(process.env.TEST_DIR + "/mode", "utf8") : "read";
if (mode === "crash") process.exit(75);
const url = process.env[process.env.TEST_LEG];
log("leg " + new URL(url).host);
const method = mode === "unknown" ? "eth_getProof" : "eth_getLogs";
if (mode === "idle") setInterval(() => {}, 1000);
else for (let i = 0; i < 8; i++) (async () => { for (;;) { try { await fetch(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) }); } catch { await new Promise((r) => setTimeout(r, 50)); } } })();
`;

describe.skipIf(!PG_BIN)("scripts/reader-start.sh with a budget", () => {
  let dir: string;
  let app: string;
  let pgPort: number;
  const children = new Set<ChildProcess>();
  // The provider: units by the price list, on the metered leg (127.0.0.1) and requests on the other (localhost).
  const seen = { units: 0, methods: {} as Record<string, number>, other: 0 };
  const provider = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method } = JSON.parse(body) as { method: string };
      if (req.headers.host!.startsWith("localhost")) seen.other++;
      else {
        seen.units += UNIT_COST[method] ?? 0;
        seen.methods[method] = (seen.methods[method] ?? 0) + 1;
      }
      const c = chains.find((x) => req.url === "/" + x.chainId)!;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: method === "eth_chainId" ? "0x" + c.chainId.toString(16) : method === "eth_getLogs" ? [] : "0x10" }));
    });
  });
  const psql = (sql: string) => execFileSync(join(PG_BIN!, "psql"), ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "test", "-d", "postgres", "-Atc", sql], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  const stored = () => Number(psql("select reserved from nablaz_build.spend"));
  const pgCtl = (...a: string[]) => execFileSync(join(PG_BIN!, "pg_ctl"), ["-D", join(dir, "pg"), "-w", ...a], { stdio: "ignore" });
  const startPg = () => pgCtl("-l", join(dir, "pg.log"), "-o", `-p ${pgPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${dir} -c fsync=off`, "start");
  const ponderLog = () => (existsSync(join(dir, "ponder.log")) ? readFileSync(join(dir, "ponder.log"), "utf8") : "");
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return !readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ");
    } catch {
      return false;
    }
  };
  const until = async (what: string, f: () => boolean, ms = 40_000) => {
    for (const end = Date.now() + ms; !f(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error("waited too long: " + what);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "build-stop-"));
    app = join(dir, "app");
    // The app as the image holds it, with two stand-ins.
    for (const f of ["lib", "scripts", "src", "package.json"]) cpSync(join(ROOT, "packages/reader", f), join(app, "packages/reader", f), { recursive: true });
    cpSync(join(ROOT, "scripts/reader-start.sh"), join(app, "scripts/reader-start.sh"));
    const modules = join(app, "packages/reader/node_modules");
    mkdirSync(join(modules, ".bin"), { recursive: true });
    for (const m of readdirSync(join(ROOT, "packages/reader/node_modules")).filter((x) => !x.startsWith("."))) symlinkSync(join(ROOT, "packages/reader/node_modules", m), join(modules, m));
    writeFileSync(join(modules, ".bin/ponder"), PONDER);
    chmodSync(join(modules, ".bin/ponder"), 0o755);
    mkdirSync(join(app, "packages/mcp/src"), { recursive: true });
    writeFileSync(join(app, "packages/mcp/src/main.ts"), "setInterval(() => {}, 1000);\n");
    execFileSync(join(PG_BIN!, "initdb"), ["-D", join(dir, "pg"), "-U", "test", "-A", "trust", "-N"], { stdio: "ignore" });
    const free = createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
    pgPort = (free.address() as { port: number }).port;
    await new Promise((r) => free.close(r));
    startPg();
    await new Promise<void>((r) => provider.listen(0, "0.0.0.0", r));
  }, 60_000);
  afterAll(() => {
    try {
      pgCtl("-m", "immediate", "stop");
    } catch {}
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    Object.assign(seen, { units: 0, methods: {}, other: 0 });
    psql(`drop schema if exists nablaz_build cascade; drop schema if exists "${SCHEMA}" cascade`);
    for (const f of ["ponder.log", "mode"]) rmSync(join(dir, f), { force: true });
  });
  /** Ends every process a start left behind, as the end of the machine does. */
  const endMachine = (c: ChildProcess) => {
    try {
      process.kill(-c.pid!, "SIGKILL");
    } catch {}
  };
  afterEach(() => {
    for (const c of children) endMachine(c);
    children.clear();
  });

  /** One start of the machine. budget undefined: the setting is absent. */
  function start(budget: string | undefined, over: Record<string, string> = {}) {
    const port = (provider.address() as { port: number }).port;
    const legs = Object.fromEntries(chains.flatMap((c) => [[c.rpcEnv, `http://localhost:${port}/${c.chainId}`], [c.groundingRpcEnv, `http://127.0.0.1:${port}/${c.chainId}`]]));
    const env = { PATH: process.env.PATH!, ...legs, MCP_CLIENT_IP_HEADER: "x", PORT: "3999", FLY_IMAGE_REF: "r/a:" + SCHEMA, DATABASE_URL: `postgres://test@127.0.0.1:${pgPort}/postgres`, TEST_DIR: dir, TEST_LEG: chains[0]!.groundingRpcEnv, ...(budget === undefined ? {} : { READER_BUILD_BUDGET_UNITS: budget }), ...over };
    const c = spawn("bash", ["scripts/reader-start.sh"], { cwd: app, env, detached: true, stdio: ["ignore", "ignore", "pipe"] });
    children.add(c);
    let err = "";
    c.stderr!.on("data", (d) => (err += d));
    const exit = new Promise<number | null>((r) => c.on("exit", (code) => (endMachine(c), r(code))));
    return { c, exit, err: () => err };
  }
  /** What Fly's on-failure policy does with an exit code. */
  const restarts = (code: number | null) => code !== 0;

  it("stops the build at the budget, exits so that it is not started again, and stays stopped when something starts it", async () => {
    const budget = 300_000;
    const s = start(String(budget));
    let ponder = 0;
    void until("the build", () => /start (\d+)/.test(ponderLog())).then(() => (ponder = Number(/start (\d+)/.exec(ponderLog())![1])), () => {});
    expect(restarts(await s.exit)).toBe(false);
    expect(s.err()).toContain("STOPPED for good: the budget is reached; counted ");
    expect(seen.units).toBeGreaterThan(budget - 2 * LOGS);
    expect(seen.units).toBeLessThanOrEqual(budget);
    expect(stored()).toBe(budget);
    expect(ponder).toBeGreaterThan(0);
    expect(alive(ponder)).toBe(false);

    // A web request, a person or a deploy starts the machine again: nothing is sent and the build never starts.
    const before = { ...seen, methods: { ...seen.methods } };
    writeFileSync(join(dir, "ponder.log"), "");
    const again = start(String(budget));
    expect(restarts(await again.exit)).toBe(false);
    expect({ ...seen }).toEqual(before);
    expect(ponderLog()).toBe("");

    // A higher budget goes on from the same total.
    const more = start(String(budget + 60_000));
    expect(restarts(await more.exit)).toBe(false);
    expect(seen.units).toBeGreaterThan(budget);
    expect(seen.units).toBeLessThanOrEqual(budget + 60_000);
  }, 120_000);

  it("a hard kill in the middle: the next start counts at least what was sent, and at most one reserve more", async () => {
    const s = start("100000000");
    await until("reads", () => seen.units > 200_000);
    endMachine(s.c);
    await s.exit;
    const sent = seen.units;
    expect(stored()).toBeGreaterThanOrEqual(sent);
    expect(stored()).toBeLessThanOrEqual(sent + RESERVE_UNITS);
  }, 60_000);

  it("the database goes away: the count is not safe, so the build stops for good", async () => {
    const s = start("100000000");
    await until("reads", () => seen.units > 100_000);
    pgCtl("-m", "immediate", "stop");
    try {
      expect(restarts(await s.exit)).toBe(false);
      expect(s.err()).toContain("the count could not be read or saved");
      // Nothing went out beyond the last reserve that was saved.
      startPg();
      expect(seen.units).toBeLessThanOrEqual(stored());
    } finally {
      try { startPg(); } catch {}
    }
  }, 120_000);

  it("no database at the start, a budget it cannot read, a method with no price, the metered provider on another leg: stopped, and nothing uncounted is sent", async () => {
    writeFileSync(join(dir, "mode"), "unknown");
    const port = (provider.address() as { port: number }).port;
    for (const [budget, over, why] of [
      ["1000000", { DATABASE_URL: "postgres://test@127.0.0.1:1/x" }, "the count could not be read or saved"],
      ["", {}, "the budget is not a whole number of units"],
      ["40 dollars", {}, "the budget is not a whole number of units"],
      ["0", {}, "the budget is reached"],
      ["1000000", { [chains[1]!.rpcEnv]: `http://127.0.0.1:${port}/${chains[1]!.chainId}` }, "uses the metered provider"],
      ["1000000", {}, "eth_getProof has no known price"],
    ] as [string, Record<string, string>, string][]) {
      const s = start(budget, over);
      expect(restarts(await s.exit), why).toBe(false);
      expect(s.err()).toContain(why);
      expect(s.err()).not.toMatch(/postgres:|http:/);
    }
    // Only the last case got as far as the start check.
    expect(seen.methods).toEqual({ eth_chainId: chains.length, eth_blockNumber: chains.length });
  }, 120_000);

  it("the guard itself is killed: the build ends with it, for good", async () => {
    const s = start("100000000");
    await until("reads", () => seen.units > 10_000);
    const guard = Number(execFileSync("pgrep", ["-g", String(s.c.pid), "-f", "build-guard.ts"]).toString().trim().split("\n")[0]);
    process.kill(guard, "SIGKILL");
    expect(restarts(await s.exit)).toBe(false);
  }, 60_000);

  it("a crash of the build is started again, and the fourth start with no progress stops for good", async () => {
    writeFileSync(join(dir, "mode"), "crash");
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push(restarts(await start("1000000").exit));
    expect(codes).toEqual([true, true, true, false]);
  }, 120_000);

  it("without the setting there is no guard: the legs are untouched, and a crash exits as before", async () => {
    writeFileSync(join(dir, "mode"), "idle");
    const s = start(undefined);
    await until("the leg", () => /leg /.test(ponderLog()));
    expect(ponderLog()).toContain(`leg 127.0.0.1:${(provider.address() as { port: number }).port}`);
    expect(s.err()).not.toContain("build guard");
    endMachine(s.c);
    writeFileSync(join(dir, "mode"), "crash");
    expect(await start(undefined).exit).toBe(75);
  }, 60_000);
});

describe("fly.reindex.toml", () => {
  const toml = readFileSync(join(ROOT, "fly.reindex.toml"), "utf8").replace(/#.*$/gm, "");
  it("starts again only after a failure, never for a web request, keeps none running, and has no budget of its own", () => {
    expect(toml).toMatch(/\[\[restart\]\]\s+policy = "on-failure"/);
    expect(toml).toMatch(/auto_start_machines = false/);
    expect(toml).toMatch(/min_machines_running = 0/);
    expect(toml).toMatch(/READER_BUILD_BUDGET_UNITS = "0"/);
    expect(toml).not.toMatch(/^app = "nablaz-reader(-next|-v3)?"$/m);
  });
});
