# Storage Atomicity Audit

Date: 2026-11-27
Scope: `codegeist-forge/src/kvs/`, `src/actions/`, `src/resolvers.ts`, `manifest.yml`, `frontend/src/`

Every platform fact below was verified against Atlassian's documentation and
against the published SDK type definitions, not assumed.

## Platform facts (verified 2026-11-27)

| Fact | Value | Source |
|---|---|---|
| Storage SDK | `@forge/kvs` (2.1.3) — **not** legacy `@forge/api` `storage` | KVS reference, "Migrating to @forge/kvs from legacy storage" |
| Required scope | `permissions.scopes: [storage:app]` | KVS reference, "Scope requirement" |
| Single-key write | Atomic — value updated in full or not at all | KVS reference, "Conflict resolution" |
| Cross-key write | **Not** atomic — requires `kvs.transact()` | KVS transactions reference |
| Transaction limits | max **25 operations**, max **4 MB** payload, each key usable once | KVS transactions reference |
| `transact.set` options | `{ ttl? }` only — **no `keyPolicy`** | `interfaces/transaction.d.ts`, `interfaces/types.d.ts` |
| Plain `kvs.set` options | `{ ttl?, keyPolicy: 'OVERRIDE' \| 'FAIL_IF_EXISTS', returnValue?, returnMetadataFields? }` | `interfaces/types.d.ts` |
| `transact.check` | Requires custom-entity conditions; **not** usable for raw KVS keys | `interfaces/transaction.d.ts` |
| **Key format** | **`/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/` — `/` is NOT permitted** | KVS and Custom Entity Store limits, "Key format" |
| Value size | **240 KiB** max per persisted value | KVS and Custom Entity Store limits |
| Object depth | 31 max | KVS and Custom Entity Store limits |
| Read consistency | `kvs.get` strictly consistent; `kvs.query` eventually consistent | KVS reference, "Data consistency" |
| Rate limits | 4000 reads/min, 4000 writes/min, requests rounded up to 10 KB | KVS and Custom Entity Store limits |
| Namespacing | Automatic per app **and per installation** — no tenant prefix needed | KVS reference, "Partitioning" |
| Module-level tenant state | Explicitly unsafe — can leak across tenants | Storage overview, "Tenant safety in remote storage" |
| Model dependency | None. No paid model package or model module. Core verification is explicitly checkable; ambiguous contractual interpretation requires human confirmation/remapping | Zero-cost deterministic architecture |
| Model configuration | Not applicable; no model name, API key, billing, or temperature configuration | Zero-cost deterministic architecture |

## Defects found and fixed

