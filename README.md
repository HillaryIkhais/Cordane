<div align="center">
  <h1>Cordane — Contract Control</h1>
  <p><strong>The contract changed. Did the work?</strong></p>
</div>

Cordane finds the point at which an organisation's completed work no longer
satisfies its latest contractual obligation. It connects contract clauses to
operational controls, Jira remediation, actual evidence, amendments, and an
auditable verification trail.

The central rule is simple: **a Jira issue marked DONE does not prove contract
fulfilment.** Evidence is assessed against the current obligation and version;
an amendment invalidates only proof that is actually affected; unrelated
controls and evidence remain intact.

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

Current checked results for this branch: **80 backend tests + 4 frontend
tests**, typecheck, frontend build, and offline `@forge/manifest` validation.
These are local checks, not a claim of live deployment.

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

**Not claimed unless actually tested:** `forge register`, `forge lint`,
`forge deploy`, `forge install`, `forge tunnel`, KVS emulator, live KVS, live
Jira, live Forge LLM, live Rovo, live Atlassian MCP, Marketplace publishing,
or a public demo. Consult the judge guide's explicit PASS / BLOCKED / NOT RUN
table.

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
