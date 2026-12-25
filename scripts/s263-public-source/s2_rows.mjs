// Source 2 rows from the AgentLogs agent_tasks parquet (release 1.0-20261008, one file, sha256 recorded in the
// method), for the offsets the seed drew. The task's name (its request text) is never read: only the columns below.
// Writes each row to the measure's cache in the form s2_agentlogs.py reads (same as the dataset viewer's /rows answer).
//   node s2_rows.mjs <agent_tasks.parquet> <offsets.json> <cacheDir>   (needs hyparquet@1 and hyparquet-compressors@1)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { asyncBufferFromFile, parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";

const [file, offsFile, cache] = process.argv.slice(2);
const offs = JSON.parse(readFileSync(offsFile, "utf8"));
const columns = ["id", "repository", "sessions", "creator", "pull_request_artifacts", "state", "archived", "remote_steerable", "sharing_status",
  "created_at", "updated_at", "archived_at", "custom_agent", "automation_id", "agent_collaborators", "branch_artifacts"];
const buf = await asyncBufferFromFile(file);
let n = 0;
for (const off of offs) {
  const [row] = await parquetReadObjects({ file: buf, columns, rowStart: off, rowEnd: off + 1, compressors });
  const out = JSON.stringify(row, (k, v) => (typeof v === "bigint" ? Number(v) : v instanceof Date ? v.toISOString().replace("Z", "") : v));
  writeFileSync(`${cache}/hf-${createHash("sha256").update(String(off)).digest("hex")}.json`, out);
  n++;
}
console.log(JSON.stringify({ rows: n }));