| # | Severity | Defect | Location | Status |
|---|---|---|---|---|
| D1 | **Critical** | Manifest declared legacy `permissions.storage: app`. The new `@forge/kvs` SDK would not be authorised. | `manifest.yml` | Fixed — `permissions.scopes: [storage:app]` |
| D2 | **Critical** | Used legacy `@forge/api` `storage` instead of `@forge/kvs`. Wrong API for the current platform; no transaction support. | `src/forge-storage-shim.ts` | Fixed — file deleted, replaced by `src/kvs/` |
| D3 | **Critical** | Module-level `let _store` cache held tenant data. Atlassian's tenant-isolation guidance names this exact pattern as a cross-tenant leak vector; Forge reuses runtimes across installations. | `src/storage.ts` | Fixed — file deleted; the store is constructed per invocation |
| D4 | **Critical** | A single logical action (verify evidence) mutated evidence + control + audit as **three separate writes**. A crash after write 2 leaves evidence marked VERIFIED while the control still says unverified. | `src/storage.ts` | Fixed — one transaction per action |
| D5 | **Critical** | Amendment comparison mutated N controls + M evidence + 1 impact + audit with no transaction and no chunking. Partial writes leave the contract half-amended. | `src/actions/version-actions.ts` | Fixed — one transaction |
| D6 | **High** | No concurrency control. Default last-write-wins means two concurrent evidence submissions or an amendment racing a verification can silently lose an update. | `src/storage.ts` | Fixed — lock + revision claim + pre-commit re-read |
| D7 | **High** | Audit log stored as one unbounded array in one key. Atlassian explicitly warns against unbounded entity growth; it breaches the 240 KiB value limit. | `src/storage.ts` | Fixed — one immutable key per audit entry |
| D8 | **Medium** | `save()` wrote two keys separately (store + audit). The two can diverge — audit says an action happened while the state it describes was never persisted. | `src/storage.ts` | Fixed — one transaction |
| D9 | **Medium** | Store round-tripped through `JSON.stringify` of `Map` objects. `Map` does not survive `JSON.stringify` — persisted state was silently empty on reload. | `src/storage.ts` | Fixed — explicit arrays |
| D10 | **Critical** | **Every key used a `/` separator** (`cordane/contract/…`). Forge's key regex does not permit `/`, so every single read and write would have been rejected at runtime. | `src/kvs/store.ts` | Fixed — `:` separators, validated on every write |
| D11 | **Critical** | The contract id embedded the version (`CONTRACT-northstar-v1`). Registering an amendment therefore created a *different contract* rather than a new version of the same one, so amendment comparison could never match the two. | `src/id.ts` | Fixed — contract id derives from counterparty + title only |
| D12 | **High** | The in-memory backend returned stored records **by reference**, so an in-place mutation corrupted "persisted" state without any write. Every atomicity test was blind to this. | `src/kvs/backend.ts` | Fixed — serialise on write, deserialise on read, exactly like the real KVS |
| D13 | **High** | `normalizeRiskLevel` lowercased its input and compared it against uppercase enum values, so **every** extracted control silently became `MEDIUM` risk. That defeated the high-risk human approval gate. | `src/actions/extract-actions.ts` | Fixed — case-insensitive normalisation |
| D14 | **Critical** | Unchanged clauses were pushed into `changedClauses` and treated as affected, which reset unrelated controls to `ACTIVE` and marked them affected. This is the exact over-invalidation the product promises not to do. | `src/actions/version-actions.ts` | Fixed — identical clauses are not changes |
| D15 | **Critical** | The UI seeded **fabricated demo contracts, controls, evidence and amendment impacts** whenever the backend failed. A broken installation looked like a working one showing fake compliance. | `frontend/src/App.tsx` | Fixed — the demo fallback is deleted; failures render an honest error |
| D16 | **High** | The Jira service called `/search` without sending the JQL, so duplicate detection always returned "no existing issue" and every run created a new issue. | `src/jira.ts` | Fixed — JQL is sent as a query parameter |
| D17 | **Critical** | `ForgeJira` used `api.request`, which **does not exist** in `@forge/api`. `buildJira()` tested `forgeApi.api.request`, found it falsy, and **silently returned `MemoryJira`**. On a real installation remediation issues would never reach Jira, no error would be raised, and reports would say "created". A test building a `DONE` Jira issue would pass on fabricated data. | `src/jira.ts`, `src/resolvers.ts` | Fixed — `ForgeJira` uses `@forge/api` `requestJira(route…)` + `asApp()`; `buildJira()` returns `ForgeJira`, never `MemoryJira`; failures throw; `createIssue` refuses to report success without a key. `MemoryJira` is only ever constructed explicitly in tests |
| D18 | **Critical** | **Manifest violated Atlassian's schema** (checked against `@forge/manifest` 13.9.1 / `@forge/cli` 16.0.0, not memory). Defects included: top-level `functions` instead of `modules.function`; handler `src/resolvers.x` instead of `resolvers.x`; function keys >23 chars; no `app` + `app.runtime.name`; `modules.X.function` instead of `modules.X.resolver.function`; `rovo:action` instead of `modules.action`; `input`/`output` instead of `actionVerb` + `inputs`; `rovo:mcp` `name/description` + inline `inputSchema` instead of `name` + action-key `tools`; `systemPrompt` instead of `prompt`; `actions` references to non-existent action keys; `permissions.api`/`fetch`/`asap` instead of `permissions.external.fetch`; `resources.bindings`; resource key >23; missing `icon`; wrong `permissions.storage`. **No app could be installed.** | `manifest.yml` | Fixed — schema-valid + cross-references verified; Custom UI registration added (`src/index.ts`, `@forge/resolver`); `frontend` `invoke` corrected (`@forge/bridge`, was `window.forgeBridge`); icon asset added. Live `forge lint` was not run: no authenticated Atlassian account; schema + reference checks were run against Atlassian's packaged validator |

## Manifest schema verification (this branch)

`node scripts/validate-manifest.js` is provided; equivalently
`@forge/manifest` `validate(false, manifestPath)` returns `success: true`.
Checks run offline against Atlassian's packaged schema + validators.
This is **not** the same as authenticated `forge lint`.

**Current status (verified):** authenticated `npx @forge/cli@latest lint` passed
("No issues found") and `forge deploy -e development` succeeded. Live Jira
installation, KVS emulator/live KVS, live Jira workflow/readback, Rovo/MCP
invocation, and production deployment remain **not verified**.

- schema shape and `additionalProperties` rejection,
- `modules.function` keys ≤23 chars; handler format `file.function`; handler
  file exists under `src/`; handler export exists in `src/resolvers.ts` /
  `src/index.ts`,
- every `modules.X.resolver.function` / `modules.X.function` reference
  resolves to `modules.function`,
- `modules.X.resource` / `icon: resource:…` references resolve,
- `modules.action` references from `rovo:agent` `actions` + `rovo:mcp`
  `tools` resolve; `actionVerb` values; `inputs` shape (max 10; `title`,
  `type`, `description`; type ∈ boolean|integer|number|string),
- `modules.action`, `rovo:agent` (`name` ≤30, `prompt`, `key`, `description`
  ≤255), `rovo:mcp` (`name` ≤30, `tools` keys, `key`),
