# S263: what a public-source entry can honestly say (1,000-task measure)

Run 2026-12-22 00:20–01:02Z, branch `s263/public-source-measure` from main `6b61de8`. Measure only: no entry is written, nothing is served, nothing is deployed.
Scripts: `scripts/s263-public-source/`. Outputs here: `summary.json` (all tables, reasons, examples, stranger check, cost) and `rows-<source>.json` (one row per task; a task in a person-owned repository keeps only its verdict statuses and reasons).

Each of the questions (a)–(f) is answered from public data only. Every answer is **read** (with its source URL and how it was read), **partly** (some of it read: counted as not read, with what is missing), or **not determinable** (with the reason). Nothing is guessed. A person's account is counted as "a person's account" and never named or stored. Only bot, agent and organization accounts keep their login. No code, diff text or PR/issue text is stored; PR text was read in memory only, to test whether it states a requester.

## The sample as drawn (seeded with 263; each draw is re-made by the scripts)

1. **GitHub Agentic Workflows runs: 400.** The frame is every compiled agentic workflow GitHub code search returns: `"gh-aw-metadata" path:.github/workflows extension:yml`, split by file size so each query stays under the 1,000-result cap. That gives 7,885 `.lock.yml` files in 2,695 repositories (3,198 files org-owned), from 109 code-search calls. The workflows are shuffled with `Random("263:ghaw:workflows")`. In that order, each workflow gives one completed run created 2026-11-21..2026-12-20, drawn with `Random("263:ghaw:run:<repoId>:<path>")` from its first 100 such runs. At most 3 workflows per repository; stop at 400. Tried: 1,228 workflows. 801 had no run in the window, 27 runs lists were unreadable, and 118 were skipped by the per-repository cap. Excluded: forks (code search leaves them out) and our own accounts.
2. **AgentLogs tasks: 400.** `Random("263:agentlogs").sample(range(363624), 400)` over the `agent_tasks` table of release `1.0-20261008` (`agent_tasks/part_00000_of_00001.parquet`, sha256 `d6754ac41823f9321bbff73ffa06fdd1c395e3c7b082715d2f5ba6792dec85e5`). The row order is the dataset viewer's: offset 558 matched field for field. The task's name (the request text) is never read.
3. **#80 agent PRs: 200.** `s3_rescan.ts` re-read #80's exact window (GH Archive hours 2026-11-19-23..2026-12-19-22: 720 hours, 4,708,684 events, 0 missing) with #80's own `sanitize()` and `Collector` (PR #80 at `f20e3ff`). That reproduced #80's 1,098 agent-opened PRs before its 100-star filter: Devin 611, Cursor 332, Claude 150, Copilot 5. Codex and Jules had none. Drawn: every Copilot PR (5), then 65 each from Claude, Cursor and Devin with `Random("263:ghsrc:<agent>")`. #80's own 59 PRs at 100+ stars would not have reached 200, so the draw takes the whole set #80 found.

| | org-owned | person-owned (counted, not stored) | repo gone / unreadable |
|---|---:|---:|---:|
| GitHub Agentic Workflows runs | 200 | 200 | 0 |
| AgentLogs tasks | 278 | 119 | 3 |
| #80 agent PRs (GH Archive floor) | 39 | 147 | 14 |
| **Overall** | 517 | 466 | 17 |

## Per-source and overall results

| | n | (a) who asked | (b) agent + identity | (c) permission | (d) action | (e) outcome + acceptor | **full entry (a)–(e)** | (f) every read field re-checkable, no login |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| GitHub Agentic Workflows runs | 400 | 100% | 40.8% | 99.8% | 41.5% | 41.5% | **163 (40.8%)** | 100% |
| AgentLogs tasks | 400 | 100% | 70.2% | 0% | 94.2% | 92.8% | **0 (0%)** | 75% |
| #80 agent PRs (GH Archive floor) | 200 | 27.5% | 100% | 0% | 100% | 93% | **0 (0%)** | 100% |
| **Overall** | 1000 | 85.5% | 64.4% | 39.9% | 74.3% | 72.3% | **163 (16.3%)** | 90% |

(f) is shown two ways, per field:

