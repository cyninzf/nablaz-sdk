// The public-source ingester's command line, run by hand only (never scheduled, never deployed). What a run reads, and its
// caps, are run.ts; the credential is credential.ts. Writes full gh-aw entries (src/api/public-source.ts) into a local
// PGlite database, removes one, or re-checks the stored ones' sources.
//
//   NABLAZ_PUBLIC_SOURCE_GITHUB_TOKEN=<the ingester's own, read-only> node --experimental-strip-types \
//     scripts/public-source/ingest.ts ingest --db <pglite dir> --window 2026-12-14..2026-12-20 \
//     [--sample 50] [--seed-file <owner/repo path lines: workflows known to write>] \
//     [--max-entries 5400] [--max-runs 12000] [--max-requests 45000] [--search-gap-ms 3000] [--report out.json]
//   ... ingest.ts recheck --db <dir>                       (a run answering 404 marks "source no longer available")
//   ... ingest.ts remove run <gh-aw-run-id> --db <dir>    (removal on request; no credential needed)
//   ... ingest.ts remove workflow <owner/repo> <.github/workflows/file> --db <dir> [--id <GitHub's repository id>]
//   ... ingest.ts remove repository <owner/repo> --db <dir> [--id <GitHub's repository id>]
//   ... ingest.ts remove organization <login> --db <dir> [--id <GitHub's organization id>]
//   ... ingest.ts show <gh-aw-run-id> --db <dir>           (the entry as a visitor reads it; no credential needed)
//
// The report holds counts and calls only: no answer of GitHub's, no repository, no login.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { visitorText, type PublicSourceEntry } from "../../src/api/public-source.ts";
import { entryById, type Exec } from "../../src/api/public-source-store.ts";
import { credential } from "./credential.ts";
import { github } from "./github.ts";
import { DEFAULTS, cap, ingestRun, recheck, windowDays } from "./run.ts";
import { SCOPES, migrate, remove, type Removal } from "./store-write.ts";

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? (argv[i + 1] ?? "") : undefined;
};

async function open(dir: string): Promise<{ x: Exec; close: () => Promise<void> }> {
  mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir);
  const x: Exec = async (text, params) => (await pg.query(text, params as any[])).rows as Record<string, unknown>[];
  await migrate(x);
  return { x, close: () => pg.close() };
}

/** `remove <scope> <what> [<path>]`, as written on the command line. */
function removal(): Removal {
  const [, scope, what = "", path = ""] = argv;
  const id = opt("id") === undefined ? undefined : cap("id", opt("id")!);
  if (scope === "run") return { scope, run: what };
  if (scope === "workflow") return { scope, repository: what, path, id };
  if (scope === "repository") return { scope, repository: what, id };
  if (scope === "organization") return { scope, organization: what, id };
  throw new Error(`remove ${SCOPES.join(" | ")} <what>`);
}

async function main() {
  if (!["ingest", "recheck", "remove", "show"].includes(String(cmd))) throw new Error("commands: ingest | remove <scope> <what> | recheck | show <id>");
  // Everything that can refuse does so before the database is opened or a request is sent.
  const token = cmd === "ingest" || cmd === "recheck" ? credential() : null;
  const dir = opt("db");
  if (!dir) throw new Error("--db <pglite dir> is required");
  const window = opt("window") ?? "";
  if (cmd === "ingest") windowDays(window);
  const n = {
    maxEntries: cap("max-entries", opt("max-entries") ?? DEFAULTS.maxEntries),
    maxRuns: cap("max-runs", opt("max-runs") ?? DEFAULTS.maxRuns),
    maxRequests: cap("max-requests", opt("max-requests") ?? DEFAULTS.maxRequests),
    sample: cap("sample", opt("sample") ?? DEFAULTS.sample, 0),
    searchGapMs: cap("search-gap-ms", opt("search-gap-ms") ?? 3000),
  };
  const asked = cmd === "remove" ? removal() : null;
  const seedFile = opt("seed-file");
  const seeds = seedFile
    ? readFileSync(seedFile, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const [repository, path] = l.split(/\s+/);
        if (!repository || !path) throw new Error("--seed-file: each line is <owner/repo> <workflow path>");
        return { repository, path };
      })
    : [];
  const { x, close } = await open(dir);
  try {
    if (asked) console.log(JSON.stringify(await remove(x, asked)));
    else if (cmd === "show") {
      const s = await entryById(x, argv[1]!);
      console.log(s ? visitorText(JSON.parse(s.body) as PublicSourceEntry, s.sourceStatus) : "no such entry");
    } else {
      const gh = github({ token: token!, searchGapMs: n.searchGapMs, maxRequests: n.maxRequests });
      if (cmd === "recheck") console.log(JSON.stringify(await recheck({ gh, x })));
      else {
        const report = await ingestRun({ window, maxEntries: n.maxEntries, maxRuns: n.maxRuns, sample: n.sample, seeds }, { gh, x });
        const out = opt("report");
        if (out) writeFileSync(out, JSON.stringify(report, null, 1));
        console.log(JSON.stringify({ ...report, workflowRuns: undefined }, null, 1));
      }
    }
  } finally {
    await close();
  }
}

await main();
