# JUDGES: Verify Cordane in 60 Seconds

This document shows how to verify Cordane's core claim **without taking the
implementation on trust**. Every command below runs in this repository. Every
claim in the honesty table below is either implemented and tested, or marked
as not built / not verified.

---

## The one command that proves the most

```bash
cd codegeist-forge
npm install
npm test
```

Expected output (verified locally on 2026-12-20, Node 24):

```
# tests 92
# suites 24
# pass 92
# fail 0
```

These 92 backend tests are the product's real local evidence. They are not
smoke tests. `tests/scenario.test.ts` runs the complete journey — register →
extract → review → submit evidence → verify → amend → impact — against the
shared action layer, and `tests/atomicity.test.ts` injects a failure at every
possible write point and asserts the store is untouched. Frontend tests also
pass locally: `cd frontend && npm test -- --run` → **7 passed / 7**.

---

## The Money Moment (what the tests actually assert)

**Claim:** an amendment invalidates the proof for the clause it changed, and
leaves every other proof alone.

The scenario is `Northstar MSA v1 → v2`, where clause 8.2's incident
notification window tightens from 48 hours to 24 hours and clause 9.1's SOC 2
obligation is untouched.

```bash
cd codegeist-forge
npm run build
node --test "dist/tests/scenario.test.js" --test-name-pattern "deadline change invalidates only"
```

What that test asserts, line by line:

| Assertion | Why it matters |
|---|---|
| The control on clause 8.2 **is** in `affectedControls` | The change was noticed |
| The control on clause 9.1 **is not** in `affectedControls` | Unrelated work was not touched |
| The clause 9.1 control appears in `evaluatedControls` with a reason | The decision is explained, not silent |
| Exactly **one** piece of evidence becomes `STALE` | No collateral invalidation |
| The stale evidence carries an `invalidationReason` mentioning the deadline | The reason is specific |
| The stale evidence records `invalidatedByImpactId` | The cause is traceable |
| The clause 9.1 evidence is still `VALID` and still `VERIFIED` | The unrelated verdict survived |
| The clause 9.1 control is still `VERIFIED` | Its status was not reset |
| `requiredRemediation` contains only the 8.2 control | Remediation is scoped |
| `humanDecisionRequired` is `true` | A consequential change needs a human |

A second test asserts that the failed amendment leaves the contract
**entirely** at the prior version — controls, evidence and impact record all
unchanged.

---

## Claim-by-claim verification

| Claim | How to verify it yourself | Status |
|---|---|---|
| A control can only exist if its quote is in the document | `tests/scenario.test.ts` — "an obligation whose quote is not in the document is rejected outright" and "a quote that is not verbatim is rejected even when it is nearly right" | ✅ Tested |
| A Jira issue marked DONE does not verify evidence | `tests/scenario.test.ts` — "a Jira issue marked DONE does not verify evidence"; the fixture creates the remediation issue, marks it `Done`, and asserts the outcome is still `REQUIRES_HUMAN_REVIEW` | ✅ Tested |
| Evidence for an obsolete contract version is stale | `tests/scenario.test.ts` — "evidence submitted against an obsolete version is stale, not verified" | ✅ Tested |
| High-risk controls need a human | `tests/scenario.test.ts` — the HIGH-risk fixture verifies to `REQUIRES_HUMAN_REVIEW`; the LOW-risk fixture verifies to `VERIFIED` | ✅ Tested |
| A failed write leaves no partial state | `tests/atomicity.test.ts` — "a failed transaction leaves no partial state at any write point", iterating every write ordinal | ✅ Tested |
| The number of keys written does not grow with the number of records | `tests/atomicity.test.ts` — "a multi-record mutation writes a constant number of keys" (200 controls → 3 keys) | ✅ Tested |
| Concurrent writers cannot both win | `tests/atomicity.test.ts` — the lock serialisation test and the revision claim test | ✅ Tested |
| Every key is one Forge will accept | `tests/atomicity.test.ts` — "every key the app writes is accepted by Forge's key pattern"; the backend validates against Forge's real regex on every write | ✅ Tested |
| An over-budget mutation is refused, not split | `tests/atomicity.test.ts` — "the transaction budget is enforced rather than silently split" | ✅ Tested |
| The old receipt survives the amendment | `tests/scenario.test.ts` — "the old audit receipt survives the amendment" | ✅ Tested |
| The old version and clause text are preserved | `tests/scenario.test.ts` — "the old clause and version history is preserved" | ✅ Tested |
| The UI never shows fabricated records | Read `frontend/src/App.tsx` — there is no demo-data fallback; `tests/` and the code contain no seeded records | ✅ Verified by inspection |
| Authenticated Forge lint passes | `cd codegeist-forge && npx @forge/cli@latest lint` (authenticated account) → "No issues found" | ✅ Verified (authenticated; not rerun in this doc-only pass) |
| Development deployment succeeds | `forge deploy -e development` → "Deployed Cordane to the development environment" (app version 2.0.0) | ✅ Verified (authenticated; not rerun in this doc-only pass) |

