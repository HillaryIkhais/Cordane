# Cordane — Contract Control

**The contract changed. Did the work?**

Cordane turns contractual obligations into verifiable operational controls,
detects when amendments invalidate existing work or evidence, and makes teams
prove that their current processes satisfy the agreement.

## The problem

A Jira issue can say DONE while the organisation is still violating its
contract:

> A vendor agreement requires security incident notification within 48 hours.
> Its Jira issue says the incident response process is complete. But the
> attached runbook still allows 48 hours. A new amendment has changed the
> requirement. Nobody reopened the task. The company believes it is compliant
> when it is not.

## Cordane's solution

The missing operational control layer between:

**What the contract legally requires → what the organisation must do → what
Jira says was done → what the evidence actually proves → whether that evidence
remains valid under the latest contract version.**

Cordane detects the mismatch, identifies the exact clause, marks the affected
proof as stale, scopes the remediation, and produces an audit receipt.

## Architecture

```
┌─────────────────┐
│  Contract Text  │  ← supplied by the caller (no PDF parser — see below)
└─────────────────┘
       ↓
┌─────────────────┐
│ Obligation Ext  │  ← explicitly human-confirmed structured obligations
└─────────────────┘
       ↓
┌─────────────────┐
│  Grounding      │  ← deterministic: quote must be verbatim in the clause
└─────────────────┘
       ↓
┌─────────────────┐
│   Controls      │  ← clause-grounded, structured, auditable
└─────────────────┘
       ↓
┌─────────────────┐
│   Jira Issues   │  ← created / linked via the Forge Jira REST API
└─────────────────┘
       ↓
┌─────────────────┐
│   Evidence      │  ← attachments, Confluence pages, linked work
└─────────────────┘
       ↓
┌─────────────────┐
│  Verification   │  ← distinct from DONE status
└─────────────────┘
       ↓
┌─────────────────┐
│ Amendment Impact│  ← invalidates stale evidence, scopes remediation
└─────────────────┘
```

Every arrow is one action in `src/actions/`. The UI and the Rovo actions call
the **same** functions — there is no second implementation of the business
logic anywhere in the repository.

## Verification status (current)

- **Local (verified 2026-12-20, Node 24):** 92 backend tests pass, 7 frontend tests pass, typecheck passes, frontend production build passes, offline manifest validation passes (`node scripts/validate-manifest.js`, legacy-schema compatibility validator; not `forge lint`).
- **Authenticated Forge CLI (verified):** `npx @forge/cli@latest lint` passed ("No issues found"). `forge deploy -e development` succeeded ("Deployed Cordane to the development environment", app version 2.0.0, eligible for Runs on Atlassian).
- **Not verified:** live Jira installation/upgrade on a real site, scope approval in Jira Admin, live KVS/KVS emulator, live Jira workflow/readback in an installed site, Rovo agent invocation, Atlassian MCP invocation, `forge tunnel` against a live install, production deployment, judge installation link, demo video, Devpost submission.
- **Important:** a development deployment is real but does **not** mean the app is installed or functioning in Jira.

## Key features

### Amendment impact that does not over-reach

When a contract version changes, Cordane:

1. Compares the two versions clause by clause.
2. Classifies each **actually changed** clause. A clause whose text is
   identical is not a change and is not treated as one.
3. Reconsiders **only** the controls whose source clause changed.
4. Marks incompatible proof as `STALE`, with a reason naming the cause.
5. Leaves every other control's evidence and verdict untouched — and records
   the untouched controls in `evaluatedControls`, each with the reason, so the
   decision is visible rather than silent.
6. Flags consequential changes as `humanDecisionRequired`.

A deadline change is handled with a specific rule: prior proof was verified
against the **old** deadline, so it cannot demonstrate the new one. That
proof becomes stale. A control on a different clause is not affected.

### Evidence, not task completion

A Jira status of DONE is not proof of contractual fulfilment. The Jira status
is never read on the decision path.

Cordane verifies, in order:

- The evidence reference exists.
- The evidence belongs to this control.
- The evidence was submitted against the control's current contract version.
- The control is not superseded, stale or awaiting change review.
- **Readable evidence content was submitted** (a bare reference cannot prove
  fulfilment; pasted `.txt` / `.md` evidence is supported; unreadable or
  unsupported content cannot verify).
