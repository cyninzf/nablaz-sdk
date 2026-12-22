// PUBLIC-SOURCE ENTRIES (docs/public-source-entry.md). A public-source entry is
// what a stranger can read and re-check about one agent run from public data alone, labelled with its source and never
// presented as signed by the owner. Phase 1 holds GitHub Agentic Workflows runs only, and only FULL entries: who asked
// (a), the agent and the account it acted under (b), the permission the workflow publishes (c), the action (d) and its
// outcome and who accepted it (e), every one read. A run with any of them not read is no entry (it is counted by the
// ingester, never stored). A run in a person-owned repository is never an entry.
//
// Frozen at write: ids, public URLs and SHA-256 fingerprints (the lock file at the run's commit; each cited
// output's body as GitHub served it), with the time read. No content: no code, no text of an issue, a PR or a comment.
// The entry document is canonical JSON (RFC 8785, JCS) and its SHA-256 is kept beside it. If the source later answers
// 404 the entry shows "source no longer available" and keeps its fingerprints.
//
// Every entry, and every answer that carries one, says: its source (owner/repo, run, workflow revision), the UTC time
// NablaZ read it, that NablaZ is independent of GitHub, and where to ask for its removal.
//
// OFF unless PUBLIC_SOURCE_ENV is exactly "on" (as NABLAZ_FEED): off, the public-source read is not there (its path
// answers as any other unknown one does) and no statement is issued. Pure: no I/O here (the served reads are
// public-source-store.ts, the ingester and everything that writes are scripts/public-source/). In src/api/**: outside
// Ponder's build id (scripts/bid.mjs).

import { createHash } from "node:crypto";

export const PUBLIC_SOURCE_ENV = "NABLAZ_PUBLIC_SOURCE";
export const publicSourceEnabled = (env: Record<string, string | undefined> = process.env) => env[PUBLIC_SOURCE_ENV] === "on";

export const PUBLIC_SOURCE_FORMAT = "nablaz.public-source/1";
export const GH_AW = "GitHub Agentic Workflows";
/** The label every entry and every read of it carries. Never "verified by the owner". */
export const GH_AW_LABEL = `public source: ${GH_AW}`;
export const NOT_OWNER_SIGNED = "not signed by the owner: read from public data by NablaZ; the owner has not confirmed it";
/** The one-line reading of an entry's standing, on every entry and every answer. */
export const FACTS_NOTE = "Each fact matched on a public source; not signed by the owner";
export const INDEPENDENCE = "NablaZ is independent of GitHub and is not endorsed by GitHub";
export const REMOVAL_CONTACT = "support@nablaz.io";
/** What every public-source answer says, whatever it carries. */
export const NOTICES = { note: FACTS_NOTE, independence: INDEPENDENCE, removalContact: REMOVAL_CONTACT } as const;
export const SOURCE_TERMS =
  "GitHub Terms of Service and Acceptable Use Policies; ids, public URLs and facts only, no content (docs/measurements/s263-public-source/README.md)";

// Evidence labels (the reader's strings).
export const MATCHED = "matched on a public source";
export const STATED = "stated by the writer";

// The fact kinds a public-source entry holds.
export const PUBLIC_SOURCE_FACT_KINDS = ["REQUESTED_BY", "AGENT", "PUBLISHED_PERMISSION", "ACTION", "OUTCOME"] as const;
export type PublicSourceFactKind = (typeof PUBLIC_SOURCE_FACT_KINDS)[number];
/** The permission shape for (c): what the workflow file publishes, as facts. Not a labels.ts shape (those decode caveats). */
export const PUBLISHED_PERMISSION_SHAPE = "published permission";

// A scheduled run asks through the organization's committed workflow, never the account that last set the schedule.
export const ASKED_BY_WORKFLOW = "the organization, through its committed workflow";
/** A person is never named: this is all an entry says of one. */
export const PERSON = "a person's account";
// The merge wording.
export const MERGED_THROUGH_AGENT = "merged through the agent's account";
export const MERGED_BY_PERSON = "a person's account with merge rights";
export const NO_ACCEPTANCE = "no acceptance step: the output is live once posted";
export const SOURCE_AVAILABLE = "available";
export const SOURCE_GONE = "source no longer available";
export const REQUIRED_NOT_DETERMINABLE = "not determinable: no public ruleset requires checks, and classic branch protection is not public";

