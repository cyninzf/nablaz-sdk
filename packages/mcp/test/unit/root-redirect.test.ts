// GET and HEAD on exactly "/" are sent to the site's page for reading the record (302). Every other unknown path, and
// every other method on "/", keeps its 404. Paths go over a raw request: fetch would normalize "/x/.." before sending it.

import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readHttpServer } from "../../src/http.ts";

const server = readHttpServer({ readerUrl: "http://127.0.0.1:1" });
let port = 0;
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const ask = (method: string, path: string) =>
  new Promise<{ status: number; location: string | undefined; body: string }>((resolve, reject) => {
    const q = request({ host: "127.0.0.1", port, method, path, agent: false }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode!, location: res.headers.location, body }));
    });
    q.on("error", reject);
    q.end();
  });

describe('"/" on the front', () => {
  for (const method of ["GET", "HEAD"])
    it(`${method} / is a 302 to the site's read page, with a query too, and no body`, async () => {
      for (const path of ["/", "/?from=x"]) expect(await ask(method, path)).toEqual({ status: 302, location: "https://nablaz.io/read", body: "" });
    });

  it("every other unknown path is still 404, with no location", async () => {
    for (const path of ["/nope", "/read", "/index.html", "/x/..", "/./", "/%2F"])
      for (const method of ["GET", "HEAD"]) expect(await ask(method, path), `${method} ${path}`).toMatchObject({ status: 404, location: undefined });
  });

  it("another method on / is still 404", async () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect(await ask(method, "/"), method).toMatchObject({ status: 404, location: undefined });
  });
});