- The content hash matches what was stored; nothing was truncated.
- The control has acceptance criteria to verify against.
- **Every mandatory criterion has adequate support**, each `SUPPORTED`
  result carrying a verbatim excerpt that occurs in the evidence; output is
  re-validated. Evidence saying 48 hours does not support a 24-hour
  requirement. Ambiguity, contradiction, insufficient evidence, numeric/time
  failure, date/field mismatch, or inability to assess returns non-VERIFIED;
  ambiguity / contradiction requires human review. No paid model is used.
- Consequential amendments require an explicitly recorded authenticated
  human amendment decision when `humanDecisionRequired` is true.
- HIGH or CRITICAL controls require a recorded, authenticated human
  approval event for **this** evidence and version. A caller-supplied boolean
  cannot bypass it; reviewer / approval identity is taken from server-side
  Forge invocation context. The agent cannot approve on a human's behalf.
- Evidence content is stored verbatim; oversized input is rejected, never
  silently truncated.

The first failure is the reason. Every verdict carries a human-readable
reason. Outcomes: `VERIFIED`, `REJECTED`, `INSUFFICIENT_EVIDENCE`, `STALE`,
`REQUIRES_HUMAN_REVIEW`.

**Scope of `VERIFIED`.** It means actual evidence supports every applicable
acceptance criterion for the current version. Separately, `scopeOutcome`
distinguishes `DESIGN_ALIGNED`, `OPERATING_EVIDENCED`, `OPERATING_GAP`,
`NOT_EVIDENCED`, `NEEDS_HUMAN_REVIEW`. `currentCompliance=true` alone never
distinguishes those results. `evidenceScope=CONTROL_DESIGN` cannot imply
operating effectiveness. **Control-design alignment** (e.g. a procedure says
notification occurs within 24 hours) is different from actual operation.
Operating effectiveness requires appropriate actual records and provenance;
appropriate timestamped incident records, notification logs and service
reports can support `OPERATING_EVIDENCED`, subject to the obligation's actual
requirements. A procedure cannot prove actual incident timing; a report
announcement is not the report itself. No `CONTROL_DESIGN`,
`OPERATING_EFFECTIVENESS`, or `UNSPECIFIED` scope is inferred.

### Storage that cannot tear

Every logical action is one Forge Key-Value Store transaction. Either every
record changes or none does. Concurrency is handled by an exclusive write
lock, a monotonic revision claim, and a pre-commit re-read that refuses a
stale write with `REVISION_CONFLICT`.

See [`docs/STORAGE_AUDIT.md`](./STORAGE_AUDIT.md) for the full audit — eighteen
defects found and fixed, including a key format that Forge would have
rejected on every single write.

## Repository layout

```
codegeist-forge/
├── manifest.yml          Forge manifest: scopes, UI, Rovo; no paid model
├── src/
│   ├── actions/          THE shared action layer (10 actions)
│   ├── kvs/              Storage: backend abstraction + transactional store
│   ├── actions/deterministic-verifier.ts  Explicit auditable checks
│   ├── jira.ts           Jira REST client + in-memory fake
│   ├── index.ts          @forge/resolver registration for Custom UI
│   ├── resolvers.ts      Shared plain FaaS + action-layer entry points
│   └── types.ts          The data model
├── tests/
│   ├── atomicity.test.ts Storage atomicity, concurrency, platform limits
│   ├── jira.test.ts      Jira transport tests
│   └── scenario.test.ts  The full end-to-end journey
├── frontend/             Custom UI (React + Vite)
└── docs/
    ├── JUDGES.md         60-second verification + honesty table
    ├── STORAGE_AUDIT.md  The storage audit
    └── README.md         This file
```

## Running it

```bash
cd codegeist-forge

npm install
npm run typecheck    # passes clean
npm test             # backend tests + typecheck

cd frontend
npm install
npm test -- --run    # frontend tests (vitest)
npm run build        # builds to frontend/dist, which is what the manifest serves
```

