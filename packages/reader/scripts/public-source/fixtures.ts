// S263 phase 1: the test fixtures from the measure (docs/measurements/s263-public-source/rows-gh-aw.json). The 59
// organization-owned FULL runs are observed again with the ingester's own code (observe.ts), and kept as RunObs with
// every person's account reduced to its class (login dropped); no text of any output (only its SHA-256). The 104
// person-owned full runs carry no id in the measure: they become refusal cases with no name. Run by hand:
//   GITHUB_TOKEN=... node --experimental-strip-types scripts/public-source/fixtures.ts <rows-gh-aw.json> <out.json>

import { readFileSync, writeFileSync } from "node:fs";
import type { Account, RunObs } from "../../src/api/public-source.ts";
import { github } from "./github.ts";
import { observeRun } from "./observe.ts";

const [rowsPath, out] = process.argv.slice(2);
const token = process.env.GITHUB_TOKEN;
if (!rowsPath || !out || !token) throw new Error("usage: fixtures.ts <rows-gh-aw.json> <out.json> (GITHUB_TOKEN set)");
const rows = JSON.parse(readFileSync(rowsPath, "utf8")) as any[];
const full = rows.filter((r) => ["a", "b", "c", "d", "e"].every((k) => r[k]?.status === "read"));
const gh = github({ token });
const person = (a: Account): Account => (a && !["bot", "organization"].includes(a.type.toLowerCase()) ? { login: "(person, not named)", type: "User" } : a);
const org: RunObs[] = [];
const missing: number[] = [];
for (const r of full.filter((x) => x.ownerClass === "org")) {
  const [owner, name] = String(r.repo).split("/");
  const [repo, run] = await Promise.all([gh.json<any>(`/repos/${owner}/${name}`), gh.json<any>(`/repos/${owner}/${name}/actions/runs/${r.runId}`)]);
  if (!repo.body || !run.body) {
    missing.push(r.runId);
    continue;
  }
  const o = await observeRun(gh, { owner: owner!, repo: name!, repoId: repo.body.id, ownerType: repo.body.owner.type, path: r.workflow }, run.body);
  o.run.triggeringActor = person(o.run.triggeringActor);
  for (const x of o.outputs ?? []) x.author = person(x.author);
  if (o.pr) {
    o.pr.author = person(o.pr.author);
    o.pr.mergedBy = person(o.pr.mergedBy);
  }
  org.push(o);
}
const personOwned = full.filter((x) => x.ownerClass !== "org").length;
writeFileSync(out, JSON.stringify({ about: "S263 measure: organization-owned full gh-aw runs re-observed (persons reduced to a class; no output text); person-owned full runs counted only", personOwnedFull: personOwned, missing, org }, null, 1) + "\n");
console.log(JSON.stringify({ org: org.length, personOwned, missing: missing.length, cost: gh.cost }));
