// A request the front cannot parse is 400, and any other error in its handler is the front's own 500, logged; either way
// the same process answers the next request. The first group runs the real entry point (src/main.ts) as a child process
// and writes to raw sockets, against a reader stub that breaks its answers.

import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHttpServer } from "../../src/http.ts";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const SUBJECT = `0x${"ab".repeat(20)}`;

/** One raw exchange: everything the front sends until the socket closes ("" when it sends nothing). */
const raw = (port: number, bytes: string) =>
  new Promise<string>((resolve) => {
    let got = "";
    const s = connect(port, "127.0.0.1", () => s.write(bytes));
    s.setTimeout(5_000, () => s.destroy());
    s.on("data", (d) => (got += d));
    s.on("error", () => {});
    s.on("close", () => resolve(got));
  });
const ask = (port: number, target: string, method = "GET") => raw(port, `${method} ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
const status = (answer: string) => Number(answer.match(/^HTTP\/1\.1 (\d{3})/)?.[1] ?? 0);

describe("the front's process", () => {
  let stub: Server;
  let front: ChildProcess;
  let port = 0;
  let log = "";
  /** Which reader answer breaks off after its headers and part of its body. */
  let breaks: "/ready/head" | "/read" | null = null;

  beforeEach(async () => {
    breaks = null;
    log = "";
    stub = createServer((req, res) => {
      if (breaks && req.url!.startsWith(breaks)) {
        res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
        res.write("{", () => res.destroy());
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
    const reader = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    const env = { ...process.env, NABLAZ_FEED: "on", NABLAZ_TX: "on", MCP_RATE_LIMIT_PER_MIN: "1000" };
    front = spawn(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", MAIN, "--transport", "http", "--port", "0", "--reader-url", reader], { stdio: ["ignore", "ignore", "pipe"], env });
    port = await new Promise<number>((resolve, reject) => {
      front.stderr!.on("data", (d) => {
        log += d;
        const m = log.match(/http port (\d+)/);
        if (m) resolve(Number(m[1]));
      });
      front.on("exit", (code) => reject(new Error(`exited ${code}: ${log}`)));
    });
  }, 30_000);
  afterEach(async () => {
    front.kill();
    await new Promise<void>((r) => stub.close(() => r()));
  });

  /** A normal request, answered by the process started above. */
  const stillAnswers = async () => {
    expect(status(await ask(port, `/read/42161/${SUBJECT}`))).toBe(200);
    expect([front.exitCode, front.signalCode]).toEqual([null, null]);
  };

  for (const target of ["//", "///", "http://[", "//[::1", "//x:99999/read"])
    it(`answers 400 to ${target}, on every method, then a normal request`, async () => {
      for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) expect(status(await ask(port, target, method)), method).toBe(400);
      await stillAnswers();
    });

  for (const at of ["/ready/head", "/read"] as const)
    it(`answers its own 500 when the reader's ${at} answer breaks off, logs it, then answers a normal request`, async () => {
      breaks = at;
      const answer = await ask(port, `/read/42161/${SUBJECT}`);
      expect(status(answer)).toBe(500);
      expect(answer.endsWith("internal error\n") || answer.includes("\r\ninternal error\n\r\n")).toBe(true);
      expect(log).toContain("request failed: ");
      breaks = null;
      await stillAnswers();
    });

  it("bytes that are not HTTP, a caller that leaves early and a broken MCP body end no process", async () => {
    for (const bytes of ["\0\0\r\n\r\n", "GET  HTTP/1.1\r\n\r\n", "GET / HTTP/9.9\r\n\r\n", "GET /read/%ZZ/%00 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", "CONNECT x:1 HTTP/1.1\r\nHost: x\r\n\r\n", "GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"]) await raw(port, bytes);
    for (const body of ["{", "null", "[]", '{"jsonrpc":"2.0"}'])
      await raw(port, `POST /mcp HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    for (const start of [`GET /read/42161/${SUBJECT} HTTP/1.1\r\nHost: x\r\n\r\n`, "POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: 500\r\n\r\n{"])
      await new Promise<void>((r) => {
        const s = connect(port, "127.0.0.1", () => s.write(start, () => (s.destroy(), r())));
        s.on("error", () => {});
      });
    await new Promise((r) => setTimeout(r, 200));
    await stillAnswers();
  }, 60_000);
});

describe("an error before the target is parsed", () => {
  it("is the front's own 500, and the same server answers the next request", async () => {
    let broken = true;
    const opts = {
      readerUrl: "http://127.0.0.1:1",
      get clientIpHeader(): string | undefined {
        if (broken) throw new Error("no client address");
        return undefined;
      },
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = readHttpServer(opts);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      expect(status(await ask(port, "/favicon.ico"))).toBe(500);
      expect(said.mock.calls.flat().join("\n")).toContain("no client address");
      broken = false;
      expect(status(await ask(port, "/favicon.ico"))).toBe(200);
    } finally {
      said.mockRestore();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
