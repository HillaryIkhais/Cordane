/**
 * P0 evidence verification tests.
 *
 * Cordane verifies what evidence CONTAINS, not merely that a reference is
 * non-empty. High/CRITICAL approval cannot be triggered by caller booleans;
 * it requires a recorded, authenticated human approval event.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import {
  registerContract,
  submitControlEvidence,
  verifyControlEvidence,
  approveControlVerification,
  type EvidenceAssessor,
} from "../src/actions";
import {
  CriterionAssessment,
  ControlStatus,
  EvidenceType,
  RiskLevel,
  VerificationOutcome,
  type Control,
} from "../src/types";

async function seed(opts: { riskLevel?: RiskLevel; acceptanceCriteria?: string[]; requiredAction?: string } = {}) {
  const store = new CordaneStore(new MemoryBackend());
  const registered = await registerContract(
    {
      counterparty: "Northstar Data Services",
      title: "Clinic Data Services Agreement",
      version: "v1",
      originalDocumentReference: "northstar-v1",
      extractedText: `8.2 The Supplier shall notify the Customer of any security incident affecting Customer Data within 24 hours of discovery.`,
      createdBy: "alice",
    },
    store.begin(),
    "alice"
  );
  // registerContract returns; commit helper:
  // We registered with a throwaway unit; redo properly.
  const uow0 = store.begin();
  // (registerContract staged into uow0 above; but we passed store.begin() inline.)
  // Simpler: re-register on a fresh unit.
  const uow1 = store.begin();
  const reg = await registerContract(
    {
      counterparty: "Northstar Data Services",
      title: "Clinic Data Services Agreement",
      version: "v1",
      originalDocumentReference: "northstar-v1",
      extractedText: `8.2 The Supplier shall notify the Customer of any security incident affecting Customer Data within 24 hours of discovery.`,
      createdBy: "alice",
    },
    uow1,
    "alice"
  );
  await uow1.commit();

  const contractId = reg.contract.contractId;
  const version = reg.version.version;

  const control: Control = {
    controlId: "CTRL-TEST-1",
    contractId,
    sourceVersion: version,
    sourceClause: `CLAUSE-${reg.version.versionId}-8_2`,
    clauseIdentifier: "8.2",
    sourceQuote: "The Supplier shall notify the Customer of any security incident affecting Customer Data within 24 hours of discovery.",
    obligationType: "incident_notification" as any,
    responsibleParty: "supplier" as any,
    requiredAction: opts.requiredAction ?? "Notify Customer within 24 hours of a security incident",
    triggerOrCondition: "A security incident affecting Customer Data occurs",
    acceptanceCriteria:
      opts.acceptanceCriteria ?? ["Notification to the Customer occurs within 24 hours of discovery."],
    requiredEvidence: ["incident_response_runbook"],
    riskLevel: opts.riskLevel ?? RiskLevel.LOW,
    riskReason: "Sensitive patient data; speed matters.",
    status: ControlStatus.APPROVED,
    linkedJiraIssueIds: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: "alice",
  };

  const seedUow = store.begin();
  await seedUow.upsertControl(contractId, control);
  await seedUow.commit();

  return { store, contractId, control, version };
}

async function submit(
  store: CordaneStore,
  controlId: string,
  contractVersion: string,
  opts: { evidenceContent?: string; evidenceReference?: string } = {}
) {
  const uow = store.begin();
  const sub = await submitControlEvidence(
    {
      controlId,
      evidenceReference: opts.evidenceReference ?? "runbook",
      evidenceType: EvidenceType.DOCUMENT,
      submitter: "sec-ops",
      contractVersion,
      ...(opts.evidenceContent !== undefined ? { evidenceContent: opts.evidenceContent } : {}),
      contentType: "text/plain",
    },
    uow,
    "sec-ops"
  );
  await uow.commit();
  return sub;
}

async function verify(store: CordaneStore, evidenceId: string, assess?: EvidenceAssessor, contractId?: string) {
  void contractId;
  const uow = store.begin();
  const result = await verifyControlEvidence(
    { evidenceId, reviewer: "alice" },
    uow,
    "alice",
    assess ? { assess } : {}
  );
  await uow.commit();
  return result;
}

function findEvidence(store: CordaneStore, contractId: string, evidenceId: string) {
  return store.begin().findEvidenceAnywhere(evidenceId).then((e) => {
    void contractId;
    return e;
  });
}

/** Checks the one thing this test needs from actual content. */
function hoursAssessor(requiredHours: number): EvidenceAssessor {
  return async ({ criteria, evidenceText }) =>
    criteria.map((criterion) => {
      const ok =
        evidenceText.toLowerCase().includes(`${requiredHours} hours`) ||
        evidenceText.toLowerCase().includes(`${requiredHours}-hour`) ||
        evidenceText.toLowerCase().includes(`${requiredHours} hour`);
      const excerptMatch = evidenceText.match(new RegExp(`[^.\\n]*${requiredHours}[ -]hours?[^.\\n]*`, "i"));
      return {
        criterion,
        assessment: ok ? CriterionAssessment.SUPPORTED : CriterionAssessment.NOT_SUPPORTED,
        supportingExcerpt: ok ? (excerptMatch?.[0].trim() ?? `${requiredHours} hours`) : undefined,
        explanation: ok
          ? `Evidence states ${requiredHours} hours.`
          : `Evidence does not state the required ${requiredHours} hours.`,
      };
    });
}

