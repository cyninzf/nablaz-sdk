## Thesis (verbatim; every relay, brief and design opens with this block)
NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.
Scope = the WHOLE AI agent economy: agents that act, read, change, commit and hand work on, in every industry and on both media — off-chain systems first-class, on-chain one case. NablaZ reads and verifies; it holds and moves no one's money.
Pre-send check (all three must be "yes", or the text does not go): (1) Does every example and question cover an off-chain agent, not only a wallet/chain one? (2) Is money or chain named only as one instance, never as the frame? (3) Would a support-agent, shopping-agent or coding-agent business recognise itself in this text?

# Public-source entries

What a stranger can read and re-check about one agent run from public data alone, kept as an entry that names its source and is never presented as signed by the owner. Built behind `NABLAZ_PUBLIC_SOURCE` (only the exact value `on` enables it). It is off, the migration is not run, and nothing is served.

Evidence: `docs/measurements/s263-public-source/README.md`. Questions (a)–(f) are the measure's.

## What an entry can honestly hold

| Source | Full entries (a)–(e) | What is never there |
|---|---:|---|
| GitHub Agentic Workflows runs | 163 / 400 (40.8%); 59 / 200 organization-owned | Nothing structural. A run with no output citing it has no (d)/(e) (234 of 400). |
| AgentLogs (Copilot cloud agent tasks) | 0 / 400 | (c): the repository's grant to the cloud agent is not public. |
| Coding agents' PRs (Devin, Cursor, Claude, Copilot apps) | 0 / 200 | (c), always; (a) in 145 of 200. |

So the entries are GitHub Agentic Workflows (gh-aw) runs, and only full ones: a run with any of (a)–(e) not read is counted and not stored.

## Fields

| Field | Question | Read from |
|---|---|---|
| `requestedBy` | (a) | The run's trigger and the class of the account that triggered it. A scheduled run reads "the organization, through its committed workflow", never the account that last set the schedule. |
| `agent` | (b) | The engine from the lock file's metadata; the account it acted as from the authors of its outputs. |
| `permission` | (c) | Each job's `permissions:` block and the safe-outputs config in the lock file at the run's commit, as facts. |
| `actions` | (d) | The issues, PRs and comments that cite the run's URL: kinds, ids and URLs. |
| `outcome` | (e) | The PR's state, the class of who merged it, its check runs; "no acceptance step" for an issue or a comment. |
| `recheck` | (f) | For each answer: how to check it with no login, and whether that survives the repository being deleted. |
| `freeze` | – | SHA-256 of the lock file and of each cited output as GitHub served them. |

**A person is never named.** An entry says "a person's account" and nothing beside it. Only bots and organizations keep a login, and a person-owned repository never has an entry.

## What every entry and every answer says

- The label "public source: GitHub Agentic Workflows", and "Each fact matched on a public source; not signed by the owner".
- `source`: the repository (owner/repo), the run, and the workflow revision (path, commit, URL at that commit, SHA-256).
- `readAt`: when NablaZ read it, in UTC.
- "NablaZ is independent of GitHub and is not endorsed by GitHub".
- `removalContact`: support@nablaz.io.

An answer that holds no entry (an empty list, `/count`) carries the label and the notices. A not-found is only that.

## Routes

- `GET /read/public-source/:owner[?repo=&entry=]`: an organization's entries, one repository's, or one entry.
- `GET /feed`: a separate `publicSource` block on the first page.
- `GET /count`: a separate `publicSource` population, never part of live or dated.

With the flag off the read route is absent (its path answers as any other unknown one), `/feed` and `/count` are unchanged, and no statement is sent.

## Removal

Anyone can ask, by writing to support@nablaz.io with the entry's id or URL, or the name of what should go. A removal covers one run, one workflow, one repository or one organization, as asked. Everything inside it is deleted and leaves every answer (the number on `/count` follows within about two minutes), and nothing inside it is listed again: not a later run, not a new workflow or repository of a removed organization, and not under a new name. What is beside it stays.

- **What is kept.** Fingerprints of the scope's name and of GitHub's id for it, and the date, in a table of their own. No name and no fact of an entry.
- **Who can tell.** No route reads that table. Something removed and something never listed get the same bytes, and `/count` says nothing of removals. Only the ingester reads it, and it does not ask GitHub about a removed workflow, repository or organization.
- **The source deletes it.** The entry then shows "source no longer available" and keeps its fingerprints.

An operator carries it out with `ingest.ts remove <run | workflow | repository | organization> <what>`, which says how many entries went. An entry keeps the name its repository had when it was read, so if the count is lower than expected, the same command takes GitHub's id (`--id`).

## The ingester

`packages/reader/scripts/public-source/`, run by hand only.

- **Its own credential.** It reads with `NABLAZ_PUBLIC_SOURCE_GITHUB_TOKEN` and does not start without it. It never uses `GITHUB_TOKEN` or `GH_TOKEN`, and refuses a value equal to either.
- **What it reads.** Every run in the window of the workflows that have written an output NablaZ holds an entry for, and a fixed sample of the others (50 workflows, at most 5 runs each, a new draw each week) to find new ones. A find joins the first group at once.
- **Hard caps.** One run covers at most one week and stops at 5,400 entries unless told another count. Runs (12,000) and requests (45,000) are capped too. At most 4 requests in flight; a secondary rate limit stops it.
- **What it keeps.** Each answer is reduced where it is read to the fields an entry stores. An output's text is searched for the run's link, fingerprinted and dropped; a person's login is dropped at the same point. No answer is logged, cached or written to disk. The report holds counts.

### Request cost per week

Estimated from the hand run below, scaled from its 960 drawn workflows to the 2,882 organization-owned ones.

| | Requests | How |
|---|---:|---|
| Workflows known to write | 22,000 to 32,000 | About 550 workflows and 10,200 runs. One issue search a run (10,200), 1.1 to 2.1 other calls a run, 590 run lists. Runs that never reached their agent cost none, so this is on the high side. |
| The sample of 50 others | about 300 | 105 code searches for the frame, then about 4 requests a workflow. Finds about 10 new workflows a week at first. |

- At one search every 3 s, the searches alone take about 8.5 hours a week. Reading every run would take about 105 hours.
- Expected entries: about 5,400 a week, the default cap.
- A store with no entries knows no workflow that writes. One pass with the sample set to the whole frame finds them: about 11,300 requests, about 4 hours. A list can also be given (`--seed-file`).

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

Over every organization-owned workflow that is about 142,500 runs a week and about 5,400 entries.

This run was made before the ingester read known writers first; it drew at most 5 runs from each workflow.