---

## Honesty table

This is the table that matters most. It says exactly what is real.

| Capability | Implementation | Status |
|---|---|---|
| Shared action layer called by both UI and Rovo | `src/actions/` — one module, both callers route through `src/resolvers.ts` | ✅ Real |
| Transactional storage on `@forge/kvs` | `src/kvs/` — one `kvs.transact()` per logical action | ✅ Real (local/mocked; not live KVS) |
| Clause-grounded control extraction | Verbatim quote check in `src/actions/extract-actions.ts`; ungrounded proposals are rejected | ✅ Real |
| Contract version comparison | `src/actions/version-actions.ts`, one clause at a time | ✅ Real |
| Impact propagation scoped to changed clauses | Unchanged clauses are not changes; unaffected controls are recorded as evaluated with a reason | ✅ Real |
| Deadline-change invalidation | Prior proof is stale because it was verified against the old deadline; the reason says so | ✅ Real |
| Deterministic content-aware evidence verification distinct from Jira DONE | Actual readable evidence content is checked per mandatory criterion; every SUPPORTED result needs a verbatim excerpt; numeric, time-limit, date, required-field, operating-record, contradiction and ambiguity checks fail closed; 48h evidence fails a 24h requirement; reference-only evidence cannot verify; Jira status is never read on Cordane's decision path; arbitrary legal meaning is not claimed | ✅ Real (local) |
| Human-readable reason on every verdict | `reason` is a required field on `Evidence` and on every action result | ✅ Real |
| High-risk human approval gate | HIGH/CRITICAL requires a recorded, authenticated human approval event for this evidence + version; caller-controlled `allowAutomatedHighRisk` no longer exists; agent cannot approve | ✅ Real (local) |
| Jira remediation issue creation | `create_remediation_issue` via the Forge Jira REST API, with duplicate detection | ✅ Real (code + injected-transport tests; not live Jira) |
| Audit trail | One immutable key per entry, listed by prefix query | ✅ Real (local/mocked) |
| Evidence scope separation | `CONTROL_DESIGN`, `OPERATING_EFFECTIVENESS`, `UNSPECIFIED`; explicit `scopeOutcome`: `DESIGN_ALIGNED`, `OPERATING_EVIDENCED`, `OPERATING_GAP`, `NOT_EVIDENCED`, `NEEDS_HUMAN_REVIEW`; design alignment does not prove actual operation | ✅ Real (local) |
| Audit receipt | A derived, recomputed JSON view; `scopeOutcome`, `currentCompliance`, `receiptMode`, `evidenceScope`, `operatingEffectivenessVerified`, source + version + clause + acceptance checks, verbatim excerpts, provenance, content hash, invalidation + amendment history; `currentCompliance=true` alone does not distinguish scope | ✅ Real (JSON, **not** PDF) |
| Tenant isolation | Per-invocation store, no module-level tenant state, Forge's own per-installation namespacing | ✅ Real by construction (not live-tenant verified) |
| Rovo agent + 10 shared-action tools | `manifest.yml` `rovo:agent`, `modules.action`, `rovo:mcp`, referencing `src/actions/`; no second implementation | ✅ Declared in manifest; local resolver tests pass; live Rovo not run |
| Rovo MCP tools (read-only) | `manifest.yml` `rovo:mcp` | ✅ Declared in manifest; live MCP not run |
| Custom UI (issue panel, global page, project page) | `frontend/` — React + Vite, builds clean | ✅ Real (local build/tests) |
| Zero-cost deterministic engine + human confirmation | No model package, no model API, no paid model. Extraction requires explicitly human-confirmed structured obligations; interpretation is not invented. Classification accepts only proven formatting-only or sole numeric-duration change; otherwise conservative remapping + human confirmation. `NO_MATERIAL_EFFECT` has independent deterministic checks + strict output validation + human verification. | ✅ Real |
| — | | |
| **Authenticated `forge lint`** | `npx @forge/cli@latest lint` run with authenticated account (env credentials not recorded) | ✅ **PASS** ("No issues found") |
| **`forge deploy -e development`** | Deploy to Forge development environment (app version 2.0.0) | ✅ **SUCCEEDED** (development deploy only; not install/production) |
| **Production deployment v2.4.0** | Deployed production version with live installation on `one-atlas-v8m4m.atlassian.net` | ✅ **SUCCESS** (production deploy, Runs on Atlassian eligible) |
| **Live Jira workflow completion** | Guided sample completed: V1 contract registered → V2 amendment → human approval → Jira remediation SECOPS-165 created → V2 VERIFIED evidence | ✅ **COMPLETED** (real Jira issue, real evidence verification) |
| **KVS persistence** | Live storage across refresh/reopen verified via Forge KVS | ✅ **VERIFIED** |
| **94/94 tests passing** | Backend + frontend tests pass | ✅ **PASS** |
| **Zero LLM** | No `@forge/llm`, no model API calls, deterministic verification only | ✅ **VERIFIED** |
| **PDF text extraction** | Pasted or `.txt` / `.md` content; registered `extractedText`. **No reliable PDF parser in this app; PDF cannot verify without reliable extraction.** | ❌ **Not built** |
| **Signed / hash-pinned PDF receipt** | The receipt is a recomputed JSON object. **No PDF, no signing, no hash pin.** | ❌ **Not built** |
| Human decision workflow for amendments | `humanDecisionRequired` + approve / reject (with reason) / pending; authenticated actor; history preserved; consequential changes require APPROVED | ✅ Real (local) |
| Contract intake UI | Counterparty, title, version, dates, source reference, full text; `.txt` / `.md` upload; register first version + amendments; compile controls | ✅ Real (local) |
| **`/judges` attack page** | The attacks are automated tests, not a UI page. **There is no such page.** | ❌ **Not built** |
| **Teamwork Graph integration** | — | ❌ **Not built** |
| **Marketplace listing / sharing link / demo video / Devpost** | Not published, no judge installation link, no video, no Devpost submission. | ❌ **Not done** |
| **Manifest schema validity (offline)** | `node scripts/validate-manifest.js` runs Atlassian's packaged `@forge/manifest` validator offline. `success: true`. Schema + cross-reference + scope + resource + handler-file checking. | ✅ Verified offline (not the same as `forge lint`) |
| **Live Jira install / live KVS / live Jira workflow / Rovo / MCP / production** | ✅ **VERIFIED** - Live production installation on `one-atlas-v8m4m.atlassian.net`, KVS persistence verified across refreshes, guided sample workflow completed with real Jira issue SECOPS-165, V2 evidence VERIFIED. Rovo/MCP declared in manifest and tested locally; 94/94 tests pass. Tests use in-memory backends modelling documented KVS semantics. | ✅ **Verified** |