// ── What the ingester observed about one run (public data only; persons already reduced to a class) ──

/** A bot or an organization by its login; a person as PERSON_ACCOUNT, reduced when the answer is read. */
export type Account = { login: string; type: string } | null;
export const PERSON_ACCOUNT = { login: "(person, not named)", type: "User" } as const;
export type OutputObs = {
  kind: "issue opened" | "pull request opened" | "comment on an issue" | "comment on a pull request";
  number: number;
  /** The issue's or PR's id (opened), or null for a comment. */
  id: number | null;
  commentId: number | null;
  url: string;
  author: Account;
  /** SHA-256 (hex) of the output's body exactly as GitHub served it at readAt; the body itself is never kept. */
  bodySha256: string;
};
export type PrObs = {
  number: number;
  state: "open" | "closed" | "merged";
  mergedBy: Account;
  checkRuns: number;
  /** true: a public ruleset on the base branch requires checks; null: not determinable. */
  requiredChecks: true | null;
  url: string;
};
export type RunObs = {
  repo: { owner: string; ownerId: number; name: string; id: number; ownerType: string };
  run: { id: number; url: string; event: string; conclusion: string | null; createdAt: string; headSha: string; path: string; triggeringActor: Account };
  /** The lock file at the run's commit: its URL, SHA-256 and size, and the facts parsed from it (never its text). */
  lock: { url: string; sha256: string; bytes: number; facts: LockFacts } | null;
  outputs: OutputObs[] | null;
  pr: PrObs | null;
  readAt: string;
};

// ── The lock file: engine, each job's permissions block, the safe-outputs config (facts, never the file's text) ──

export type LockFacts = {
  engine: string | null;
  compiler: string | null;
  strict: boolean | null;
  jobs: Record<string, Record<string, string> | string>;
  safeOutputs: Record<string, Record<string, unknown> | null> | null;
  safeOutputsHow: string | null;
};

const SAFE_KINDS = [
  "create_pull_request", "push_to_pull_request_branch", "create_issue", "add_comment", "update_issue", "close_issue", "add_labels",
  "remove_labels", "create_discussion", "close_discussion", "update_pull_request", "close_pull_request", "create_pull_request_review_comment",
  "submit_pull_request_review", "add_reviewer", "assign_milestone", "assign_to_agent", "assign_to_user", "create_agent_session",
  "create_agent_task", "upload_asset", "update_release", "create_code_scanning_alert", "link_sub_issue", "hide_comment", "dispatch_workflow",
  "update_project", "create_project", "missing_tool", "missing_data", "noop", "mark_pull_request_as_ready_for_review",
];

