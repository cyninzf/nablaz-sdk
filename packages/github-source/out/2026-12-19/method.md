# GitHub source v0: method (2026-12-19T23:00:00.000Z)

**Window.** 2026-11-19T23:00:00.000Z to 2026-12-19T23:00:00.000Z (exclusive): GH Archive's last 720 published hours, 2026-11-19-23 to 2026-12-19-22; 720 read, 0 missing, 4708684 events read.

**Sources.**
- GH Archive hourly files (https://data.gharchive.org, no credentials), streamed and gunzipped in memory. Only public PullRequestEvent lines are kept.
- The GitHub REST API, only to enrich: one call per repository (GET /repositories/{id}: stars, public, owner type) and one per kept PR (GET /repositories/{id}/pulls/{number}: state, merged, merged_at, closed_at, author, merger), each cached with its ETag and refreshed with If-None-Match, at most 4 in flight. This run: 0 new calls (0 repository, 0 PR), 0 answered 304; 657 repositories and 59 PRs served from the cache, filled by earlier runs the same day.
- The agent list `agents.2026-12-19.json`: each agent by its GitHub App / bot account, each with GitHub's own app record as its public source.

**What is counted.** PRs opened in the window by a listed agent's account, in public repositories with 100+ stars, not ours. merged / closed: GitHub's API record of the PR, with its merge or close time before the window's end. mergedByMaintainer: a person's account performed the merge (the person is not named). A PR's state is GitHub's API record read at run time, cut at the window's end; the archive's own merge/close events are used only when the API could not be read.

**Filters and exclusions.**
- Author: the PullRequestEvent "opened" whose acting account is a listed agent's account, matched exactly; then the API's PR author must be the same account (else dropped).
- Repository: public, 100+ stars, not owned by our accounts (cyninzf, nablaz, nablaz-labs). 984 excluded: under 100 stars; 55 excluded: not found (deleted, renamed away or private).
- A user-owned repository's name is its owner's login: 11 such PRs are counted, never named, and are not sampled.

**Personal data.** No person's login, name, email or profile is stored or emitted. Each raw line is reduced in memory before anything is written: the actor to a class (a listed agent, a bot, a person), the repository to its numeric id, the branch name to a known agent prefix or nothing. API answers are reduced the same way (the author to "is the agent's account", the merger to a class). "Merged by a maintainer" means a person's account performed the merge; the person is not named. The cache under .cache/ holds the reduced forms only.

**Evidence.** What GitHub records (the PR, who opened it, its state) is *matched on a public source*. A branch name is *stated by the writer*. Nothing is *enforced*. The permission is *not determinable*: GitHub shows this app acting in this repository. The exact access the repository granted it is not public. No scope is inferred from the app's requested permissions.

**Limits, read in this run.**
- GH Archive's files carried 6540 events per hour on average. That is far below GitHub's public event volume, so the files are at most a partial feed; why is not shown. Every count here is a count of what GH Archive carries, a floor, not GitHub's total.
- A PR an agent made but that a person's account opened (some agents open PRs under the person) is not attributable and is not counted.
- Co-authored-by trailers are not read: the archive carries no commits.

**Outputs.** count.json (by agent), samples.json (20 facts in the record's shape), run.json (hours, calls). No endpoint, nothing served, no deploy.