| share of tasks where the field is read and … | (a) | (b) | (c) | (d) | (e) |
|---|---:|---:|---:|---:|---:|
| GitHub Agentic Workflows runs: re-checkable today, no login | 100% | 40.8% | 99.8% | 41.5% | 41.5% |
| GitHub Agentic Workflows runs: still checkable if the repo were deleted | 0% | 0% | 0% | 1.8% | 0% |
| AgentLogs tasks: re-checkable today, no login | 75% | 70.2% | 0% | 92.8% | 92.8% |
| AgentLogs tasks: still checkable if the repo were deleted | 100% | 70.2% | 0% | 94.2% | 0% |
| #80 agent PRs (GH Archive floor): re-checkable today, no login | 27.5% | 100% | 0% | 100% | 93% |
| #80 agent PRs (GH Archive floor): still checkable if the repo were deleted | 0% | 100% | 0% | 100% | 0.5% |
| **Overall**: re-checkable today, no login | 75.5% | 64.4% | 39.9% | 73.7% | 72.3% |
| **Overall**: still checkable if the repo were deleted | 40% | 48.1% | 0% | 58.4% | 0.1% |

How (f) was read:
- **No login.** Every URL in the 15 examples was fetched with no token and no cookie: 30 of 30 answered 200. These were 15 gh-aw run, lock-file and output pages, 5 AgentLogs PRs plus 5 dataset-viewer rows, and 5 #80 PRs. Who asked is the exception. For AgentLogs it can be re-checked on GitHub only where the PR shows the same account id as an assignee or requested reviewer (300 of 400). GitHub's own task record is closed to a stranger: `GET /agents/repos/{o}/{r}/tasks` answers 403 "user does not have read access", and the repository's Agents tab answers 404 with no login. Run logs and artifacts also need a login (`/actions/runs/{id}/logs` gives 403 with no token), so no answer here relies on them.
- **If the repository were deleted.** gh-aw runs and lock files are not in GH Archive. Each read output's creation event (IssuesEvent, IssueCommentEvent or PullRequestEvent with the output's id) was looked for in the GH Archive hours from the run's start to two hours later. 356 hours were read, none missing. All outputs were found for **7 of 166** runs, some for 3, none for 156. GH Archive is a partial feed, as #80 measured, so for gh-aw almost nothing survives deletion. AgentLogs keeps the task, the creator type, the agent and the PR ids in its CC BY 4.0 snapshot up to 2026-09-29. It does not keep a later outcome, which is why (e) shows 0%. #80 keeps the opened event (the agent's account, repository id, PR number) by construction. A merge or close event was in the window for 1 of the 200.

### Outcomes and acceptance (where (e) is read)
- GitHub Agentic Workflows runs: posted (issue opened) / no acceptance step: the output is live once posted: 92; posted (comment on an issue) / no acceptance step: the output is live once posted: 36; posted (comment on an issue, issue opened) / no acceptance step: the output is live once posted: 9; open / not yet: 8; posted (comment on a pull request) / no acceptance step: the output is live once posted: 7; merged / a person's account with merge rights (counted, not named): 6; closed unmerged / not accepted: 2; merged / the agent itself: 2; posted (comment on a pull request, issue body updated) / no acceptance step: the output is live once posted: 1; posted (issue body updated) / no acceptance step: the output is live once posted: 1; merged / the PR's own author, a person's account (counted, not named): 1; merged / a bot: 1. Required checks: not determinable (no public ruleset; classic protection is private): 17; required by a public ruleset: 3.
- AgentLogs tasks: merged / a person's account with merge rights (counted, not named): 224; closed unmerged / not accepted: 81; merged / the PR's own author, a person's account (counted, not named): 50; open / not yet: 14; merged / a bot: 2. Required checks: not determinable (no public ruleset; classic protection is private): 274; required by a public ruleset: 97.
- #80 agent PRs (GH Archive floor): merged / the agent itself: 60; open / not yet: 53; merged / a person's account with merge rights (counted, not named): 51; closed unmerged / not accepted: 11; merged / a bot: 11. Required checks: not determinable (no public ruleset; classic protection is private): 134; required by a public ruleset: 52.

