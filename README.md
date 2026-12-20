<div align="center">
  <h1>Cordane — Contract Control</h1>
  <p><strong>The contract changed. Did the work?</strong></p>
</div>

Cordane reduces the gap between what a vendor agreement requires and what an
organisation's people, processes and systems are actually prepared to do.

When a contractual obligation changes, Cordane finds the point at which
completed work or existing proof no longer satisfies the latest agreement. It
connects source clauses to operational controls, Jira remediation, actual
evidence, amendments, accountable decisions, and an auditable verification
trail. **Contract changes have consequences; Cordane turns them into
controlled operational change rather than another document in an inbox.**

The central rule is simple: **a Jira issue marked DONE does not prove contract
fulfilment.** Evidence is assessed against the current obligation and version;
an amendment invalidates only proof that is actually affected; unrelated
controls and evidence remain intact.

### Who it is for

**Third-party risk, vendor-governance, procurement, legal-operations, risk,
security and operations teams.** Primary user: **Third-Party Risk Manager /
Vendor Governance Lead.** Cordane does not replace a CLM, GRC or Jira; it
connects agreement changes to controls, evidence, remediation, human review
and audit trails. Clinic data services are an illustrative scenario, not a
healthcare-only product.

### What value is meant to be created

- Faster operationalisation after amendments.
- Fewer overlooked contractual changes.
- Less unnecessary control rework.
- Fewer outdated procedures / stale evidence.
- Better visibility into unresolved obligations and ownership.
- More defensible vendor-oversight trails.
- Preserved valid proof while targeting affected proof only.

These are product goals; no customer-discovery or measured ROI is claimed.

---

## Codegeist 2026 — Forge application

The competition implementation lives in:

```text
codegeist-forge/
```

It is a native **Atlassian Forge** application for Jira, not a layer on the
original Next.js product. Start here:

- **Product / build guide:** [`codegeist-forge/docs/README.md`](./codegeist-forge/docs/README.md)
- **Judge verification:** [`codegeist-forge/docs/JUDGES.md`](./codegeist-forge/docs/JUDGES.md)
- **Storage + correctness audit:** [`codegeist-forge/docs/STORAGE_AUDIT.md`](./codegeist-forge/docs/STORAGE_AUDIT.md)
- **Manifest:** [`codegeist-forge/manifest.yml`](./codegeist-forge/manifest.yml)
- **Shared action layer:** [`codegeist-forge/src/actions/`](./codegeist-forge/src/actions/)

### What is implemented

- Registered contracts + amendments; actual contract versioning; verbatim
  clause grounding; compiled obligations + acceptance criteria.
- Selective amendment impact: changed clauses → affected controls → stale
  evidence → remediation; unchanged clauses + evidence preserved;
  `evaluatedControls` reasons.
- Recompilation of affected obligations. Failed recompilation is
  **fail-closed** (`REQUIRES_MAPPING_REVIEW`); it cannot verify against old
  criteria. Explicit authenticated human remapping.
- Content-aware verification: actual readable evidence, per-criterion
  assessment, verbatim supporting excerpts, content hash; unsupported,
  ambiguous, unreadable, stale or obsolete proof cannot verify.
- HIGH / CRITICAL human approval; authenticated human amendment decisions;
  immutable audit history + accurate current vs historical audit receipts.
- Real Jira remediation through `@forge/api` `requestJira`, with readback.
  No simulated Jira, no memory-backed production fallback.
- Custom UI contract intake, controls, evidence, amendment, remediation and
  human-review workflows. `.txt` / `.md` evidence + contract input; no PDF
  extraction claimed. Guided **Clinic 48h → 24h** sample.
- One shared deterministic action layer for Custom UI + Rovo.
- `rovo:agent`, `modules.action`, read-only `rovo:mcp`.

### Local verification

```bash
cd codegeist-forge

npm install
npm run typecheck
npm test
node scripts/validate-manifest.js

cd frontend
npm install
npm run build
```

Current checked results for this branch (verified locally on 2026-12-20 with
Node 24): **92 backend tests + 7 frontend tests**, typecheck, frontend
production build, and offline manifest validation via
`node scripts/validate-manifest.js` (legacy-schema compatibility validator;
**not** `forge lint`).

Authenticated Forge CLI checks/deployment (run with a real Atlassian account;
credentials not recorded here): **`npx @forge/cli@latest lint` passed** ("No
issues found"), and **`forge deploy -e development` succeeded** ("Deployed
Cordane to the development environment", app version 2.0.0, eligible for Runs
on Atlassian). Development deployment is real, but it is **not** the same as
a live Jira installation, a working installed app, live KVS verification, or
production deployment.

### Deploy

```bash
cd codegeist-forge
forge login
forge register          # replace the placeholder app.id ARI
forge lint
forge deploy
forge install           # or forge install --upgrade
forge tunnel            # optional local Custom UI tunnel
```

**Verified on this branch:** `forge lint` (authenticated) passed and
`forge deploy -e development` succeeded. **Not claimed unless actually tested:**
live Jira installation / upgrade on a real site, scope approval in Jira Admin,
KVS emulator, live KVS behaviour, live Jira workflow/readback in an installed
site, live Rovo agent invocation, live Atlassian MCP invocation, `forge tunnel`
against a live install, production deployment, Marketplace publishing, a judge
installation link, a demo video, or a Devpost submission. Consult the judge
guide's explicit PASS / BLOCKED / NOT RUN table.

---

## Original application (unmodified)

The repository's original **Next.js 14 / FastAPI / Python 3.11** Cordane
application remains in its original location outside `codegeist-forge/`.
Original source and application content are not part of this competition
build and are not claimed to share Cordane's Forge verification guarantees.

Do not describe the legacy application's generated summaries, four-agent
claims, model names, or pre-signature workflow as the Codegeist Forge
implementation. The Codegeist source, tests, and demonstration are under
`codegeist-forge/`.
