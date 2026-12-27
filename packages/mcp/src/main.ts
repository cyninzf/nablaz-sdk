#!/usr/bin/env -S node --experimental-strip-types --disable-warning=ExperimentalWarning
// Entry point. --transport stdio (default) or http. The reader URL comes from --reader-url or NABLAZ_READER_URL,
// default the local reader. On stdio, stdout carries the protocol; nothing else is written to it. On http (POST
// /mcp, GET /live, and GET /read and /ready relayed to the reader), the port comes from --port or PORT (default 3042), the per-IP limit from MCP_RATE_LIMIT_PER_MIN (default 60),
// MCP_CLIENT_IP_HEADER names the header that carries the client IP (unset: the socket peer), and NABLAZ_READER_PID
// the reader process GET /live watches (unset: /live asks the reader's /health). NABLAZ_FEED=on serves GET /feed (and GET /count, S236);
// anything else, unset included, answers it 503 {"ready":false} (S213-SE7). NABLAZ_TX=on serves GET
// /read/:chainId/tx/:txHash the same way (R-S226-4).

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_READER_URL, SERVER_NAME, readServer } from "./server.ts";
import { SITE_KEY_HASHES_ENV, siteKeyHashes } from "./site-key.ts";
import { DEFAULT_PORT, DEFAULT_RATE_LIMIT_PER_MIN, FEED_ENV, MCP_PATH, SAVED_READ_ENV, SEARCH_ENV, TX_ENV, readHttpServer } from "./http.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const readerUrl = arg("--reader-url") ?? process.env.NABLAZ_READER_URL ?? DEFAULT_READER_URL;
const transport = arg("--transport") ?? "stdio";

if (transport === "stdio") {
  await readServer({ readerUrl, searchEnabled: process.env[SEARCH_ENV] === "on" }).connect(new StdioServerTransport());
  console.error(`${SERVER_NAME} MCP server on stdio, reader ${readerUrl}`);
} else if (transport === "http") {
  const port = Number(arg("--port") ?? process.env.PORT ?? DEFAULT_PORT);
  const rateLimitPerMin = Number(process.env.MCP_RATE_LIMIT_PER_MIN ?? DEFAULT_RATE_LIMIT_PER_MIN);
  if (!Number.isInteger(port) || port < 0) throw new Error(`invalid port: ${port}`);
  if (!Number.isInteger(rateLimitPerMin) || rateLimitPerMin < 1) throw new Error(`invalid MCP_RATE_LIMIT_PER_MIN: ${rateLimitPerMin}`);
  const clientIpHeader = process.env.MCP_CLIENT_IP_HEADER || undefined;
  const readerPid = process.env.NABLAZ_READER_PID ? Number(process.env.NABLAZ_READER_PID) : undefined;
  if (readerPid !== undefined && (!Number.isInteger(readerPid) || readerPid < 1)) throw new Error(`invalid NABLAZ_READER_PID: ${process.env.NABLAZ_READER_PID}`);
  const feedEnabled = process.env[FEED_ENV] === "on";
  const txEnabled = process.env[TX_ENV] === "on";
  const searchEnabled = process.env[SEARCH_ENV] === "on";
  const savedReadEnabled = process.env[SAVED_READ_ENV] === "on";
  // A value that is not usable leaves the site a caller like any other; it never keeps the front from starting.
  const hashes = siteKeyHashes(process.env[SITE_KEY_HASHES_ENV]);
  if (hashes === null) console.error(`${SITE_KEY_HASHES_ENV} is not one or two SHA-256 hashes: the site's key is off`);
  const server = readHttpServer({ readerUrl, rateLimitPerMin, clientIpHeader, readerPid, feedEnabled, txEnabled, searchEnabled, savedReadEnabled, siteKeyHashes: hashes ?? [] });
  server.listen(port, () => {
    const { port: bound } = server.address() as { port: number };
    console.error(`${SERVER_NAME} MCP server on http port ${bound} path ${MCP_PATH}, reader ${readerUrl}, ${rateLimitPerMin} requests/min per IP from ${clientIpHeader ?? "the socket peer"}, GET /feed and /count ${feedEnabled ? "on" : "off"}, GET /read/:chainId/tx ${txEnabled ? "on" : "off"}, GET /search ${searchEnabled ? "on" : "off"}, saved reads ${savedReadEnabled ? "on" : "off"}, keys of the site ${hashes?.length ?? 0}`);
  });
} else {
  throw new Error(`--transport must be stdio or http, not ${transport}`);
}