describe("content-aware evidence verification", () => {
  test("a non-empty evidence URL with no readable content cannot be VERIFIED", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceReference: "https://example.com/runbook" });
    const result = await verify(store, sub.evidenceId);
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    assert.equal(result.outcome, VerificationOutcome.INSUFFICIENT_EVIDENCE);
    assert.match(result.reason, /readable evidence content/i);
  });

  test("evidence that says 48 hours fails against a 24-hour requirement", async () => {
    const { store, control, version } = await seed({
      acceptanceCriteria: ["Notification to the Customer occurs within 24 hours of discovery."],
    });
    const sub = await submit(store, control.controlId, version, {
      evidenceContent: "Incident response runbook. The vendor will notify the clinic within 48 hours of discovery.",
    });
    const result = await verify(store, sub.evidenceId, hoursAssessor(24));
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    assert.match(result.reason, /48 hours|does not state/i);
  });

  test("evidence that says 24 hours passes the corresponding criterion when all other criteria are met", async () => {
    const { store, control, version } = await seed({
      acceptanceCriteria: ["Notification to the Customer occurs within 24 hours of discovery."],
    });
    const sub = await submit(store, control.controlId, version, {
      evidenceContent: "Incident response runbook. The vendor will notify the clinic within 24 hours of discovery.",
    });
    const result = await verify(store, sub.evidenceId, hoursAssessor(24));
    assert.equal(result.outcome, VerificationOutcome.VERIFIED, result.reason);
    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    const supported = evidence?.criterionAssessments?.find((c) => c.assessment === CriterionAssessment.SUPPORTED);
    assert.ok(supported?.supportingExcerpt, "a supported criterion carries a supporting excerpt");
    assert.ok(
      evidence?.evidenceContent?.includes(supported!.supportingExcerpt!.trim()) ||
        evidence?.evidenceContent?.toLowerCase().includes(supported!.supportingExcerpt!.trim().toLowerCase()),
      "supporting excerpt occurs in evidence"
    );
    assert.equal(evidence?.contentHash?.length, 64);
  });

  test("evidence with an unrelated quote cannot satisfy a criterion", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceContent: "The sky is blue." });
    const result = await verify(store, sub.evidenceId, async ({ criteria }) =>
      criteria.map((criterion) => ({
        criterion,
        assessment: CriterionAssessment.NOT_SUPPORTED,
        explanation: "Unrelated content.",
      }))
    );
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
  });

  test("a fabricated or ungrounded excerpt is rejected", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });
    const result = await verify(store, sub.evidenceId, async ({ criteria }) =>
      criteria.map((criterion) => ({
        criterion,
        assessment: CriterionAssessment.SUPPORTED,
        supportingExcerpt: "This sentence is not in the evidence at all.",
        explanation: "Invented.",
      }))
    );
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    assert.ok(evidence?.criterionAssessments?.some((c) => c.excerptRejected === true));
  });

  test("evidence from an old contract version is STALE", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });
    // Simulate contract + control advancing to v2.
    const uow = store.begin();
    const contract = await uow.getContract(control.contractId);
    contract!.currentVersion = "v2";
    contract!.currentVersionId = "v2-id";
    uow.setContract(contract!);
    const ctrl = await uow.findControlAnywhere(control.controlId);
    ctrl!.sourceVersion = "v2";
    await uow.upsertControl(control.contractId, ctrl!);
    await uow.commit();
    void version;

    const result = await verify(store, sub.evidenceId, hoursAssessor(24));
    assert.equal(result.outcome, VerificationOutcome.STALE);
    assert.match(result.reason, /version/i);
  });

  test("a missing criterion prevents verification", async () => {
    const { store, control, version } = await seed({
      acceptanceCriteria: ["Criterion one.", "Criterion two."],
    });
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Criterion one." });
    const result = await verify(store, sub.evidenceId, async () => [
      { criterion: "Criterion one.", assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: "Criterion one.", explanation: "ok" },
    ]);
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    const missing = evidence?.criterionAssessments?.find((c) => c.criterion === "Criterion two.");
    assert.equal(missing?.assessment, CriterionAssessment.NOT_ASSESSED);
  });

  test("an ambiguous criterion requires human review", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours, perhaps." });
    const result = await verify(store, sub.evidenceId, async ({ criteria }) =>
      criteria.map((criterion) => ({ criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: "Unclear." }))
    );
    assert.equal(result.outcome, VerificationOutcome.REQUIRES_HUMAN_REVIEW);
  });

  test("Verifier failure does not verify; it returns truthful unassessed criteria", async () => {
    const { store, control, version } = await seed();
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });
    const result = await verify(store, sub.evidenceId, async () => {
      throw new Error("verifier unavailable");
    });
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    assert.match(result.reason, /verifier unavailable|truthfully/i);
  });
});