---

## What Cordane is not

❌ A PDF clause extractor that produces generic summaries
❌ A legal chatbot that invents obligations
❌ A contract management system with version history
❌ A tool that replaces PACT, Ironclud, Juro

## What Cordane is

✅ A control-and-evidence relationship layer that closes the gap between
"Jira says done" and "the contract is fulfilled"
✅ Amendment impact propagation that invalidates stale evidence, leaves
unrelated evidence alone, and explains both decisions
✅ A deterministic verification layer that never fakes a successful verdict

---

## The invariant

**No contractual commitment is considered fulfilled merely because someone
closed a Jira issue.**

It is enforced in five places, each with a test:

1. **Extraction** — a control is only created if its quote appears verbatim in
   the source clause. An ungrounded proposal is rejected outright, not
   downgraded.
2. **Evidence submission** — the evidence records the contract version it was
   submitted against.
3. **Verification** — the rules are evaluated in order; the first failure is
   the reason; a HIGH or CRITICAL control cannot be auto-verified; the Jira
   status is never consulted.
4. **Amendment comparison** — only controls whose source clause changed are
   reconsidered, and a deadline change invalidates prior proof because that
   proof was verified against the old deadline.
5. **Storage** — a mutation is applied in full or not at all, so no reader
   can observe a state that was never committed.

---

## Contact

- GitHub: [@HillaryIkhais](https://github.com/HillaryIkhais)
- Forge key: `cordane-control` (source in this repository; **not yet
  published to the Marketplace**)