export function parseLock(text: string): LockFacts {
  const out: LockFacts = { engine: null, compiler: null, strict: null, jobs: {}, safeOutputs: null, safeOutputsHow: null };
  const md = /^# gh-aw-metadata: (\{.*\})\s*$/m.exec(text);
  if (md) {
    try {
      const m = JSON.parse(md[1]!) as { agent_id?: string; engine_versions?: Record<string, string>; compiler_version?: string; strict?: boolean };
      out.engine = m.agent_id ?? Object.keys(m.engine_versions ?? {})[0] ?? null;
      out.compiler = m.compiler_version ?? null;
      out.strict = typeof m.strict === "boolean" ? m.strict : null;
    } catch {
      /* not JSON: the engine is looked for below */
    }
  }
  if (!out.engine) out.engine = /(?:GH_AW_ENGINE_ID|ENGINE_ID):\s*"?([a-z-]+)"?/.exec(text)?.[1] ?? null;
  const j = text.indexOf("\njobs:\n");
  if (j >= 0) {
    const parts = text.slice(j + 7).split(/^ {2}([A-Za-z0-9_-]+):\s*$/m);
    for (let i = 1; i + 1 < parts.length; i += 2) {
      const name = parts[i]!;
      const pm = /^ {4}permissions:[ \t]*(\S[^\n]*)?\n((?: {6}[a-z-]+:[^\n]*\n)*)/m.exec(parts[i + 1]!);
      if (!pm) continue;
      if (pm[1]) out.jobs[name] = pm[1].split("#")[0]!.trim();
      else
        out.jobs[name] = Object.fromEntries(
          pm[2]!
            .split("\n")
            .filter((l) => l.includes(":"))
            .map((l) => [l.split(":")[0]!.trim(), l.slice(l.indexOf(":") + 1).split("#")[0]!.trim()]),
        );
    }
  }
  const so = /GH_AW_SAFE_OUTPUTS_CONFIG:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (so) {
    try {
      const cfg = JSON.parse(JSON.parse(`"${so[1]}"`) as string) as Record<string, unknown>;
      const keep: Record<string, Record<string, unknown> | null> = {};
      for (const [k, v] of Object.entries(cfg)) {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const o: Record<string, unknown> = {};
          for (const kk of ["max", "target", "draft", "allowed"]) {
            let x = (v as Record<string, unknown>)[kk];
            if (x === undefined) continue;
            if (kk === "allowed" && Array.isArray(x)) x = x.length; // a count of allowed values, never the values
            if (kk === "target" && typeof x === "string" && x.includes("${{")) x = "an expression";
            o[kk] = x;
          }
          keep[k] = o;
        } else keep[k] = null;
      }
      out.safeOutputs = keep;
      out.safeOutputsHow = "GH_AW_SAFE_OUTPUTS_CONFIG";
    } catch {
      /* fall through to the kinds named */
    }
  }
  if (out.safeOutputs === null) {
    const kinds = SAFE_KINDS.filter((k) => text.includes(`safe_outputs_${k}.md`) || text.includes(`\\"${k}\\":`) || text.includes(`"${k}":`));
    if (kinds.length) {
      out.safeOutputs = Object.fromEntries(kinds.map((k) => [k, null]));
      out.safeOutputsHow = "kinds named in the lock file (no config block)";
    }
  }
  return out;
}

/** Each job's write scopes: scope -> the jobs whose token may write it. */
export function writeScopes(jobs: LockFacts["jobs"]): Record<string, string[]> {
  const w: Record<string, string[]> = {};
  for (const [name, p] of Object.entries(jobs)) {
    if (typeof p === "string") {
      if (p.includes("write")) (w[p] ??= []).push(name);
    } else for (const [k, v] of Object.entries(p)) if (v === "write") (w[k] ??= []).push(name);
  }
  return w;
}

// ── The entry ──

export type Cite = { url: string };
export type EntryFact<K extends PublicSourceFactKind, V> = { fact: K; value: V; evidence: string; how: string; cite: string };
export type Recheck = { noLogin: boolean; ifRepoDeleted: boolean | "partly"; how: string };

export type PublicSourceEntry = {
  format: typeof PUBLIC_SOURCE_FORMAT;
  id: string;
  label: typeof GH_AW_LABEL;
  ownerSigned: false;
  ownerSignedNote: typeof NOT_OWNER_SIGNED;
  note: typeof FACTS_NOTE;
  independence: typeof INDEPENDENCE;
  removalContact: typeof REMOVAL_CONTACT;
  source: {
    name: typeof GH_AW;
    system: "github";
    /** owner/repo */
    repository: string;
    run: { id: number; url: string };
    /** The workflow file as the run used it: its path, the commit, its URL at that commit and its SHA-256. */
    workflowRevision: { path: string; commit: string; url: string; sha256: string };
    terms: string;
  };
  subject: { kind: "github repository (organization-owned)"; owner: string; ownerId: number; repo: string; repoId: number; url: string };
  occurredAt: string;
  /** When NablaZ read the source, UTC (ISO 8601, ending in Z). */
  readAt: string;
  run: { id: number; url: string; workflowPath: string; headSha: string; event: string; conclusion: string | null };
  facts: {
    requestedBy: EntryFact<"REQUESTED_BY", { class: string; login?: string; event: string }>;
    agent: EntryFact<"AGENT", { product: typeof GH_AW; engine: string; compiler: string | null; actedAs: string[] }>;
    permission: EntryFact<
      "PUBLISHED_PERMISSION",
      { shape: typeof PUBLISHED_PERMISSION_SHAPE; label: string; jobs: LockFacts["jobs"]; writeScopes: Record<string, string[]>; safeOutputs: LockFacts["safeOutputs"]; safeOutputsHow: string | null; strict: boolean | null }
    >;
    actions: EntryFact<"ACTION", { kind: string; number: number; id: number | null; commentId: number | null; by: string }>[];
    outcome: EntryFact<"OUTCOME", { outcome: string; acceptedBy: string; checkRuns: number | null; requiredChecks: true | string | null; prNumber: number | null }>;
  };
  recheck: Record<"a" | "b" | "c" | "d" | "e", Recheck>;
  freeze: { readAt: string; lockFile: { url: string; sha256: string; bytes: number }; outputs: { url: string; sha256: string }[] };
};