describe("HIGH/CRITICAL human approval gate cannot be bypassed", () => {
  for (const risk of [RiskLevel.HIGH, RiskLevel.CRITICAL]) {
    test(`${risk}: caller boolean cannot force verification`, async () => {
      const { store, control, version } = await seed({ riskLevel: risk });
      const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });
      const uow = store.begin();
      const result = await verifyControlEvidence(
        { evidenceId: sub.evidenceId, reviewer: "alice", allowAutomatedHighRisk: true } as any,
        uow,
        "alice",
        { assess: async ({ criteria }) => supported(criteria, "Notification within 24 hours") }
      );
      await uow.commit();
      assert.equal(result.outcome, VerificationOutcome.REQUIRES_HUMAN_REVIEW, result.reason);
    });

    test(`${risk}: recorded authenticated human approval + supported evidence can verify`, async () => {
      const { store, control, version } = await seed({ riskLevel: risk });
      const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });

      // First verification assesses content; it stops at human approval.
      const first = await verify(store, sub.evidenceId, async ({ criteria }) => supported(criteria, "Notification within 24 hours"));
      assert.equal(first.outcome, VerificationOutcome.REQUIRES_HUMAN_REVIEW, first.reason);

      const approveUow = store.begin();
      await approveControlVerification({ evidenceId: sub.evidenceId }, approveUow, "alice");
      await approveUow.commit();

      const second = await verify(store, sub.evidenceId, async ({ criteria }) => supported(criteria, "Notification within 24 hours"));
      assert.equal(second.outcome, VerificationOutcome.VERIFIED, second.reason);
      const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
      assert.equal(evidence?.humanApproval?.approvedBy, "alice");
      assert.equal(evidence?.humanApproval?.decision, "APPROVED");
    });
  }

  test("human approval is recorded with authenticated actor, time, control, evidence, decision; not payload identity", async () => {
    const { store, control, version } = await seed({ riskLevel: RiskLevel.HIGH });
    const sub = await submit(store, control.controlId, version, { evidenceContent: "Notification within 24 hours." });
    const approveUow = store.begin();
    await approveControlVerification(
      { evidenceId: sub.evidenceId, approvedBy: "mallory", reviewer: "mallory", allowAutomatedHighRisk: true } as any,
      approveUow,
      "alice"
    );
    await approveUow.commit();

    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    assert.equal(evidence?.humanApproval?.approvedBy, "alice"); // server identity
    assert.notEqual(evidence?.humanApproval?.approvedBy, "mallory");
    assert.ok(evidence?.humanApproval?.approvedAt);
    assert.ok(evidence?.humanApproval?.evidenceContentHash);
    assert.ok(evidence?.humanApproval?.approvalScope);
    // audit
    const audit = await store.begin().listAudit(control.contractId);
    const approval = audit.find((a) => a.action === "approve_verification");
    assert.ok(approval);
    assert.equal(approval?.actor, "alice");
    assert.equal(approval?.details?.controlId, control.controlId);
    assert.equal(approval?.details?.evidenceContentHash, evidence?.humanApproval?.evidenceContentHash);
    assert.equal(approval?.details?.decision, "APPROVED");
  });

  test("approval fails closed without an authenticated human identity", async () => {
    const { store, control, version } = await seed({ riskLevel: RiskLevel.HIGH });
    const sub = await submit(store, control.controlId, version, { evidenceContent: "x" });
    const uow = store.begin();
    await assert.rejects(() => approveControlVerification({ evidenceId: sub.evidenceId }, uow, ""), /authenticated human identity/i);
  });
});

