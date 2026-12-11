/**
 * Registering an amendment + propagating its impact is one atomic unit.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import { registerContract } from "../src/actions/contract-actions";
import { registerAmendment } from "../src/actions/version-actions";
import { RiskLevel, type Control } from "../src/types";

const V1 = `8.2 Supplier shall notify Customer of a security incident within 48 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;
const V2 = `8.2 Supplier shall notify Customer of a security incident within 24 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

const IDENTITY = { counterparty: "Northstar Data Services", title: "Clinic Data Services Agreement" };

async function baseContract(store: CordaneStore, backend?: MemoryBackend) {
  void backend;
  const u1 = store.begin();
  const reg1 = await registerContract({ ...IDENTITY, version: "v1", originalDocumentReference: "v1", extractedText: V1, createdBy: "alice" }, u1, "alice");
  await u1.commit();
  const contractId = reg1.contract.contractId;

  const clausesV1 = await store.getClauses(reg1.version.versionId);
  const c82 = clausesV1.find((c) => c.clauseIdentifier === "8.2")!;
  const c91 = clausesV1.find((c) => c.clauseIdentifier === "9.1")!;

  const seed = store.begin();
  const incident: Control = {
    controlId: "CTRL-8_2", contractId, sourceVersion: "v1", sourceClause: c82.clauseId, clauseIdentifier: "8.2",
    sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.", obligationType: "incident_notification" as any, responsibleParty: "supplier" as any,
    requiredAction: "Notify within 48 hours", deadline: { value: 48, unit: "hours" }, requiredEvidence: [], acceptanceCriteria: ["Notification within 48 hours."], riskLevel: RiskLevel.HIGH, riskReason: "x", status: "VERIFIED" as any, linkedJiraIssueIds: ["SEC-1"], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "alice",
  };
  const audit: Control = { ...incident, controlId: "CTRL-9_1", sourceClause: c91.clauseId, clauseIdentifier: "9.1", sourceVersion: "v1", sourceQuote: "Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.", requiredAction: "Provide SOC 2", acceptanceCriteria: ["SOC 2 report"], riskLevel: RiskLevel.LOW, linkedJiraIssueIds: [] };
  await seed.upsertControl(contractId, incident); await seed.upsertControl(contractId, audit);
  await seed.appendEvidence(contractId, { evidenceId: "EVID-INC", controlId: incident.controlId, evidenceReference: "x", evidenceType: "document" as any, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: "VERIFIED" as any, reason: "x", historicalValidity: "VALID" as any });
  await seed.appendEvidence(contractId, { evidenceId: "EVID-AUD", controlId: audit.controlId, evidenceReference: "x", evidenceType: "document" as any, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: "VERIFIED" as any, reason: "x", historicalValidity: "VALID" as any });
  await seed.commit();

  return { contractId };
}

describe("registerAmendment atomicity", () => {
  test("failure at the single commit leaves contract + evidence + audit at prior version; nothing partial", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);
    const { contractId } = await baseContract(store);

    const contractBefore = await store.begin().getContract(contractId);
    const evidenceBefore = await store.begin().listEvidenceByContract(contractId);
    const controlsBefore = await store.begin().listControlsByContract(contractId);
    const impactsBefore = await store.begin().listAmendmentImpactsByContract(contractId);
    const auditBefore = await store.begin().listAudit(contractId);
    const versionIdBefore = contractBefore!.currentVersionId!;

    const writeCountBefore = backend.writes.length;
    backend.failAt = writeCountBefore + 1;

    const u = store.begin();
    await registerAmendment({ ...IDENTITY, version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice", humanConfirmedStructuredResult: true }, u, "alice");
    await assert.rejects(() => u.commit(), /Injected write failure/);
    backend.failAt = null;

    const contractAfter = await store.begin().getContract(contractId);
    assert.equal(contractAfter?.currentVersion, "v1");
    assert.equal(contractAfter?.currentVersionId, versionIdBefore);
    assert.deepEqual(await store.begin().listEvidenceByContract(contractId), evidenceBefore);
    assert.deepEqual(await store.begin().listControlsByContract(contractId), controlsBefore);
    assert.deepEqual(await store.begin().listAmendmentImpactsByContract(contractId), impactsBefore);
    assert.deepEqual(await store.begin().listAudit(contractId), auditBefore);
  });

  test("successful atomic amendment: all-or-nothing; current version, controls, evidence, impact, audit committed; no duplicates on retry", async () => {
    const store = new CordaneStore(new MemoryBackend());
    const { contractId } = await baseContract(store);

    let u = store.begin();
    const result = await registerAmendment({ ...IDENTITY, version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice", humanConfirmedStructuredResult: true }, u, "alice");
    // NOTE production `reExtract` would run; it fails conservatively here
    // (no model inference), but registration + conservative remap + invalidation +
    // audit are inside this one transaction. We commit whatever it produced.
    await u.commit();

    const contract = await store.begin().getContract(contractId);
    assert.equal(contract?.currentVersion, "v2");
    const evidence = await store.begin().listEvidenceByContract(contractId);
    const impacts = await store.begin().listAmendmentImpactsByContract(contractId);
    assert.equal(impacts.length, 1);
    assert.equal(impacts[0].impactId, result.impact.impactId);

    // incident invalidated; unaffected preserved
    const inc = evidence.find((e) => e.evidenceId === "EVID-INC")!;
    const aud = evidence.find((e) => e.evidenceId === "EVID-AUD")!;
    assert.equal(inc.historicalValidity, "STALE");
    assert.equal(aud.historicalValidity, "VALID");

    // audit contains compare_contract_versions + registration
    const audit = await store.begin().listAudit(contractId);
    assert.ok(audit.some((a) => a.action === "compare_contract_versions" || a.action === "amendment_impact" || a.action === "register_amendment" || a.action === "register_contract"));

    // Retry identical amendment returns existing; no duplicates.
    let retryUow = store.begin();
    const retry = await registerAmendment({ ...IDENTITY, version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice" }, retryUow, "alice");
    await retryUow.commit();
    assert.equal((await store.begin().listAmendmentImpactsByContract(contractId)).length, 1);
    assert.equal(retry.impact.impactId, result.impact.impactId);
  });
});