- `permissions.scopes` names against Atlassian's packaged scope list
  (`storage:app`, `read:jira-work`, `write:jira-work`, `read:jira-user`),
- resource key ≤23; `frontend/dist` non-empty + `index.html`; icon file
  `frontend/dist/icon.svg` produced from `frontend/public/icon.svg`.

## Design after the audit

### Aggregate layout — the op count is constant

Records that change together are stored together, as one aggregate value per
contract:

| Key | Value |
|---|---|
| `cordane:contracts:index` | `Revisioned<ContractSummary[]>` |
| `cordane:contract:{id}` | the `Contract` record |
| `cordane:contract:{id}:revision` | `{ revision: N }` |
| `cordane:version:{id}` | the `ContractVersion` record |
| `cordane:version:{id}:clauses` | `Revisioned<Clause[]>` |
| `cordane:contract:{id}:controls` | `Revisioned<Control[]>` |
| `cordane:contract:{id}:evidence` | `Revisioned<Evidence[]>` |
| `cordane:contract:{id}:impacts` | `Revisioned<AmendmentImpact[]>` |
| `cordane:contract:{id}:decisions` | `Revisioned<DecisionRecord[]>` |
| `cordane:audit:{id}:{entryId}` | one immutable `AuditEntry` |
| `cordane:revision:{id}:{n}.claim` | a revision claim marker |
| `cordane:contract:{id}:lock` | the write lock |

Because controls, evidence, impacts and decisions live in four aggregates, a
mutation writes a **constant 4–5 keys** no matter how many records it
touches. An amendment that invalidates 200 pieces of evidence still writes
five keys, so the 25-operation transaction limit is never a constraint. This
is asserted by a test, not assumed.

The cost is the 240 KiB per-value limit: a contract's evidence aggregate holds
roughly 400 records before it would breach that. The limit is enforced
explicitly with a typed error rather than silently truncating.

### One transaction per logical action

Every logical action is a unit of work. `UnitOfWork.commit()` materialises the
staged aggregates and issues exactly one `kvs.transact()` with every write and
every delete. Either every record changes or none does.

### Concurrency — three layers, because Forge has no CAS

`kvs.transact()` accepts no `keyPolicy`, and `transact.check()` only works
with custom entities, so raw keys have no compare-and-swap. Concurrency is
handled by three cooperating mechanisms:

1. **An exclusive write lock.** `cordane:contract:{id}:lock` is written with
   `keyPolicy: FAIL_IF_EXISTS` and a 30-second TTL. A second writer cannot
   acquire it, so it backs off and retries. If the holder crashes, the TTL
   expires and the contract is not wedged. The lock is released only if the
   caller still owns it.
2. **A revision claim.** `cordane:revision:{id}:{n}.claim` is written with
   `FAIL_IF_EXISTS`, so two writers never receive the same revision number. A
   revision burned by a crashed writer is skipped forward, never blocked
   forever.
3. **A pre-commit re-read.** Immediately before the commit, the contract's
   committed revision is re-read with a strictly consistent `get`. If it
   moved, the write is **refused** with `REVISION_CONFLICT` rather than
   overwriting a concurrent change.

Immutable facts (evidence, impacts, decisions, audit entries) are keyed
uniquely and are never overwritten, so two concurrent submissions cannot
corrupt each other's records.

### Overflow beyond the transaction budget

A mutation that exceeds 25 operations or 4 MB is refused with
`StorageLimitError`. It is never silently split: splitting would reintroduce
exactly the torn state this audit exists to remove.

### Tenant isolation

The `StorageBackend` is constructed per invocation and passed explicitly.
Nothing tenant-bearing lives at module scope. Forge auto-namespaces storage
per installation, and the app never writes its own tenant prefix — so there is
no prefix to get wrong.

## The invariant now enforced

> **A committed mutation is applied in full or not at all, and no reader can
> observe a state that was never committed.**

Proven by `tests/atomicity.test.ts` against a backend that injects failures at
every possible write point, and by `tests/scenario.test.ts` against the full
register → extract → review → evidence → verify → amend → impact journey.

### What is NOT proven

- **Live Jira installation is not verified.** Authenticated `forge lint` passed
  and `forge deploy -e development` succeeded, but the app has not been
  confirmed installed/upgraded on a real Jira Cloud site, scope approval in
  Jira Admin is not verified, and no live Jira workflow/readback has been run.
- **Live KVS is not verified.** The KVS emulator (`forge storage local start`)
  and live KVS behaviour have not been verified for this pass.
- **Live Rovo/MCP/production are not verified.** No Rovo agent invocation,
  no Atlassian MCP invocation, no production deployment, no judge installation
  link, no demo video, no Devpost submission.
- The end-to-end journey is exercised against the in-memory backend, which
  models the documented KVS semantics. It is not exercised against a live
  KVS.
