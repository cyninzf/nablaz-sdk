// S251 A4: the build id hashes only what indexing runs. Ponder hashes every src/**/*.ts outside src/api/** (scripts/
// bid.mjs), so a file there that indexing never imports makes a serving change reindex-class. This pins the rule:
// every hashed file is reached from the indexing entry points (src/index.ts, src/external.ts) or ponder.config.ts,
// and nothing on that side imports from src/api.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(new URL("../..", import.meta.url).pathname);
const rel = (p: string) => path.relative(root, p);

function imports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
    let p = path.resolve(path.dirname(file), m[1]!);
    if (!/\.(ts|json)$/.test(p)) p += ".ts";
    out.push(p);
  }
  return out;
}

function closure(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f) || !f.endsWith(".ts")) continue;
    seen.add(f);
    stack.push(...imports(f));
  }
  return seen;
}

function hashed(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return p === path.join(root, "src", "api") ? [] : hashed(p);
    return /\.(ts|mts|js|mjs)$/.test(n) && !/\.(test|spec)\./.test(n) ? [p] : [];
  });
}

const indexing = closure([path.join(root, "src/index.ts"), path.join(root, "src/external.ts"), path.join(root, "ponder.config.ts")]);

describe("S251 A4: the build id covers indexing code only", () => {
  it("every hashed file under src/ is imported by indexing (handlers or ponder.config.ts)", () => {
    const stray = hashed(path.join(root, "src")).filter((f) => !indexing.has(f)).map(rel);
    expect(stray).toEqual([]);
  });

  it("nothing indexing imports is under src/api", () => {
    expect([...indexing].map(rel).filter((f) => f.startsWith("src/api/"))).toEqual([]);
  });

  it("the serving modules moved under src/api (read, grounding-rpc, rpc-check, the NablaZ label)", () => {
    const api = readdirSync(path.join(root, "src", "api"));
    for (const f of ["read.ts", "grounding-rpc.ts", "rpc-check.ts", "nabla-label.ts"]) expect(api).toContain(f);
    expect(readdirSync(path.join(root, "src"))).not.toContain("read.ts");
  });
});