"The agent itself" means GitHub records the agent's account as the merger. A person may have pressed merge through the agent's app; that is not shown. "Required checks" can be read only from rulesets (`GET /repos/{o}/{r}/rules/branches/{b}`, public). Classic branch protection is not public, so where no ruleset requires checks the answer is "not determinable", not "not required".

## Main reasons for "not determinable" (and "partly")

**GitHub Agentic Workflows runs**
- (a) none
- (b) partly: engine read from the lock file; no public output shows the account it acted under: 236; lock file at the run's commit not readable (HTTP n) or names no engine: 1
- (c) lock file not readable at the run's commit or carries no permissions block: 1
- (d) no public issue, PR or comment cites this run (a no-op, a label or reaction, or an output without the run link): 234
- (e) no output to follow: 234

**AgentLogs tasks**
- (a) none
- (b) partly: product recorded in AgentLogs; the account it acted under is not shown (the agent worked on a PR it did not open, or there is no PR): 119
- (c) the repository's grant to the cloud agent is not public; only GitHub's product-wide limits are published (docs.github.com, Copilot coding agent): 400
- (d) task has no pull request artifact (branch only): 19; task has no pull request artifact: 4
- (e) no pull request, so no outcome or acceptance to read: 23; pull request not readable on GitHub today; the dataset's own PR state is as of its 2026-09-29 cutoff: 6

**#80 agent PRs**
- (a) no public record names the requester: the PR is opened by the agent's account and neither GitHub nor the PR states who asked: 145
- (b) none
- (c) the repository's grant to this app is not public; the app's requested permissions are not the grant: 138; partly: the repository publishes claude-code-action workflows, but nothing public ties this PR to a run of one (it may also come from Claude outside Actions): 53; no claude-code-action workflow in the repository and no run linked: the grant is not public: 9
- (d) none
- (e) PR not readable today and no merge/close event in the archive window: 14

