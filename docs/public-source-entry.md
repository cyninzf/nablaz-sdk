## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

# Public-source entries: design note (S263, from the 1,000-task measure; not a build)

Evidence: `docs/measurements/s263-public-source/README.md`. Questions (a)–(f) are the measure's. Every assumption is marked [ASSUMED].

## What the measure says an entry can honestly hold

| Source | Full entries (a)–(e) | What is never there |
|---|---:|---|
| GitHub Agentic Workflows runs | 163 / 400 (40.8%); 59 / 200 org-owned | Nothing structural. A run with no output citing it has no (d)/(e) (234 of 400). |
| AgentLogs (Copilot cloud agent tasks) | 0 / 400 | (c): the repository's grant to the cloud agent is not public. |
| #80 agent PRs (Devin, Cursor, Claude, Copilot apps) | 0 / 200 | (c), always; (a) in 145 of 200. |

So the first entries are gh-aw runs (as ruled). An AgentLogs or #80 entry can only ever say "(c) not determinable". Whether such partial entries go on the record at all is the CTO's call (open question 1).

## Fields, each tied to (a)–(e)

| Field | Q | gh-aw run | AgentLogs task | #80 PR |
|---|---|---|---|---|
| `requestedBy`: class (an organization / a bot with its login / "a person's account", never named), how read, URL | (a) | run trigger + triggering account; a scheduled run asks through the owner's committed workflow | task creator type; matched on the PR when the same account id is its assignee/reviewer | "Requested by" stated by the agent (Devin, Claude via chat); Copilot's assignee |
| `agent`: product, engine/model where published, `actedAs` account | (b) | engine from the lock file's `gh-aw-metadata`; `actedAs` from the outputs' author | agent slug + the PR author account | the app account in the GH Archive event |
| `permission`: as published, or "not determinable" + reason; URL at the exact commit | (c) | each job's `permissions:` + the safe-outputs config (kinds, `max`, `target`), lock file at the run's `head_sha` | not determinable | not determinable |
| `action`: kind + ids only (PR/issue/comment id and number) | (d) | outputs that cite the run URL | the PR artifact | the PR + GH Archive event id |
| `outcome`: state, `acceptedBy` class, check runs, "required by a public ruleset" or not determinable | (e) | PR state; "no acceptance step" for a comment or issue | live PR | live PR |
| `recheck`: per field, no-login URL, and whether it survives repo deletion | (f) | all public; deletion keeps ~nothing (7/166 outputs in GH Archive) | dataset row + PR | PR + GH Archive event |
| `source`, `licence`, `attribution`, `readAt`, `evidenceDigest` | – | GitHub ToS/AUP | CC BY 4.0 line, verbatim | GH Archive + GitHub ToS/AUP |

## Mapping to the reader's existing schema

- **Reused as they are.** The evidence labels "matched on a public source", "stated by the writer" (here: stated by the agent) and "not determinable" with a reason, the same strings the reader and #80 already emit. The shape "(c) not determinable" from `labels.ts`. JCS SHA-256 content addressing, as the saved read (S261) uses, for `evidenceDigest` over the extracted facts (never content). `RecordEntryV3`'s `source`, `occurredAt`, `digestAlg`, `evidenceDigest` and `cites*`: an outcome cites its action, and an action cites the permission it ran under.
- **Kinds as they are, by analogy.** (c) is the off-chain twin of `GRANT_SET`: a published grant, with `policyHash` = JCS SHA-256 of the normalized permission and `policyVersion` = the lock file's `compiler_version` [ASSUMED fit].
- **New.** An off-chain `ACTION` kind (what changed, by id) and an `OUTCOME` kind (state, accepter class, checks) [ASSUMED names]. A permission shape for "published by the source: <scopes, outputs, limits>", because the `labels.ts` shapes (a)/(b)/(d) are decoded from caveats and do not describe a workflow file. A `requestedBy` class field. The per-field `recheck` block. `asset`/`amount` stay empty: these are actions, not payments.
- **Where entries live** [ASSUMED, CTO decision]. In the reader's own store, content-addressed like saved reads, **not** as on-chain `RecordEntryV3` writes. "Removable" (ruled) cannot hold for an event on a chain.

## Labelling apart from owner-signed entries

- Every entry and every read of it carries **"public source: <name>"**: "public source: GitHub Agentic Workflows", "public source: AgentLogs (RISEN Lab, CC BY 4.0)", "public source: GH Archive + GitHub". Never "verified by the owner", never a writer signature, never in the owner-signed count. It gets its own Sky mark only after the first entries pass the CTO's check (ruled).
- `writer` is the NablaZ public-source reader, `writerAuth` empty, so the "owner-signed" test fails by construction [ASSUMED field use].
- Each field shows how it was read. "partly" stays visible, for example "engine read; the account it acted under is not shown".

## Removal

- **Who can ask.** Anyone, about any entry, with no proof needed for a person. The entry is removed when the request names its id or URL [ASSUMED policy]. No person's login is stored, so a person-owned repository never has an entry: 466 of 1,000 sampled tasks were counted and dropped [ASSUMED rule: org-owned only].
- **How.** The facts are deleted from the store, and a tombstone keeps only `sha256(entry id)`, the date and "removed on request". The same tombstone covers a re-ingest, so the entry does not come back. If the source deletes it (repository gone, row withdrawn), the next refresh marks the entry "source removed" and the CTO's rule decides whether it stays [ASSUMED].
- **Upstream.** A subject is pointed to GitHub (repository content) and to RISEN Lab (no published removal path; open question).