export type Built = { ok: true; entry: PublicSourceEntry } | { ok: false; refused: Refusal; reason: string };
export type Refusal = "person-owned" | "not-full";

/** Conclusions of a run that never reached its agent: no output can cite it. */
export const NEVER_RAN = new Set(["skipped", "cancelled", "startup_failure", "action_required"]);

export const entryIdOf = (runId: number | string) => `gh-aw-run-${String(runId)}`;
export const ENTRY_ID = /^gh-aw-run-[0-9]{1,20}$/;
export const sha256Hex = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

const bot = (a: Account) => !!a && a.type.toLowerCase() === "bot";
const org = (a: Account) => !!a && a.type.toLowerCase() === "organization";
const accountClass = (a: Account): { class: string; login?: string } =>
  !a ? { class: "unknown" } : bot(a) ? { class: "a bot", login: a.login } : org(a) ? { class: "an organization", login: a.login } : { class: PERSON };

/** A one-line summary of the published permission: the write scopes and the outputs allowed, with their max. */
export function permissionLabel(l: LockFacts): string {
  const w = writeScopes(l.jobs);
  const scopes = Object.keys(w).sort();
  const outs = Object.entries(l.safeOutputs ?? {})
    .filter(([k]) => !["noop", "missing_tool", "missing_data"].includes(k))
    .map(([k, v]) => (v && typeof v.max === "number" ? `${k} (max ${v.max})` : k))
    .sort();
  return `${PUBLISHED_PERMISSION_SHAPE}: writes ${scopes.length ? scopes.join(", ") : "nothing"}; outputs ${outs.length ? outs.join(", ") : "none"}`;
}

/**
 * One run observed, to an entry or a refusal. Refused: a person-owned repository (never an entry, nothing kept), or any
 * of (a)-(e) not read (phase 1 is full entries only). The reason is the ingester's tally, never stored with facts.
 */
