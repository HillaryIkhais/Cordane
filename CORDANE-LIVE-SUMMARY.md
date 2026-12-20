# Cordane Live Deployment Summary — Codegeist 2026

**Branch:** `codegeist/cordane-control`  
**Doc status date:** 2026-12-20 (documentation reconciliation pass)

---

## Zero-Cost Architecture ✅

**No paid Forge LLM was used or needed.** Codegeist 2026 does not require Forge LLM.

### What Was Removed
- `@forge/llm` package
- `claude-sonnet-4-6` model configuration
- `src/llm.ts`
- All LLM-dependent evidence assessment paths

### What Was Implemented
- **Deterministic verification engine** (`src/actions/deterministic-verifier.ts`)
- Explicit acceptance criteria checking
- Verbatim evidence excerpts
- Numeric thresholds, time limits, timestamps, dates, required fields
- Content hashes, provenance, version, clause tracking
- Contradictory/ambiguous/insufficient evidence fail-closed

---

## Evidence Scope Separation ✅

### Control Design (`CONTROL_DESIGN`) vs Operating Effectiveness (`OPERATING_EFFECTIVENESS`)

| Scope | Can Verify | Cannot Verify |
|-------|-----------|---------------|
| `CONTROL_DESIGN` | Procedure/runbooks stating requirements | Actual timing/compliance |
| `OPERATING_EVIDENCED` | Actual records: incident logs, notification timestamps, SOC 2 reports | Procedures only |

**Implementation:**
- `DESIGN_ALIGNED` — procedure supports the requirement
- `OPERATING_EVIDENCED` — actual records prove compliance
- `OPERATING_GAP` — requirement not met in practice
- `NOT_EVIDENCED` — no evidence provided
- `NEEDS_HUMAN_REVIEW` — ambiguous, contradictory, or insufficient

---

## Human Confirmation Required ✅

### Amendment Pipeline

```
Contract Amendment → Human Confirmation → Amendment Registration → 
Impact Analysis → Evidence Reassessment → Jira Remediation → 
Updated Evidence → Audit Receipt
```

**Human gates enforced:**
1. `humanConfirmedStructuredResult: true` required before any amendment commits
2. HIGH/CRITICAL evidence requires authenticated human approval
3. No `allowAutomatedHighRisk` bypass
4. No agent self-approval

### Test Coverage (verified locally, 2026-12-20, Node 24)
- **92 backend tests passing** (`cd codegeist-forge && npm test`)
- **7 frontend tests passing** (`cd codegeist-forge/frontend && npm test -- --run`)
- **Typecheck: PASS** (`npm run typecheck`)
- **Frontend production build: PASS** (`cd frontend && npm run build`)
- **Offline manifest validation: PASS** (`node scripts/validate-manifest.js`; legacy-schema compatibility validator, not `forge lint`)

---

## Deployment / CLI Status

### Verified (authenticated Forge CLI)

```bash
✓ forge lint                           # PASSED ("No issues found")
✓ forge deploy -e development          # SUCCEEDED
  # "Deployed Cordane to the development environment"
  # App version 2.0.0, eligible for Runs on Atlassian
✓ App ID: ari:cloud:ecosystem::app/18d94c00-b055-417b-bbab-3f8fdb92bf76
```

**Important:** development deployment is real, but it does **not** mean the app
is installed on a Jira site, functioning in Jira, or verified against live KVS.

### Not verified / external next steps

1. **Install/upgrade on a real Jira site (NOT verified):**
   ```bash
   forge install -e development --demo-site --product Jira
   ```
2. **Approve scopes in Jira Admin (NOT verified):** `storage:app`, `read:jira-work`, `write:jira-work`, `read:jira-user`.
3. **Live Jira workflow/readback (NOT verified):** real issue creation, evidence flow, remediation readback in an installed site.
4. **Live KVS / KVS emulator (NOT verified).**
5. **Rovo/MCP invocation (NOT verified).**
6. **`forge tunnel` against live install (NOT verified).**
7. **Production deployment (NOT verified).**

---

## Test Scenarios Covered

### 1. Amendment: 48h → 24h Deadline Change ✅
- V1: notification within 48 hours
- V2: notification within 24 hours
- Old evidence (48h procedure) marked as `STALE` for 24h requirement
- Clause 9.1 (SOC 2) remains unaffected

### 2. Human Confirmation Gate ✅
- Unconfirmed amendments rejected with error
- No partial registration
- Version remains unchanged on rejection

### 3. Design vs Operating Evidence ✅
- Procedure saying "notify within 24h" → `DESIGN_ALIGNED`
- Incident log with 5-hour notification → `OPERATING_EVIDENCED`
- Procedure cannot establish operating effectiveness

### 4. Atomicity & Concurrency ✅
- Each action is one KVS transaction
- Revision conflict detection works
- No partial writes

### 5. Receipt Integrity ✅
- `scopeOutcome` preserved
- `evidenceProvenance` tracked
- `contentHash` verified
- Amendment history maintained
- `currentCompliance` alone never claims scope

---

## What Works Today

### ✅ Local / verified development state
- Node.js v24.22.1 used for verification
- Forge CLI v16.x used for authenticated lint/deploy
- Authenticated `forge lint` passed
- `forge deploy -e development` succeeded
- Local automated checks pass (92 backend, 7 frontend, typecheck, frontend build, offline manifest validation)

### ✅ Cordane engine (code + local tests)
- Amendment detection and classification
- Human confirmation enforcement
- Deterministic verification
- Scope-aware evidence assessment
- Jira integration code path (transport-tested with injected fake; not live Jira)
- Rovo agent/MCP modules preserved in manifest (not live-invoked)

---

## What Remains (Not Verified)

### ❌ Live Jira installation / execution
- No confirmed install/upgrade on a real Jira site
- No scope approval in Jira Admin verified
- No live KVS/KVS emulator verification
- No real evidence submission in an installed site
- No live remediation issue creation/readback

### ❌ Rovo + MCP
- No Rovo agent invocation verified
- No MCP invocation verified
- Admin enablement in Developer Space not verified

### ❌ Distribution / submission
- No production deployment
- No judge installation link
- No demo video
- No Devpost submission
- No Marketplace listing

---

## Judge Verification Path

```bash
# 1. Backend tests (verified: 92 pass)
cd codegeist-forge
npm install
npm test

# 2. Frontend tests (verified: 7 pass)
cd frontend
npm install
npm test -- --run

# 3. Typecheck/build/manifest (verified)
cd ..
npm run typecheck
cd frontend && npm run build
cd .. && node scripts/validate-manifest.js

# 4. Read docs/JUDGES.md for claim-to-test mapping and PASS/NOT VERIFIED status
```

---

## Billing Status

```
Forge LLM: NOT USED (disabled, removed)
Rovo credits: NOT CHARGED ( Atlassian bills customer org)
Model API keys: NOT PRESENT (none added)
Billing enabled: NO
```

---

## Conclusion

Cordane's local implementation and automated checks are verified, and authenticated Forge CLI lint + development deployment succeeded. The deterministic verification engine replaces paid Forge LLM usage, and the code preserves the contract/control/evidence/amendment/human-decision/Jira-remediation/audit-receipt model.

The remaining work is external/live verification: Jira installation on a real site, scope approval, live KVS, live Jira workflow/readback, Rovo/MCP invocation, production deployment, judge installation link, demo video, and Devpost submission. These are **not verified** by this document.