## Expected count in the first week, at a safe API rate

- **Safe rate** [ASSUMED]: ≤ 1,500 core requests/hour (30% of a standard 5,000/hour token), issue search ≤ 10/minute, ≤ 4 in flight, ETag revalidation. The measure cost about 4.4 core requests + 1 search per gh-aw run, so about 340 runs/hour, about 57,000 runs/week. Only the 3,198 org-owned workflows are read.
- **Population.** The 434 org workflows tried had 44,144 completed runs in 30 days. Scaled to 3,198 org workflows, that is about 76,000 runs/week [ASSUMED the tried set is representative; the per-repo cap set aside 118 workflows].
- **Full gh-aw entries.** 29.5% of org-owned runs (59/200) → **about 16,800 full entries in the first week** at the rate bound [ASSUMED: the share per run equals the share per workflow].
- **If partial entries are allowed** (open question 1): AgentLogs is a fixed snapshot of 363,624 tasks, ~69.5% org-owned, 67% with (a)(b)(d)(e) read → ~169,000 in total, ~60,000 in week one at the same rate. #80 adds ~256 PRs/week, of which ~50 are org-owned, all with (c) not determinable.
- **Not counted.** The 466/1,000 sampled tasks in person-owned repositories, which would never be written.

## Open questions for the CTO
1. Do entries with "(c) not determinable" (AgentLogs, #80) go on the record, or only full gh-aw entries?
2. Is a scheduled gh-aw run's "who asked" = "the organization, through its committed workflow"? GitHub's actor is the account that last set the schedule (201 of 400 runs).
3. Deletion. GH Archive carried the outputs of 7 of 166 runs, so a deleted repository takes the evidence with it. Should each entry freeze a saved read (ids and facts only) when written?
4. "The agent itself" as merger (62 cases) may hide a person who pressed merge through the agent's app. Keep the wording, or "merged through the agent's account"?
5. The AUP's research clause ("public, non-personal information … only if any publications … are open access") vs a commercial record of facts needs a legal read [ASSUMED low risk for ids and facts].

## Phase 1, built (draft; flag off everywhere)

Built on this branch, behind `NABLAZ_PUBLIC_SOURCE` (only the exact value `on` enables it; unset everywhere):

- `packages/reader/src/api/public-source.ts`: the entry. Label "public source: GitHub Agentic Workflows"; every fact carries its evidence label ("matched on a public source") and its public URL; kinds REQUESTED_BY, AGENT, PUBLISHED_PERMISSION (each job's permissions block and the safe-outputs config, as facts), ACTION and OUTCOME. A scheduled run reads "the organization, through its committed workflow", citing the lock file at the run's commit. A merge by the agent's own login reads "merged through the agent's account". Full entries only; a person-owned repository is refused. Frozen at write: ids, URLs, SHA-256 of the lock file and of each cited output, and the time read; canonical JSON (RFC 8785) and its SHA-256.
- `packages/reader/src/api/public-source-store.ts` and `packages/reader/migrations/s263-0001-public-source.sql` (not run): two tables in `public`, outside Ponder's schema. Removal deletes the entry and keeps a tombstone holding only a hash of the id; a later ingest of that run is refused. A source answering 404 marks the entry "source no longer available" and keeps its fingerprints.
- `packages/reader/src/api/public-source-routes.ts` and `index.ts`: `GET /read/public-source/:owner[?repo=&entry=]`, a separate `publicSource` block on the first page of `/feed`, and a separate `publicSource` population on `/count`. With the flag off: the read answers 503 `{"ready":false}` with no statement, and `/feed` and `/count` are unchanged.
- `packages/reader/scripts/public-source/`: the ingester, run by hand only. It takes a date window or a seed list, hard caps (entries, runs, requests), at most 4 requests in flight, searches paced at 3 s, and stops on a secondary rate limit. It also has `remove`, `recheck` and `show` commands.
- Tests: `packages/reader/test/unit/public-source.test.ts` with `packages/reader/test/fixtures/s263-public-source-gh-aw.json`, the measure's 59 organization-owned full runs observed again (persons reduced to a class, no output text). The 104 person-owned full runs are refusal cases.

### The 500-entry hand run (2026-12-22, window 2026-12-15..2026-12-21, local PGlite)

`docs/measurements/s263-public-source/ingest-500.json` holds counts only.

- Frame: 2,882 organization-owned lock files; 4,537 person-owned were dropped at once.
- Drawn: 960 workflows (436 had runs in the window); 1,760 runs processed, at most 5 per workflow.
- Written: 502 entries from 183 workflows in 53 organizations.
- Cost: 78 min; 3,841 requests (2,413 core, 1,323 search, 105 code search); no secondary limit; no primary wait.

Refusals:

| Count | Reason |
|---|---|
| 821 | No output cited the run, or the outputs were by persons only. |
| 437 | The run never reached its agent (skipped, cancelled, startup failure, awaiting approval). |
| 3 | The workflow's runs were not readable. |

Yield:

- Per drawn run: 28.5%.
- Per run that reached its agent: 37.9%.
- Weighted by each workflow's run volume: 3.8%. High-volume workflows mostly write nothing.

First week, organization-owned only:

- About 142,500 runs a week, giving about 5,400 entries a week at the weighted yield.
- At the paced rate (about 1,350 runs an hour), covering every run would take about 105 hours of ingest a week.
- Reading only the workflows that have ever written an output would cut that. This is an open question.