In short:
- **(c) is the dividing line.** gh-aw publishes its permission in the workflow's own lock file at the run's commit: each job's `permissions:` block and the safe-outputs config (which outputs are allowed, with `max` and `target`). 399 of 400 were read; 320 carry the config block, and 78 older compiles only name the output kinds. The agent job's own token is read-only in 303 runs. In 68 more it writes only `copilot-requests`, and in 25 it is `read-all`. As compiled, repository writes sit in the separate safe-outputs and conclusion jobs. For Copilot cloud agent tasks and for Devin, Cursor and Claude app PRs, the repository's grant is never public. For 53 Claude PRs the repository publishes `claude-code-action` workflows, but no PR links its run, so which grant applied is not shown ("partly").
- **(d)/(e) for gh-aw.** 234 of 400 runs left no public object that cites the run URL. They may have been no-ops, labels or reactions, or outputs without the link. 70 runs were `skipped` and 142 `failure`, and 87 of the failures still posted an output.
- **(b) identity.** A gh-aw run shows the account it acted as only through its outputs (163, mostly `github-actions[bot]`; a few use an organization's own GitHub App). In 119 AgentLogs tasks the agent worked on a PR it did not open, or opened none.
- **(a) for #80.** 145 of 200 PRs are opened by the agent's app account, and neither GitHub nor the PR says who asked. Devin states "Requested by: @login" (47 of 65). Claude via a chat thread states "Requested by **Name**" (4 of 65). Cursor states none (0 of 65). For Copilot, the requester is the PR's assignee (4 of 5).

## 15 worked examples (org-owned repositories only)

Picked by seed from the most-read tier, one per repository.

**GitHub Agentic Workflows runs** (all full entries)
1. **opencollective/opencollective-frontend**: run https://github.com/opencollective/opencollective-frontend/actions/runs/50616035600; lock file at the run's commit https://github.com/opencollective/opencollective-frontend/blob/69892d882defedb8bd366819a09124553e98d417/.github/workflows/i18n-translate-fr.lock.yml; output https://github.com/opencollective/opencollective-frontend/issues/13009. Trigger schedule; engine copilot; acted as github-actions[bot]; agent job's token: contents: read, copilot-requests: none, issues: read, pull-requests: read; safe outputs: create_pull_request, create_report_incomplete_issue, noop, post-slack-summary, report_incomplete, report_missing_data, report_missing_tool. (a) read, (b) read, (c) read, (d) read, (e) read.
2. **adoptium/containers**: run https://github.com/adoptium/containers/actions/runs/45354309527; lock file at the run's commit https://github.com/adoptium/containers/blob/94e6375a128374d75836f007ebfee7fa9c643070/.github/workflows/dockerfile-readiness.lock.yml; output https://github.com/adoptium/containers/pull/1151#issuecomment-7126059356. Trigger pull_request; engine copilot; acted as github-actions[bot]; agent job's token: contents: read, copilot-requests: write, pull-requests: read; safe outputs: add_comment, create_report_incomplete_issue, noop, report_incomplete, report_missing_data, report_missing_tool. (a) read, (b) read, (c) read, (d) read, (e) read.
3. **microsoft/mcp**: run https://github.com/microsoft/mcp/actions/runs/46309933889; lock file at the run's commit https://github.com/microsoft/mcp/blob/0d78308e957d633e6aa4f122a80549464704d2d6/.github/workflows/issue-triage-agent.lock.yml; output https://github.com/microsoft/mcp/issues/4248#issuecomment-7262622162. Trigger issues; engine copilot; acted as github-actions[bot]; agent job's token: contents: read, copilot-requests: write, issues: read; safe outputs: add_comment, add_labels, create_report_incomplete_issue, noop, report_incomplete, report_missing_data, report_missing_tool, set_issue_field, set_issue_type. (a) read, (b) read, (c) read, (d) read, (e) read.
4. **opsmill/styrmin**: run https://github.com/opsmill/styrmin/actions/runs/46017659719; lock file at the run's commit https://github.com/opsmill/styrmin/blob/19667dcba53d9badd55c837051fce6743d76a4f1/.github/workflows/bug-agent-test.lock.yml; output https://github.com/opsmill/styrmin/issues/620#issuecomment-7221162513. Trigger workflow_dispatch; engine claude; acted as opsmill-bug-pipeline[bot]; agent job's token: contents: read, issues: read, pull-requests: read; safe outputs: add_comment, add_labels, create_pull_request, create_report_incomplete_issue, noop, push_to_pull_request_branch, report_incomplete, report_missing_data, report_missing_tool. (a) read, (b) read, (c) read, (d) read, (e) read.
5. **github/gh-aw-mcpg**: run https://github.com/github/gh-aw-mcpg/actions/runs/48250000540; lock file at the run's commit https://github.com/github/gh-aw-mcpg/blob/da53ff27ab8490354854320b64cb9b9c9b832382/.github/workflows/go-fan.lock.yml; output https://github.com/github/gh-aw-mcpg/issues/18218. Trigger schedule; engine copilot; acted as github-actions[bot]; agent job's token: contents: read, copilot-requests: write, discussions: read, issues: read, pull-requests: read; safe outputs: create_issue, create_report_incomplete_issue, noop, report_incomplete, report_missing_data, report_missing_tool. (a) read, (b) read, (c) read, (d) read, (e) read.

**AgentLogs tasks** (no full entry exists in this source: (c) is never public)
1. **jleechanorg/mcp_mail**: task `457d0eba-3ba0-483b-ad3b-4d7a06646028` (https://huggingface.co/datasets/risenlab/agentlogs/viewer/agent_tasks/train?row=342306); PR https://github.com/jleechanorg/mcp_mail/pull/167. Agent copilot-developer acting as `Copilot`; outcome merged, accepted by a person's account with merge rights (counted, not named); 7 check runs, required by a public ruleset: not determinable. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
2. **dokploy/dokploy**: task `438a4d71-f8a2-47e2-98ee-78f61f76261e` (https://huggingface.co/datasets/risenlab/agentlogs/viewer/agent_tasks/train?row=190329); PR https://github.com/dokploy/dokploy/pull/3594. Agent copilot-developer acting as `Copilot`; outcome merged, accepted by a person's account with merge rights (counted, not named); 0 check runs, required by a public ruleset: not determinable. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
3. **azure/adx-mon**: task `d08b836b-3849-43ee-93bd-8f7cbbf5526c` (https://huggingface.co/datasets/risenlab/agentlogs/viewer/agent_tasks/train?row=210510); PR https://github.com/azure/adx-mon/pull/768. Agent copilot-developer acting as `Copilot`; outcome merged, accepted by a person's account with merge rights (counted, not named); 0 check runs, required by a public ruleset: yes. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
4. **noaa-fims/fims**: task `c5987df7-38e5-46b3-b258-ab5f1b0f7b1a` (https://huggingface.co/datasets/risenlab/agentlogs/viewer/agent_tasks/train?row=175445); PR https://github.com/noaa-fims/fims/pull/1637. Agent copilot-developer acting as `Copilot`; outcome merged, accepted by a person's account with merge rights (counted, not named); 3 check runs, required by a public ruleset: not determinable. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
5. **azure/azure-sdk-for-net**: task `b7f035af-bd20-4f6a-a5f0-84ee9b959264` (https://huggingface.co/datasets/risenlab/agentlogs/viewer/agent_tasks/train?row=8158); PR https://github.com/azure/azure-sdk-for-net/pull/59532. Agent copilot-developer acting as `Copilot`; outcome closed unmerged, accepted by not accepted; 26 check runs, required by a public ruleset: yes. (a) read, (b) read, (c) not determinable, (d) read, (e) read.

**#80 agent PRs** (no full entry exists in this source: (c) is never public)
1. **kelihi/eulard**: PR https://github.com/kelihi/eulard/pull/54, opened by `devin-ai-integration[bot]` (Devin); GH Archive opened event `21777638672`, hour 2026-11-30-20; outcome merged, accepted by the agent itself; required checks: not determinable; requester: stated by the agent in the PR text. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
2. **e2b-dev/E2B**: PR https://github.com/e2b-dev/E2B/pull/2230, opened by `devin-ai-integration[bot]` (Devin); GH Archive opened event `22126477355`, hour 2026-12-03-11; outcome closed unmerged, accepted by not accepted; required checks: yes (public ruleset); requester: stated by the agent in the PR text. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
3. **ananthv26-cog-demo-repos/cognition-zoom**: PR https://github.com/ananthv26-cog-demo-repos/cognition-zoom/pull/22, opened by `devin-ai-integration[bot]` (Devin); GH Archive opened event `21894327093`, hour 2026-12-01-17; outcome open, accepted by not yet; required checks: not determinable; requester: stated by the agent in the PR text. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
4. **kody-hq/kody**: PR https://github.com/kody-hq/kody/pull/5667, opened by `devin-ai-integration[bot]` (Devin); GH Archive opened event `21613714708`, hour 2026-11-29-2; outcome merged, accepted by a person's account with merge rights (counted, not named); required checks: yes (public ruleset); requester: stated by the agent in the PR text. (a) read, (b) read, (c) not determinable, (d) read, (e) read.
5. **frontbacklabs/open-wearables**: PR https://github.com/frontbacklabs/open-wearables/pull/76, opened by `devin-ai-integration[bot]` (Devin); GH Archive opened event `23510648611`, hour 2026-12-15-8; outcome merged, accepted by a person's account with merge rights (counted, not named); required checks: yes (public ruleset); requester: stated by the agent in the PR text. (a) read, (b) read, (c) not determinable, (d) read, (e) read.

## Licence and terms, per source

| Source | Licence / terms line (quoted) | What we may republish | How a subject asks for removal |
|---|---|---|---|
| GitHub Agentic Workflows runs (GitHub REST API) | GitHub Terms of Service D.5: "Your Content that you post publicly, including issues, comments, and contributions to other Users' repositories, may be viewed by others." Acceptable Use Policies, Information Usage Restrictions: "Researchers may use public, non-personal information from the Service for research purposes, only if any publications resulting from that research are open access." / "Archivists may use public information from the Service for archival purposes." / "You may not use information from the Service … for spamming purposes … or selling personal information". "Your use of information from the Service must comply with the GitHub Privacy Statement." API Terms (ToS H): "Abuse or excessively frequent requests to GitHub via the API may result in the temporary or permanent suspension of your Account's access to the API." gh-aw itself: MIT (github/gh-aw). | Ids, URLs and facts (run id, trigger, permission names, safe-output kinds, PR state, merger class) [ASSUMED: facts, not Content]. Not the issue/PR/comment text or the workflow's prompt, which are the repository's Content under its own licence. | The repository owner deletes the run, workflow or repository on GitHub. For our copy: the removal path in the design note. GitHub publishes no removal path for third-party copies. |
| AgentLogs (risenlab/agentlogs on Hugging Face, release 1.0-20261008) | DATA_LICENSE: "The AgentLogs dataset … is licensed under the Creative Commons Attribution 4.0 International License (CC BY 4.0)." / "This license does not grant any rights beyond those you already have from GitHub or other third parties." / "You are responsible for ensuring your use complies with applicable law and with the rights of people whose data appear in the dataset (e.g. GitHub usernames, message content, and code excerpts in session logs)." Suggested attribution: "AgentLogs dataset by RISEN Lab, licensed under CC BY 4.0." The outside review's description (name, CC BY 4.0) is **confirmed**. | Under CC BY 4.0, with attribution, a link to the licence and a note of changes: ids and facts, and in principle content. GitHub's terms and the people in it still bind, so we republish ids and facts only (task id, creator type, agent slug, PR id). | No removal process on the dataset card or in the GitHub README (both checked). [ASSUMED] An issue on github.com/risenlab/agentlogs. Our copy is removable on our side whatever the dataset does. |
| #80 set (GH Archive + GitHub REST API) | GH Archive README: "MIT, for code and documentation in this repository" and "www.gharchive.org website content … is also released under CC-BY-4.0". No licence is stated for the event data itself, which is GitHub's public timeline, so GitHub's terms above apply. | Ids and facts (event id, hour, repository id, PR number, agent account), as #80 does. | No removal path published by GH Archive (README checked). The subject's route is GitHub. For our copy: the design note. |

The suggested AgentLogs attribution line goes on every entry drawn from it, with a link to the licence and "ids and facts extracted; no content" as the note of changes.

## API cost

- **GitHub REST, Codespace token, ≤4 in flight (one semaphore per process, run counts set so the processes together never exceeded 4):** 5164 distinct requests, each made once and served from cache on every rerun. By pass:
  - code-search frame: 109
  - gh-aw draw and measure: 2,151 (1,751 core, 400 issue search)
  - AgentLogs: a first pass cut short when the Hugging Face row endpoint proved too slow, then 1,137
  - #80 PRs: 967, plus 436 for the Claude workflow check
  - stranger check: 30 pages, with no token
  - about 40 ad-hoc probe calls on the gh CLI while designing
- **Rate limits:** one primary-limit wait on code search (10/minute; waited for the reset). **No secondary rate limit.** Search was paced at one call per 2.2 s and code search at one per 6.5 s. The token's core limit read 50,000/hour.
- **Hugging Face:** about 95 dataset-viewer `/rows` calls (about 7 s each with random offsets, so abandoned), then one 84 MB parquet download.
- **GH Archive:** 720 hourly files (the #80 re-read) plus 356 (the deletion check), no credentials.

## Reproduce

```
GHSRC=<PR #80 packages/github-source/src> node --experimental-strip-types s3_rescan.ts $S263_WORK/s3-frame.json
python3 -I s1_frame.py; python3 -I s1_ghaw.py; python3 -I s1_archive.py
node s2_rows.mjs agent_tasks.parquet $S263_WORK/s2-offsets.json $S263_CACHE   # hyparquet@1, hyparquet-compressors@1
python3 -I s2_agentlogs.py; GHSRC_AGENTS=<#80 agents.2026-12-19.json> python3 -I s3_ghsrc.py; python3 -I summarize.py
```
Environment: `GITHUB_TOKEN` (read-only), `S263_WORK` and `S263_CACHE` outside the repository, `S263_OUT` = this folder, `S263_WORKERS` ≤ 4. The cache holds raw API answers, which include people's logins. It was deleted after this run, with the downloaded parquet.

Code search and live API state move, so a rerun redraws the same seeds over a newer frame. Both the gh-aw frame and the outcomes are as of 2026-12-22.
