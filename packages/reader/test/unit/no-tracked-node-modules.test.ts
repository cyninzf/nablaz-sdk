// S251: four node_modules symlinks were committed by mistake (4d68c13, 7fa4ca8; untracked in ab56d69) and broke CI's
// pnpm install. A tracked path named node_modules, symlink (git mode 120000) or anything else, fails here.
// NODE_MODULES_GUARD_REV (optional) checks a commit's tree instead of the checked-out index.

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

/** Every tracked entry as [mode, path]: the index, or a commit's tree when `rev` is given. */
function tracked(rev?: string): [string, string][] {
  const out = rev
    ? execFileSync("git", ["ls-tree", "-r", "-z", "--full-tree", rev], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 << 20 })
    : execFileSync("git", ["ls-files", "-s", "-z"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 << 20 });
  return out
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t") as [string, string];
      return [meta.split(" ")[0]!, path];
    });
}

/** Tracked paths that are, or sit under, a node_modules entry; symlinks marked. */
export function trackedNodeModules(entries: [string, string][]): string[] {
  return entries
    .filter(([, p]) => p.split("/").includes("node_modules"))
    .map(([mode, p]) => (mode === "120000" ? `${p} (symlink)` : p));
}

describe("no node_modules is tracked", () => {
  it("no tracked path is named node_modules or lies under one (a symlink included)", () => {
    expect(trackedNodeModules(tracked(process.env.NODE_MODULES_GUARD_REV || undefined))).toEqual([]);
  });
});