Current verified local results (2026-12-20, Node 24): **92 backend tests pass**,
**7 frontend tests pass**, typecheck passes, frontend production build passes,
and `node scripts/validate-manifest.js` passes (offline legacy-schema/compat
validator, not `forge lint`).

### Deploying to Jira

```bash
cd codegeist-forge

forge register       # injects your real `app.id` ARI into manifest.yml
forge lint           # authenticated Forge CLI lint
forge deploy         # requires the Forge CLI and a Jira Cloud site
forge install        # or `forge install --upgrade` for an existing install
```

**Verified on this branch (authenticated Forge CLI):** `npx @forge/cli@latest
lint` passed ("No issues found") and `forge deploy -e development` succeeded
("Deployed Cordane to the development environment", app version 2.0.0, eligible
for Runs on Atlassian).

**Still not verified:** live Jira installation / upgrade on a real site, scope
approval in Jira Admin, KVS emulator, live KVS behaviour, live Jira workflow
with readback in an installed site, Rovo agent invocation, Atlassian MCP
invocation, `forge tunnel` against a live install, production deployment, a
judge installation link, a demo video, or a Devpost submission. Development
deployment is real but does **not** mean the app is installed or functioning in
Jira.

This manifest was also validated offline against Atlassian's own
`@forge/manifest` schema (13.9.1, shipped with `@forge/cli` 16.0.0) via
`node scripts/validate-manifest.js` — schema shape, module/function/resource
references, resource paths, handler files, key lengths, Rovo action
references and scope names. That offline validator is separate from
authenticated `forge lint`. Local test success is not live verification.

**Manifest shape verified against the schema:**

- `app.id` + `app.runtime.name` (`nodejs24.x`); the placeholder
  `app.id` in this repo is replaced by `forge register`.
- `modules.function` entries (`key` ≤ 23 chars; `handler: file.function`
  relative to `src/`), `modules.action`, `rovo:agent`,
  `rovo:mcp`, `jira:issuePanel`, `jira:globalPage`, `jira:projectPage`.
- `modules.X.resolver.function` → `@forge/resolver`, with
  `modules.X.resource` → `frontend/dist`. (`modules.X.function` is not the
  Custom UI invoke path.)
- `modules.action` uses `actionVerb` + `inputs`, **not** `input` / `output`.
- `rovo:agent.prompt`, **not** `systemPrompt`. `actions` are action keys.
- `rovo:mcp.tools` is a list of action key strings.

**Permissions:** `storage:app`, `read:jira-work`, `write:jira-work`,
`read:jira-user`. Jira REST uses `@forge/api` `requestJira` (`route`-safe
URLs, `asApp()`); no `api: true`, no `asap`, no `api.atlassian.com` egress
entry is needed. No external `fetch`. Search uses
`GET /rest/api/3/search/jql` (the removed `/rest/api/3/search` is not used);
issue creation uses `POST /rest/api/3/issue` with Atlassian Document Format.

## What is not built

Stated plainly, because a judge should not have to discover it:

- **No PDF text extraction.** The action layer takes `extractedText` from the
  caller. There is no PDF parser in this app.
- **No signed PDF receipt.** The audit receipt is a recomputed JSON view of
  the committed records.
- **No contract upload UI.** Registration happens through the action layer.
- **No PDF-only extraction.** Contract intake and evidence accept readable
  `.txt` / `.md`; PDF is not claimed unless reliably extracted (it is not
  here). Registration takes `extractedText`.
- Human amendment decisions: authenticated approve / reject (with reason) /
  pending on `humanDecisionRequired` amendments; no bulk revert of history.
- No content retrieval from Confluence / Jira attachments / external links:
  actual evidence content must be pasted or uploaded; a reference alone
  cannot verify.
- **Not published to the Marketplace and not installed on a live site.** The
  KVS emulator was never run against this code, so the tests use an in-memory
  backend that models the documented KVS semantics rather than a live KVS.

## Judges' quick start

```bash
cd codegeist-forge
npm install && npm test
```

Then read [`docs/JUDGES.md`](./JUDGES.md), which maps every claim to the test
that proves it — and lists, in the same document, everything that is *not*
built.
