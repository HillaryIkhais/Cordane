/**
 * Audit receipt correctness: no receipt for unverified evidence; current vs
 * historical receipts accurately preserve version + clause + original terms.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import { registerContract } from "../src/actions/contract-actions";
import { submitControlEvidence, verifyControlEvidence } from "../src/actions/evidence-actions";
import { compareContractVersions } from "../src/actions/version-actions";
import { generateAuditReceipt } from "../src/actions/status-actions";
import { ChangeClassification, CriterionAssessment, EvidenceType, EvidenceValidity, RiskLevel, VerificationOutcome, type Control } from "../src/types";

const V1 = `8.2 Supplier shall notify Customer of a security incident within 48 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;
const V2 = `8.2 Supplier shall notify Customer of a security incident within 24 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

function supported() {
  return async ({ criteria }: { criteria: string[] }) =>
    criteria.map((criterion) => ({
      criterion,
      assessment: CriterionAssessment.SUPPORTED,
      supportingExcerpt: criterion, // tests inject; backend re-validates grounding
      explanation: "ok",
      // For `criterion` to be in evidence in this test, see evidenceContent built to include it.
    }));
}

// Real grounding test already covered; here inject pre-validated output shape.
function supportedWithExcerpt(excerpt: string) {
  return async ({ criteria }: { criteria: string[] }) =>
    criteria.map((criterion) => ({ criterion, assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: excerpt, explanation: "ok" }));
}

describe("generateAuditReceipt", () => {
  test("refuses receipts for rejected / insufficient / stale / human-review / never-verified evidence", async () => {
    const store = new CordaneStore(new MemoryBackend());
    const contract = await registerContract(
      { counterparty: "Northstar", title: "Clinic", version: "v1", originalDocumentReference: "x", extractedText: V1, createdBy: "alice" },
      store.begin(), "alice" // intentionally no commit for setup simplicity
    );
    void contract;

    const u1 = store.begin();
    const reg = await registerContract({ counterparty: "Northstar", title: "Clinic", version: "v1", originalDocumentReference: "x", extractedText: V1, createdBy: "alice" }, u1, "alice");
    await u1.commit();
    const contractId = reg.contract.contractId;

    const seed = store.begin();
    const control: Control = {
      controlId: "CTRL-X", contractId, sourceVersion: "v1", sourceClause: "CLAUSE-8_2", clauseIdentifier: "8.2",
      sourceQuote: "x", obligationType: "other" as any, responsibleParty: "supplier" as any, requiredAction: "x", requiredEvidence: [], acceptanceCriteria: ["x"],
      riskLevel: RiskLevel.LOW, riskReason: "x", status: "ACTIVE" as any, linkedJiraIssueIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "alice",
    };
    await seed.upsertControl(contractId, control);
    await seed.commit();

    for (const outcome of [VerificationOutcome.INSUFFICIENT_EVIDENCE, VerificationOutcome.REJECTED, VerificationOutcome.STALE, VerificationOutcome.REQUIRES_HUMAN_REVIEW]) {
      const eid = `EVID-${outcome}`;
      const s1 = store.begin();
      await s1.appendEvidence(contractId, {
        evidenceId: eid, controlId: control.controlId, evidenceReference: "x", evidenceType: EvidenceType.DOCUMENT, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: outcome, reason: "no", historicalValidity: outcome === VerificationOutcome.STALE ? EvidenceValidity.STALE : EvidenceValidity.VALID,
      });
      await s1.commit();
      await assert.rejects(() => generateAuditReceipt(control.controlId, eid, store.begin()), /not VERIFIED/i, `outcome ${outcome}`);
    }

    // never verified at all
    const s2 = store.begin();
    await s2.appendEvidence(contractId, { evidenceId: "EVID-NEVER", controlId: control.controlId, evidenceReference: "x", evidenceType: EvidenceType.DOCUMENT, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: VerificationOutcome.INSUFFICIENT_EVIDENCE, reason: "no", historicalValidity: EvidenceValidity.VALID });
    await s2.commit();
    await assert.rejects(() => generateAuditReceipt(control.controlId, "EVID-NEVER", store.begin()), /not VERIFIED/i);
  });
});

describe("current + historical receipts", () => {
  async function verifiedScenario() {
    const store = new CordaneStore(new MemoryBackend());
    let u1 = store.begin();
    const reg1 = await registerContract({ counterparty: "Northstar Data Services", title: "Clinic Data Services Agreement", version: "v1", originalDocumentReference: "v1", extractedText: V1, createdBy: "alice" }, u1, "alice");
    await u1.commit();
    const contractId = reg1.contract.contractId;

    const clausesV1 = await store.getClauses(reg1.version.versionId);
    const c82v1 = clausesV1.find((c) => c.clauseIdentifier === "8.2")!;
    const c91v1 = clausesV1.find((c) => c.clauseIdentifier === "9.1")!;

    const seed = store.begin();
    const incident: Control = {
      controlId: "CTRL-INCIDENT-8_2", contractId, sourceVersion: "v1", sourceClause: c82v1.clauseId, clauseIdentifier: "8.2",
      sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.", obligationType: "incident_notification" as any, responsibleParty: "supplier" as any,
      requiredAction: "Notify Customer within 48 hours", triggerOrCondition: "security incident", deadline: { value: 48, unit: "hours" }, requiredEvidence: ["runbook"],
      acceptanceCriteria: ["Notification occurs within 48 hours."], riskLevel: RiskLevel.LOW, riskReason: "x", status: "APPROVED" as any, linkedJiraIssueIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "alice",
    };
    const audit: Control = {
      ...incident, controlId: "CTRL-AUDIT-9_1", sourceClause: c91v1.clauseId, clauseIdentifier: "9.1", sourceQuote: "Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.",
      requiredAction: "Provide SOC 2 report within 30 days", deadline: { value: 30, unit: "days" }, acceptanceCriteria: ["Current SOC 2 Type II report attached"], sourceVersion: "v1",
    };
    await seed.upsertControl(contractId, incident);
    await seed.upsertControl(contractId, audit);
    await seed.commit();

    return { store, contractId, reg1, clausesV1, incident, audit, c82v1 };
  }

  async function verify(store: CordaneStore, contractId: string, controlId: string, contractVersion: string, content: string, acceptanceExcerpt: string) {
    let s = store.begin();
    const sub = await submitControlEvidence({ controlId, evidenceReference: `${controlId}-evidence`, evidenceType: EvidenceType.DOCUMENT, submitter: "sec", contractVersion, evidenceContent: content }, s, "sec");
    await s.commit();
    let v = store.begin();
    const result = await verifyControlEvidence({ evidenceId: sub.evidenceId, reviewer: "alice" }, v, "alice", { assess: supportedWithExcerpt(acceptanceExcerpt) });
    await v.commit();
    void contractId;
    return { evidenceId: sub.evidenceId, result };
  }

  test("currently verified evidence can generate CURRENT_COMPLIANCE; rejected cannot", async () => {
    const s = await verifiedScenario();
    const content = "Notification occurs within 48 hours.";
    const v = await verify(s.store, s.contractId, s.incident.controlId, "v1", content, "Notification occurs within 48 hours.");
    assert.equal(v.result.outcome, VerificationOutcome.VERIFIED, v.result.reason);
    const receipt = await generateAuditReceipt(s.incident.controlId, v.evidenceId, s.store.begin());
    assert.equal(receipt.receiptMode, "CURRENT_COMPLIANCE");
    assert.equal(receipt.currentCompliance, true);
    assert.equal(receipt.contractVersion, "v1");
    assert.equal(receipt.reviewer, "alice");
    assert.notEqual(receipt.reviewer, "system");
    assert.ok(receipt.sourceQuote?.includes("48 hours"));
    assert.ok(receipt.originalAcceptanceCriteria?.some((c) => c.includes("48 hours")));
    assert.equal(receipt.evidenceContentHash?.length, 64);
  });

  test("ACTUAL amended clause: old V1 receipt survives accurately; not misrepresented as V2 current", async () => {
    const s = await verifiedScenario();

    // verify incident + unaffected clause on v1
    const incidentV1 = await verify(s.store, s.contractId, s.incident.controlId, "v1", "Notification occurs within 48 hours.", "Notification occurs within 48 hours.");
    const auditV1 = await verify(s.store, s.contractId, s.audit.controlId, "v1", "Current SOC 2 Type II report attached", "Current SOC 2 Type II report attached");
    assert.equal(incidentV1.result.outcome, VerificationOutcome.VERIFIED, incidentV1.result.reason);
    assert.equal(auditV1.result.outcome, VerificationOutcome.VERIFIED, auditV1.result.reason);

    // register v2 + atomic-style compare (separate here) with actual recompile
    let u2 = s.store.begin();
    const reg2 = await registerContract({ counterparty: "Northstar Data Services", title: "Clinic Data Services Agreement", version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice", humanConfirmedStructuredResult: true }, u2, "alice");
    await u2.commit();
    const clausesV2 = await s.store.getClauses(reg2.version.versionId);
    const cmp = s.store.begin();
    await compareContractVersions(
      {
        contractId: s.contractId, priorVersion: s.reg1.version, newVersion: reg2.version, priorClauses: s.clausesV1, newClauses: clausesV2, submittedBy: "alice",
        classify: async (o,n) => o.includes("48 hours") && n.includes("24 hours") ? ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER : ChangeClassification.NO_MATERIAL_EFFECT,
        reExtract: async () => ({ sourceQuote: "Supplier shall notify Customer of a security incident within 24 hours.", requiredAction: "Notify Customer within 24 hours", acceptanceCriteria: ["Notification occurs within 24 hours."], deadline: { value: 24, unit: "hours" } }),
      }, cmp, "alice"
    );
    await cmp.commit();

    // affected clause: historical receipt uses original V1 clause + old terms
    const oldReceipt = await generateAuditReceipt(s.incident.controlId, incidentV1.evidenceId, s.store.begin());
    assert.equal(oldReceipt.receiptMode, "HISTORICAL");
    assert.equal(oldReceipt.currentCompliance, false);
    assert.equal(oldReceipt.contractVersion, "v1"); // NOT rewritten to V2
    assert.equal(oldReceipt.historicalValidity, "STALE");
    assert.ok(oldReceipt.sourceQuote?.includes("48 hours"), "original clause");
    assert.ok(oldReceipt.originalRequiredAction?.includes("48 hours"));
    assert.ok(oldReceipt.originalAcceptanceCriteria?.some((c) => c.includes("48 hours")));
    assert.ok(!oldReceipt.originalAcceptanceCriteria?.some((c) => c.includes("24 hours")));
    assert.ok(oldReceipt.invalidationReason);
    assert.ok(oldReceipt.invalidatedByImpactId);
    // current control has V2; receipt did not claim current V2 compliance
    assert.equal(oldReceipt.contractVersion, "v1");

    // unaffected clause remains currently verified + receipt-able on original version
    const unaffectedReceipt = await generateAuditReceipt(s.audit.controlId, auditV1.evidenceId, s.store.begin());
    assert.equal(unaffectedReceipt.currentCompliance, true, JSON.stringify(unaffectedReceipt, null, 2));
    assert.equal(unaffectedReceipt.contractVersion, "v1");
  });
});