export function buildEntry(o: RunObs): Built {
  if (o.repo.ownerType !== "Organization") return { ok: false, refused: "person-owned", reason: "person-owned repository: never an entry" };
  const lock = o.lock ? o.lock.facts : null;
  const outs = o.outputs ?? [];
  const actedAs = [...new Set(outs.map((x) => x.author).filter((a) => bot(a) || org(a)).map((a) => a!.login))].sort();
  const missing: string[] = [];
  if (NEVER_RAN.has(String(o.run.conclusion))) return { ok: false, refused: "not-full", reason: `the run never reached its agent (${o.run.conclusion})` };
  if (o.outputs === null) missing.push("(d) the run's outputs could not be searched");
  else if (!outs.length) missing.push("(d) no public issue, PR or comment cites the run");
  if (!o.run.triggeringActor && o.run.event !== "schedule") missing.push("(a) the run carries no actor");
  if (!lock || !lock.engine) missing.push("(b) the lock file at the run's commit is not readable or names no engine");
  else if (outs.length && !actedAs.length) missing.push("(b) no public output shows the account it acted under (only persons' accounts)");
  if (!lock || (!Object.keys(lock.jobs).length && !lock.safeOutputs)) missing.push("(c) no permissions block or safe-outputs config in the lock file");
  const prOut = outs.find((x) => x.kind === "pull request opened");
  if (prOut && !o.pr) missing.push("(e) the PR the run opened is not readable");
  if (missing.length) return { ok: false, refused: "not-full", reason: missing.join("; ") };
  const l = lock!;
  const repoUrl = `https://github.com/${o.repo.owner}/${o.repo.name}`;
  const lockUrl = o.lock!.url;
  const readAt = new Date(o.readAt).toISOString();
  const scheduled = o.run.event === "schedule";
  const tc = accountClass(o.run.triggeringActor);
  const requestedBy: PublicSourceEntry["facts"]["requestedBy"] = scheduled
    ? { fact: "REQUESTED_BY", value: { class: ASKED_BY_WORKFLOW, login: o.repo.owner, event: "schedule" }, evidence: MATCHED, how: "a scheduled run: the organization asks through the workflow committed at the run's commit", cite: lockUrl }
    : { fact: "REQUESTED_BY", value: { ...tc, event: o.run.event }, evidence: MATCHED, how: `the account that triggered the run (${o.run.event})`, cite: o.run.url };
  const agentLogins = new Set(actedAs);
  const actions = outs.map((x) => ({
    fact: "ACTION" as const,
    value: { kind: x.kind, number: x.number, id: x.id, commentId: x.commentId, by: x.author && agentLogins.has(x.author.login) ? x.author.login : accountClass(x.author).class },
    evidence: MATCHED,
    how: "the output cites the run's URL",
    cite: x.url,
  }));
  let outcome: PublicSourceEntry["facts"]["outcome"];
  if (prOut && o.pr) {
    const p = o.pr;
    const acceptedBy =
      p.state === "merged"
        ? p.mergedBy && agentLogins.has(p.mergedBy.login)
          ? MERGED_THROUGH_AGENT
          : bot(p.mergedBy)
            ? `a bot (${p.mergedBy!.login})`
            : p.mergedBy
              ? MERGED_BY_PERSON
              : "merged; GitHub does not show who merged it"
        : p.state === "closed"
          ? "not accepted (closed unmerged)"
          : "not yet (open)";
    outcome = {
      fact: "OUTCOME",
      value: { outcome: p.state, acceptedBy, checkRuns: p.checkRuns, requiredChecks: p.requiredChecks === true ? true : REQUIRED_NOT_DETERMINABLE, prNumber: p.number },
      evidence: MATCHED,
      how: "the pull request's state, merger and check runs; required checks from the base branch's public rulesets",
      cite: p.url,
    };
  } else {
    const kinds = [...new Set(outs.map((x) => x.kind))].sort();
    outcome = { fact: "OUTCOME", value: { outcome: `posted (${kinds.join(", ")})`, acceptedBy: NO_ACCEPTANCE, checkRuns: null, requiredChecks: null, prNumber: null }, evidence: MATCHED, how: "the output is public; no one accepts a comment or an issue", cite: outs[0]!.url };
  }
  const entry: PublicSourceEntry = {
    format: PUBLIC_SOURCE_FORMAT,
    id: entryIdOf(o.run.id),
    label: GH_AW_LABEL,
    ownerSigned: false,
    ownerSignedNote: NOT_OWNER_SIGNED,
    ...NOTICES,
    source: {
      name: GH_AW,
      system: "github",
      repository: `${o.repo.owner}/${o.repo.name}`,
      run: { id: o.run.id, url: o.run.url },
      workflowRevision: { path: o.run.path, commit: o.run.headSha, url: lockUrl, sha256: o.lock!.sha256 },
      terms: SOURCE_TERMS,
    },
    subject: { kind: "github repository (organization-owned)", owner: o.repo.owner, ownerId: o.repo.ownerId, repo: o.repo.name, repoId: o.repo.id, url: repoUrl },
    occurredAt: o.run.createdAt,
    readAt,
    run: { id: o.run.id, url: o.run.url, workflowPath: o.run.path, headSha: o.run.headSha, event: o.run.event, conclusion: o.run.conclusion },
    facts: {
      requestedBy,
      agent: { fact: "AGENT", value: { product: GH_AW, engine: l.engine!, compiler: l.compiler, actedAs }, evidence: MATCHED, how: "engine from the lock file's gh-aw metadata; the account from the authors of the run's outputs", cite: lockUrl },
      permission: {
        fact: "PUBLISHED_PERMISSION",
        value: { shape: PUBLISHED_PERMISSION_SHAPE, label: permissionLabel(l), jobs: l.jobs, writeScopes: writeScopes(l.jobs), safeOutputs: l.safeOutputs, safeOutputsHow: l.safeOutputsHow, strict: l.strict },
        evidence: MATCHED,
        how: "published in the workflow's own lock file at the run's commit: each job's permissions block and the safe-outputs config",
        cite: lockUrl,
      },
      actions,
      outcome,
    },
    recheck: {
      a: { noLogin: true, ifRepoDeleted: false, how: scheduled ? "the workflow file at the run's commit" : "the run page" },
      b: { noLogin: true, ifRepoDeleted: false, how: "the lock file and the outputs' author" },
      c: { noLogin: true, ifRepoDeleted: false, how: "the lock file at the run's commit; its SHA-256 is frozen here" },
      d: { noLogin: true, ifRepoDeleted: "partly", how: "the output pages; GH Archive carried 7 of 166 measured runs' outputs; each output's SHA-256 is frozen here" },
      e: { noLogin: true, ifRepoDeleted: false, how: prOut ? "the pull request page" : "the output page" },
    },
    freeze: { readAt, lockFile: { url: lockUrl, sha256: o.lock!.sha256, bytes: o.lock!.bytes }, outputs: outs.map((x) => ({ url: x.url, sha256: x.bodySha256 })) },
  };
  return { ok: true, entry };
}

