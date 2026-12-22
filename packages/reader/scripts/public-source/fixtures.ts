// The test fixtures from the measure (docs/measurements/s263-public-source/rows-gh-aw.json). The 59 organization-owned
// FULL runs are observed again with the ingester's own code (observe.ts), and kept as RunObs: every person's account
// already reduced, no text of any output (only its SHA-256). The 104 person-owned full runs carry no id in the measure:
// they are counted. Run by hand, with the ingester's own credential:
//   NABLAZ_PUBLIC_SOURCE_GITHUB_TOKEN=... node --experimental-strip-types scripts/public-source/fixtures.ts <rows-gh-aw.json> <out.json>

import { readFileSync, writeFileSync } from "node:fs";
import type { RunObs } from "../../src/api/public-source.ts";
import { credential } from "./credential.ts";
import { github } from "./github.ts";
import { observeRun, pickRun } from "./observe.ts";

const token = credential();
const [rowsPath, out] = process.argv.slice(2);
if (!rowsPath || !out) throw new Error("usage: fixtures.ts <rows-gh-aw.json> <out.json>");
const rows = JSON.parse(readFileSync(rowsPath, "utf8")) as any[];
const full = rows.filter((r) => ["a", "b", "c", "d", "e"].every((k) => r[k]?.status === "read"));
const gh = github({ token });
const org: RunObs[] = [];
const missing: number[] = [];
for (const r of full.filter((x) => x.ownerClass === "org")) {
  const run = await gh.read(`/repos/${String(r.repo)}/actions/runs/${Number(r.runId)}`, pickRun);
  if (!run.value || run.value.repo.ownerType !== "Organization" || run.value.private) missing.push(r.runId);
  else org.push(await observeRun(gh, run.value));
}
const personOwned = full.filter((x) => x.ownerClass !== "org").length;
writeFileSync(out, JSON.stringify({ about: "The measure's organization-owned full gh-aw runs re-observed (persons reduced to a class; no output text); person-owned full runs counted only", personOwnedFull: personOwned, missing, org }, null, 1) + "\n");
console.log(JSON.stringify({ org: org.length, personOwned, missing: missing.length, cost: gh.cost }));