describe("Jira DONE is not contractual verification", () => {
  test("a Jira issue marked DONE cannot override an unsuccessful evidence assessment", async () => {
    const { store, control, version } = await seed();
    // link a Jira issue marked DONE
    const uow = store.begin();
    const ctrl = await uow.findControlAnywhere(control.controlId);
    ctrl!.linkedJiraIssueIds.push("SEC-1");
    await uow.upsertControl(control.contractId, ctrl!);
    await uow.commit();

    const sub = await submit(store, control.controlId, version, { evidenceReference: "SEC-1" }); // no evidence content
    const result = await verify(store, sub.evidenceId); // no assessor can fix absent content
    assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
    assert.equal(result.outcome, VerificationOutcome.INSUFFICIENT_EVIDENCE);
  });
});

function supported(criteria: string[], excerpt: string) {
  return criteria.map((criterion) => ({
    criterion,
    assessment: CriterionAssessment.SUPPORTED,
    supportingExcerpt: excerpt,
    explanation: "Supported.",
  }));
}

describe("submission size and fidelity", () => {
  test("oversized evidence content is rejected, never silently truncated", async () => {
    const { store, control, version } = await seed();
    const huge = "x".repeat(64 * 1024 + 1);
    await assert.rejects(() => submit(store, control.controlId, version, { evidenceContent: huge }), /never|truncated|over the/i);
    const evidence = await store.begin().listEvidenceByContract(control.contractId);
    assert.equal(evidence.length, 0, "rejected content was not partially stored");
  });

  test("stored evidence content is verbatim, with SHA-256 content hash", async () => {
    const { store, control, version } = await seed();
    const content = "Notification within 24 hours.\nSecond paragraph.\n";
    const sub = await submit(store, control.controlId, version, { evidenceContent: content });
    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    assert.equal(evidence?.evidenceContent, content);
    const { sha256Content } = await import("../src/actions/evidence-actions");
    assert.equal(evidence?.contentHash, sha256Content(content));
  });
});



describe("evidence scope separation", () => {
  test("CONTROL_DESIGN cannot imply OPERATING_EFFECTIVENESS; output scope is explicit", async () => {
    const { store, control, version } = await seed();
    const subUow = store.begin();
    const sub = await submitControlEvidence(
      { controlId: control.controlId, evidenceReference: "runbook", evidenceType: EvidenceType.DOCUMENT, submitter: "sec", contractVersion: version, evidenceContent: "Notification to the Customer occurs within 24 hours of discovery.", evidenceScope: "CONTROL_DESIGN" },
      subUow, "sec"
    );
    await subUow.commit();

    const vUow = store.begin();
    const result = await verifyControlEvidence(
      { evidenceId: sub.evidenceId, reviewer: "alice" },
      vUow, "alice",
      { assess: async ({ criteria }) => supported(criteria, "Notification to the Customer occurs within 24 hours of discovery.") }
    );
    await vUow.commit();

    if (result.outcome !== VerificationOutcome.VERIFIED) throw new Error(`setup verification failed: ${result.reason}`);
    assert.equal(result.evidenceScope, "CONTROL_DESIGN");
    assert.equal(result.operatingEffectivenessVerified, false);

    // Receipt scope is also explicit; current compliance doesn't imply
    // operating effectiveness.
    const receipt = await generateReceiptForScopeTest(store, control.controlId, sub.evidenceId);
    assert.equal(receipt?.evidenceScope, "CONTROL_DESIGN");
    assert.equal(receipt?.operatingEffectivenessVerified, false);
  });

  test("UNSPECIFIED remains unspecified rather than inferred", async () => {
    const { store, control, version } = await seed();
    const s = store.begin();
    const sub = await submitControlEvidence({ controlId: control.controlId, evidenceReference: "x", evidenceType: EvidenceType.DOCUMENT, submitter: "x", contractVersion: version, evidenceContent: "x" }, s, "x");
    await s.commit();
    const evidence = await findEvidence(store, control.contractId, sub.evidenceId);
    assert.equal(evidence?.evidenceScope, "UNSPECIFIED");
  });
});

async function generateReceiptForScopeTest(store: CordaneStore, controlId: string, evidenceId: string) {
  const { generateAuditReceipt } = await import("../src/actions/status-actions");
  return generateAuditReceipt(controlId, evidenceId, store.begin());
}
