// S257: the G2 per-block measurement (docs/measurements/s244-per-block-window.mjs) reads each app's Fly token by that
// app's own variable name and refuses to run without it: nablaz-reader-v3 uses FLY_API_TOKEN_V3, never FLY_API_TOKEN
// (the old app's). Only names are printed or checked here; no token is set to a real value and no Fly command runs.

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../../../docs/measurements/s244-per-block-window.mjs", import.meta.url));
const env = (o: Record<string, string>) => {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("FLY_API_TOKEN")) e[k] = v;
  return { ...e, ...o };
};

describe("G2's Fly token, by the app's own name (S257)", () => {
  it("each app names its own variable", () => {
    const name = (app: string) => execFileSync("node", [SCRIPT, "--token-name", app], { encoding: "utf8" }).trim();
    expect(["nablaz-reader", "nablaz-reader-next", "nablaz-reader-v3"].map(name)).toEqual(["FLY_API_TOKEN", "FLY_API_TOKEN_NEXT", "FLY_API_TOKEN_V3"]);
  });

  it("nablaz-reader-v3 with only FLY_API_TOKEN set is refused, before any Fly command", () => {
    const r = spawnSync("node", [SCRIPT, "nablaz-reader-v3"], { encoding: "utf8", env: env({ FLY_API_TOKEN: "not-a-token" }) });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("FLY_API_TOKEN_V3 is not set (checked by name); refused");
    expect(r.stderr + r.stdout).not.toContain("not-a-token");
  });

  it("an app it does not know is refused", () => {
    const r = spawnSync("node", [SCRIPT, "nablaz-reader-v4"], { encoding: "utf8", env: env({ FLY_API_TOKEN: "x" }) });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("not an app this measurement knows");
  });
});
