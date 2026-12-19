# @nablaz/github-source (v0, S260)

Reads coding agents' public pull requests: GH Archive first, the GitHub API only to enrich. Standalone: it imports
nothing from the reader, touches no schema, no build id and no deploy.

    GITHUB_TOKEN=<read-only token> pnpm --filter @nablaz/github-source run run

- `agents.2026-12-19.json`: the agent list, each by its GitHub App / bot account, with its public source.
- `src/sanitize.ts`: the only code that sees a raw line; no person's data leaves it.
- `out/<date>/`: count.json, samples.json (20 facts in the record's shape), method.md, run.json.

People are never named or stored (Fang's G1–G4, Dec 19). Our own repositories are excluded.