// ── Canonical bytes (RFC 8785, JCS), as the saved read ──

export function jcs(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("JCS: not a finite number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : jcs(x))).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${jcs(o[k])}`)
      .join(",")}}`;
  }
  throw new Error(`JCS: ${typeof v} is not JSON`);
}

// ── Reads ──

export type StoredEntry = { id: string; body: string; bodySha256: string; sourceStatus: string; statusAt: string | null };

/** An entry as a read serves it: the frozen document, its fingerprint, and the source's current status beside it. */
export function readView(s: StoredEntry) {
  const entry = JSON.parse(s.body) as PublicSourceEntry;
  return {
    label: entry.label,
    entry,
    entrySha256: s.bodySha256,
    sourceStatus: s.sourceStatus,
    ...(s.sourceStatus === SOURCE_GONE ? { sourceStatusNote: "the source answers 404 since " + (s.statusAt ?? "an unknown time") + "; the fingerprints frozen at write are kept" } : {}),
  };
}

/** A visitor's one-paragraph reading of an entry (docs, the report). */
export function visitorText(e: PublicSourceEntry, sourceStatus = SOURCE_AVAILABLE): string {
  const f = e.facts;
  const acts = f.actions.map((a) => `${a.value.kind} #${a.value.number}`).join(", ");
  return [
    `[${e.label}] ${e.subject.owner}/${e.subject.repo}, run ${e.run.id} (${e.occurredAt}).`,
    `Asked by: ${f.requestedBy.value.class}${f.requestedBy.value.login ? ` (${f.requestedBy.value.login})` : ""}, ${f.requestedBy.value.event}.`,
    `Agent: ${f.agent.value.product}, engine ${f.agent.value.engine}, acting as ${f.agent.value.actedAs.join(", ")}.`,
    `Permission: ${f.permission.value.label}.`,
    `Action: ${acts}.`,
    `Outcome: ${f.outcome.value.outcome}; accepted by: ${f.outcome.value.acceptedBy}.`,
    `${e.note}. Source: ${e.source.repository}, run ${e.source.run.id}, workflow ${e.source.workflowRevision.path} at ${e.source.workflowRevision.commit}; ${sourceStatus}.`,
    `Read by NablaZ at ${e.readAt} (UTC). ${e.independence}. To ask for its removal: ${e.removalContact}.`,
  ].join(" ");
}

/** /count's own population for these entries: never added to the record's live or dated figures. */
export function countBlock(n: { entries: number; actions: number; outcomes: number }) {
  return {
    kind: "public-source entry",
    label: GH_AW_LABEL,
    ...NOTICES,
    population: "counted apart: not owner-signed, never part of live or dated",
    entries: n.entries,
    facts: { REQUESTED_BY: n.entries, AGENT: n.entries, PUBLISHED_PERMISSION: n.entries, ACTION: n.actions, OUTCOME: n.outcomes },
  };
}
