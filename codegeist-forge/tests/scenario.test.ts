/**
 * Cordane — Contract Control
 * End-to-end scenario tests.
 *
 * These exercise the FULL journey through the shared action layer:
 *
 *   register -> extract -> review -> evidence -> verify -> amend -> impact
 *
 * The scenario that matters most is the amendment: a contract's deadline
 * changes from 48 hours to 24 hours in clause 8.2, while clause 9.1 is
 * untouched. The amendment must invalidate the proof for 8.2 and leave the
 * proof for 9.1 completely alone.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore, KEYS } from "../src/kvs/store";
import {
  registerContract,
  extractControls,
  reviewControls,
  compareContractVersions,
  getAmendmentImpact,
  createRemediationIssue,
  submitControlEvidence,
  verifyControlEvidence,
  generateAuditReceipt,
  getControlStatus,
  type ObligationProposal,
} from "../src/actions";
import { MemoryJira } from "../src/jira";
import {
  ChangeClassification,
  ControlStatus,
  CriterionAssessment,
  EvidenceValidity,
  EvidenceType,
  RiskLevel,
  VerificationOutcome,
  type Clause,
  type ContractVersion,
  type Control,
  type Evidence,
} from "../src/types";

/* ------------------------------------------------------------------ */
/* Fixture                                                            */
/* ------------------------------------------------------------------ */

const CONTRACT_V1 = `1. DEFINITIONS AND INTERPRETATION
1.1 "Agreement" means this Master Services Agreement.

8. SECURITY INCIDENT NOTIFICATION
8.1 Supplier shall maintain an incident response procedure.
8.2 Supplier shall notify Customer of a security incident within 48 hours.

9. ANNUAL AUDIT
9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

const CONTRACT_V2 = `1. DEFINITIONS AND INTERPRETATION
1.1 "Agreement" means this Master Services Agreement.

8. SECURITY INCIDENT NOTIFICATION
8.1 Supplier shall maintain an incident response procedure.
8.2 Supplier shall notify Customer of a security incident within 24 hours.

9. ANNUAL AUDIT
9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

const COUNTERPARTY = "Northstar";
const TITLE = "Master Services Agreement";
const CONTRACT_ID = "CONTRACT-northstar-master-services-agreement";

/**
 * A deterministic stand-in for the model. It proposes exactly one obligation
 * per clause, each quoting the clause verbatim — the same shape a working
 * model produces — so the tests exercise the real validation path.
 */
function deterministicProposer(
  proposals: ObligationProposal[]
): (clauses: Clause[], version: ContractVersion) => Promise<{
  ok: true;
  obligations: ObligationProposal[];
}> {
  return async () => ({ ok: true, obligations: proposals });
}

/** Classify the 48h -> 24h deadline change as a deadline change. */
async function classifyDeadlineChange(oldText: string, newText: string) {
  if (oldText.includes("48 hours") && newText.includes("24 hours")) {
    return ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER;
  }
  if (oldText === newText) return ChangeClassification.NO_MATERIAL_EFFECT;
  return ChangeClassification.MODIFIES_REQUIREMENT;
}

/** Deterministic criterion assessor: each criterion is supported verbatim. */
function supportedAssessor() {
  return async ({ criteria }: { criteria: string[] }) =>
    criteria.map((criterion) => ({
      criterion,
      assessment: CriterionAssessment.SUPPORTED,
      supportingExcerpt: criterion,
      explanation: "The evidence contains support for this criterion.",
    }));
}

interface Scenario {
  backend: MemoryBackend;
  store: CordaneStore;
  versionV1: ContractVersion;
  versionV2: ContractVersion;
  controls: Control[];
}

async function buildScenario(): Promise<Scenario> {
  const backend = new MemoryBackend();
  const store = new CordaneStore(backend);

  /* ---- register v1 ---- */
  const registerUow = store.begin();
  const registered = await registerContract(
    {
      counterparty: COUNTERPARTY,
      title: TITLE,
      version: "v1",
      originalDocumentReference: "file://northstar-msa-v1.pdf",
      extractedText: CONTRACT_V1,
      createdBy: "alice",
    },
    registerUow,
    "alice"
  );
  await registerUow.commit();

  assert.equal(registered.contract.contractId, CONTRACT_ID);
  assert.equal(registered.version.extractionState, "COMPLETED");
  assert.ok(registered.version.clauseIdentifiers?.includes("8.2"));
  assert.ok(registered.version.clauseIdentifiers?.includes("9.1"));

  /* ---- extract controls from v1 ---- */
  const clausesV1 = await store.getClauses(registered.version.versionId);
  const clause82 = clausesV1.find((c) => c.clauseIdentifier === "8.2")!;
  const clause91 = clausesV1.find((c) => c.clauseIdentifier === "9.1")!;

  const extractUow = store.begin();
  const extraction = await extractControls(
    registered.version,
    clausesV1,
    extractUow,
    "alice",
    {
      propose: deterministicProposer([
        {
          sourceClauseId: clause82.clauseId,
          obligationType: "incident_notification",
          responsibleParty: "supplier",
          requiredAction: "Notify Customer of a security incident",
          deadline: { value: 48, unit: "hours" },
          requiredEvidence: ["incident_response_runbook"],
          acceptanceCriteria: ["Notification window is no greater than 48 hours"],
          riskLevel: "HIGH",
          riskReason: "Late notification increases exposure.",
          recommendedOwner: "sec-ops",
          confidence: 0.95,
          sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.",
        },
        {
          sourceClauseId: clause91.clauseId,
          obligationType: "audit",
          responsibleParty: "supplier",
          requiredAction: "Provide the current SOC 2 Type II report",
          deadline: { value: 30, unit: "days" },
          requiredEvidence: ["soc2_report"],
          acceptanceCriteria: ["Current SOC 2 Type II report attached"],
          riskLevel: "LOW",
          riskReason: "Audit evidence is routinely available.",
          recommendedOwner: "compliance",
          confidence: 0.92,
          sourceQuote:
            "Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.",
        },
      ]),
    }
  );
  await extractUow.commit();

  assert.equal(extraction.controls.length, 2, "both grounded obligations become controls");

  const incidentControl = extraction.controls.find((c) => c.clauseIdentifier === "8.2")!;
  const auditControl = extraction.controls.find((c) => c.clauseIdentifier === "9.1")!;

  /* ---- review both controls ---- */
  const reviewUow = store.begin();
  await reviewControls(
    {
      controlId: incidentControl.controlId,
      specialistFindings: [
        {
          specialist: "LEGAL",
          claim: "The notification obligation is binding.",
          sourceReference: clause82.clauseId,
          proposedAction: "Approve control",
          unresolvedQuestions: [],
          confidence: "HIGH",
        },
      ],
      reviewer: "alice",
    },
    reviewUow,
    "alice"
  );
  await reviewControls(
    {
      controlId: auditControl.controlId,
      specialistFindings: [
        {
          specialist: "OPERATIONS",
          claim: "The report is produced each year.",
          sourceReference: clause91.clauseId,
          proposedAction: "Approve control",
          unresolvedQuestions: [],
          confidence: "HIGH",
        },
      ],
      reviewer: "alice",
    },
    reviewUow,
    "alice"
  );
  await reviewUow.commit();

  /* ---- submit and verify evidence for both ---- */
  const evidenceUow = store.begin();
  const incidentSubmission = await submitControlEvidence(
    {
      controlId: incidentControl.controlId,
      evidenceReference: "SEC-014 attachment: runbook.pdf",
      evidenceType: EvidenceType.ISSUE_ATTACHMENT,
      submitter: "sec-ops",
      contractVersion: "v1",
      evidenceContent: incidentControl.acceptanceCriteria.join("\n"),
      contentType: "text/plain",
    },
    evidenceUow,
    "sec-ops"
  );
  const auditSubmission = await submitControlEvidence(
    {
      controlId: auditControl.controlId,
      evidenceReference: "CONF-77 page: SOC2.md",
      evidenceType: EvidenceType.CONFLUENCE_PAGE,
      submitter: "compliance",
      contractVersion: "v1",
      evidenceContent: auditControl.acceptanceCriteria.join("\n"),
      contentType: "text/markdown",
    },
    evidenceUow,
    "compliance"
  );
  await evidenceUow.commit();

  // The incident control is HIGH risk, so automated verification must refuse
  // and demand a human. The audit control is LOW risk, so it verifies.
  const verifyUow = store.begin();
  const incidentVerify = await verifyControlEvidence(
    { evidenceId: incidentSubmission.evidenceId, reviewer: "alice" },
    verifyUow,
    "alice",
    { assess: supportedAssessor() }
  );
  const auditVerify = await verifyControlEvidence(
    { evidenceId: auditSubmission.evidenceId, reviewer: "alice" },
    verifyUow,
    "alice",
    { assess: supportedAssessor() }
  );
  await verifyUow.commit();

  assert.equal(
    incidentVerify.outcome,
    VerificationOutcome.REQUIRES_HUMAN_REVIEW,
    "a HIGH-risk control must not auto-verify"
  );
  assert.equal(auditVerify.outcome, VerificationOutcome.VERIFIED);

  /* ---- create the Jira remediation work and link it ---- */
  const jira = new MemoryJira();
  const remediationUow = store.begin();
  await createRemediationIssue(
    {
      controlId: incidentControl.controlId,
      projectKey: "SEC",
      issueType: "Task",
    },
    remediationUow,
    jira,
    "alice"
  );
  await remediationUow.commit();

  /* ---- register v2 (the amendment) ---- */
  const registerUow2 = store.begin();
  const registeredV2 = await registerContract(
    {
      counterparty: COUNTERPARTY,
      title: TITLE,
      version: "v2",
      originalDocumentReference: "file://northstar-msa-v2.pdf",
      extractedText: CONTRACT_V2,
      createdBy: "alice",
      humanConfirmedStructuredResult: true,
    },
    registerUow2,
    "alice"
  );
  await registerUow2.commit();

  assert.equal(
    registeredV2.contract.contractId,
    CONTRACT_ID,
    "a new version must belong to the SAME contract, not a new contract"
  );

  return {
    backend,
    store,
    versionV1: registered.version,
    versionV2: registeredV2.version,
    controls: extraction.controls,
  };
}

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

describe("end-to-end: amendment impact", () => {
  test("a deadline change invalidates only the affected control's evidence", async () => {
    const scenario = await buildScenario();
    const { store } = scenario;

    const clausesV1 = await store.getClauses(scenario.versionV1.versionId);
    const clausesV2 = await store.getClauses(scenario.versionV2.versionId);

    const compareUow = store.begin();
    const comparison = await compareContractVersions(
      {
        contractId: CONTRACT_ID,
        priorVersion: scenario.versionV1,
        newVersion: scenario.versionV2,
        priorClauses: clausesV1,
        newClauses: clausesV2,
        submittedBy: "alice",
        classify: classifyDeadlineChange,
      },
      compareUow,
      "alice"
    );
    await compareUow.commit();

    const impact = comparison.impact;
    const incidentControl = scenario.controls.find((c) => c.clauseIdentifier === "8.2")!;
    const auditControl = scenario.controls.find((c) => c.clauseIdentifier === "9.1")!;

    /* ---- the affected control ---- */
    assert.ok(
      impact.affectedControls.includes(incidentControl.controlId),
      "the control whose clause changed is affected"
    );
    assert.ok(
      !impact.affectedControls.includes(auditControl.controlId),
      "the control whose clause did NOT change must not be affected"
    );

    /* ---- the unaffected control is explicitly explained ---- */
    const evaluated = impact.evaluatedControls.find((e) => e.controlId === auditControl.controlId);
    assert.ok(evaluated, "the untouched control must be recorded as evaluated");
    assert.match(
      evaluated!.reason,
      /not changed/i,
      "the explanation must say why the control was left alone"
    );

    /* ---- the affected evidence is stale, with a reason ---- */
    assert.equal(impact.staleEvidence.length, 1, "exactly one piece of evidence becomes stale");

    const allEvidence = await store.listEvidence(CONTRACT_ID);
    const incidentEvidence = allEvidence.find((e) => e.controlId === incidentControl.controlId)!;
    const auditEvidence = allEvidence.find((e) => e.controlId === auditControl.controlId)!;

    assert.equal(incidentEvidence.historicalValidity, EvidenceValidity.STALE);
    assert.ok(incidentEvidence.invalidationReason, "stale evidence must carry a reason");
    assert.match(incidentEvidence.invalidationReason!, /deadline/i);
    assert.equal(incidentEvidence.invalidatedByImpactId, impact.impactId);

    assert.equal(
      auditEvidence.historicalValidity,
      EvidenceValidity.VALID,
      "evidence on an UNCHANGED clause must remain valid"
    );
    assert.equal(
      auditEvidence.verificationOutcome,
      VerificationOutcome.VERIFIED,
      "the unrelated verification result must not change"
    );
    assert.equal(auditEvidence.invalidationReason, undefined);

    /* ---- the control statuses reflect exactly that ---- */
    const controlsAfter = await store.listControls(CONTRACT_ID);
    const incidentAfter = controlsAfter.find((c) => c.controlId === incidentControl.controlId)!;
    const auditAfter = controlsAfter.find((c) => c.controlId === auditControl.controlId)!;

    assert.equal(incidentAfter.status, ControlStatus.CHANGE_REVIEW_REQUIRED);
    assert.equal(
      auditAfter.status,
      ControlStatus.VERIFIED,
      "an unaffected control keeps its VERIFIED status"
    );

    /* ---- remediation is requested only for the affected control ---- */
    assert.deepEqual(impact.requiredRemediation, [incidentControl.controlId]);
    assert.equal(impact.humanDecisionRequired, true);

    /* ---- the previous definition is preserved for the audit trail ---- */
    assert.ok(impact.previousControlDefinitions?.[incidentControl.controlId]);
    assert.equal(
      impact.previousControlDefinitions![incidentControl.controlId].status,
      ControlStatus.APPROVED,
      "the pre-amendment status is preserved"
    );
  });

  test("the old audit receipt survives the amendment", async () => {
    const scenario = await buildScenario();
    const { store } = scenario;

    const clausesV1 = await store.getClauses(scenario.versionV1.versionId);
    const clausesV2 = await store.getClauses(scenario.versionV2.versionId);

    const compareUow = store.begin();
    const comparison = await compareContractVersions(
      {
        contractId: CONTRACT_ID,
        priorVersion: scenario.versionV1,
        newVersion: scenario.versionV2,
        priorClauses: clausesV1,
        newClauses: clausesV2,
        submittedBy: "alice",
        classify: classifyDeadlineChange,
      },
      compareUow,
      "alice"
    );
    await compareUow.commit();

    const auditControl = scenario.controls.find((c) => c.clauseIdentifier === "9.1")!;
    const auditEvidence = (await store.listEvidence(CONTRACT_ID)).find(
      (e) => e.controlId === auditControl.controlId
    )!;

    // A receipt issued against the old version is still derivable afterwards.
    const receiptUow = store.begin();
    const receipt = await generateAuditReceipt(auditControl.controlId, auditEvidence.evidenceId, receiptUow);
    assert.equal(receipt.contractId, CONTRACT_ID);
    assert.equal(receipt.verificationOutcome, VerificationOutcome.VERIFIED);
    assert.ok(receipt.reason.length > 0, "every verdict carries a human-readable reason");

    /* ---- the impact view is readable and complete ---- */
    const impactUow = store.begin();
    const view = await getAmendmentImpact(comparison.impact.impactId, impactUow, {
      getIssue: async () => null,
    });
    assert.equal(view.impact.impactId, comparison.impact.impactId);
    assert.equal(view.staleEvidence.length, 1);
    assert.ok(view.controls.length >= 1);
  });

  test("the old clause and version history is preserved", async () => {
    const scenario = await buildScenario();
    const { store } = scenario;

    const clausesV1 = await store.getClauses(scenario.versionV1.versionId);
    const clausesV2 = await store.getClauses(scenario.versionV2.versionId);

    assert.ok(clausesV1.length > 0, "v1 clauses are retained");
    assert.ok(clausesV2.length > 0, "v2 clauses are stored");
    assert.notEqual(scenario.versionV1.versionId, scenario.versionV2.versionId);

    const contract = await store.getContract(CONTRACT_ID);
    assert.equal(contract!.currentVersion, "v2");
    assert.ok(
      contract!.priorVersionReferences.includes(scenario.versionV1.versionId),
      "the previous version is linked, not overwritten"
    );

    const v1Text = clausesV1.find((c) => c.clauseIdentifier === "8.2")!.originalText;
    assert.match(v1Text, /48 hours/, "the v1 clause text is unchanged and still readable");
  });
});

describe("end-to-end: grounding", () => {
  test("an obligation whose quote is not in the document is rejected outright", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uow = store.begin();
    const registered = await registerContract(
      {
        counterparty: "Northstar",
        title: "Master Services Agreement",
        version: "v1",
        originalDocumentReference: "file://msa.pdf",
        extractedText: CONTRACT_V1,
        createdBy: "alice",
      },
      uow,
      "alice"
    );
    await uow.commit();

    const clauses = await store.getClauses(registered.version.versionId);
    const clause82 = clauses.find((c) => c.clauseIdentifier === "8.2")!;

    const extractUow = store.begin();
    const extraction = await extractControls(
      registered.version,
      clauses,
      extractUow,
      "alice",
      {
        propose: deterministicProposer([
          {
            sourceClauseId: clause82.clauseId,
            requiredAction: "Encrypt all data at rest using AES-256",
            acceptanceCriteria: ["Encryption is enabled"],
            confidence: 0.99,
            // This quote is NOT in the contract. A hallucinated obligation.
            sourceQuote: "Supplier shall encrypt all Customer Data at rest using AES-256.",
          },
        ]),
      }
    );
    await extractUow.commit();

    assert.equal(extraction.controls.length, 0, "an ungrounded obligation must not become a control");
    assert.ok(
      extraction.warnings.some((w) => /does not appear in the document/i.test(w)),
      "the rejection is explained"
    );

    const stored = await store.listControls(CONTRACT_ID);
    assert.equal(stored.length, 0, "nothing ungrounded is persisted");
  });

  test("a quote that is not verbatim is rejected even when it is nearly right", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uow = store.begin();
    const registered = await registerContract(
      {
        counterparty: "Northstar",
        title: "Master Services Agreement",
        version: "v1",
        originalDocumentReference: "file://msa.pdf",
        extractedText: CONTRACT_V1,
        createdBy: "alice",
      },
      uow,
      "alice"
    );
    await uow.commit();

    const clauses = await store.getClauses(registered.version.versionId);
    const clause82 = clauses.find((c) => c.clauseIdentifier === "8.2")!;

    const extractUow = store.begin();
    const extraction = await extractControls(
      registered.version,
      clauses,
      extractUow,
      "alice",
      {
        propose: deterministicProposer([
          {
            sourceClauseId: clause82.clauseId,
            requiredAction: "Notify Customer of a security incident",
            acceptanceCriteria: ["Notification window is no greater than 48 hours"],
            confidence: 0.99,
            // One word changed from the source: "48 hours" -> "48 hours of".
            sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours of discovery.",
          },
        ]),
      }
    );
    await extractUow.commit();

    assert.equal(extraction.controls.length, 0, "a near-miss quote is not verbatim, so it is rejected");
    assert.ok(extraction.warnings.some((w) => /does not appear in the document/i.test(w)));
  });
});

describe("end-to-end: verification cannot be bypassed", () => {
  test("a Jira issue marked DONE does not verify evidence", async () => {
    const scenario = await buildScenario();
    const { store } = scenario;

    const incidentControl = scenario.controls.find((c) => c.clauseIdentifier === "8.2")!;
    const evidence = (await store.listEvidence(CONTRACT_ID)).find(
      (e) => e.controlId === incidentControl.controlId
    )!;

    const statusUow = store.begin();
    const status = await getControlStatus(
      { controlId: incidentControl.controlId },
      statusUow,
      {
        // The Jira issue is DONE. That must not change the verdict.
        getIssue: async () => ({ key: "SEC-14", status: "Done" }),
      }
    );

    assert.ok(
      status.linkedJiraIssues.length > 0,
      "the remediation issue must be linked to the control"
    );
    assert.equal(status.linkedJiraIssues[0].status, "Done");
    assert.equal(
      status.verificationOutcome,
      VerificationOutcome.REQUIRES_HUMAN_REVIEW,
      "a DONE Jira issue does not make the evidence VERIFIED"
    );
    assert.notEqual(status.control.status, ControlStatus.VERIFIED);
  });

  test("evidence submitted against an obsolete version is stale, not verified", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    // Register the contract so it appears in the contract index — this is
    // how a real control and its evidence are reached.
    const registerUow = store.begin();
    const registered = await registerContract(
      {
        counterparty: "Northstar",
        title: "Master Services Agreement",
        version: "v2",
        originalDocumentReference: "file://msa-v2.pdf",
        extractedText: CONTRACT_V2,
        createdBy: "alice",
      },
      registerUow,
      "alice"
    );
    await registerUow.commit();

    const control: Control = {
      controlId: "CTRL-test-1",
      contractId: registered.contract.contractId,
      sourceVersion: "v2",
      sourceClause: "CLAUSE-8_2",
      clauseIdentifier: "8.2",
      sourceQuote: "Supplier shall notify Customer of a security incident within 24 hours.",
      obligationType: "incident_notification" as any,
      responsibleParty: "supplier" as any,
      requiredAction: "Notify Customer",
      requiredEvidence: ["runbook"],
      acceptanceCriteria: ["Notification window no greater than 24 hours"],
      riskLevel: RiskLevel.LOW,
      riskReason: "Low risk for the test.",
      status: ControlStatus.ACTIVE,
      linkedJiraIssueIds: [],
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
      createdBy: "alice",
    };

    const seed = store.begin();
    await seed.upsertControl(registered.contract.contractId, control);
    await seed.appendEvidence(registered.contract.contractId, {
      evidenceId: "EVID-old",
      controlId: control.controlId,
      evidenceReference: "old.pdf",
      evidenceType: EvidenceType.DOCUMENT,
      submitter: "sec-ops",
      submittedAt: "2026-06-01T00:00:00.000Z",
      contractVersion: "v1", // submitted against the OLD version
      verificationOutcome: VerificationOutcome.INSUFFICIENT_EVIDENCE,
      reason: "Submitted.",
      historicalValidity: EvidenceValidity.VALID,
    });
    await seed.commit();

    const verifyUow = store.begin();
    const result = await verifyControlEvidence(
      { evidenceId: "EVID-old", reviewer: "alice" },
      verifyUow,
      "alice"
    );
    await verifyUow.commit();

    assert.equal(result.outcome, VerificationOutcome.STALE);
    assert.match(result.reason, /version/i);
    assert.equal(result.controlStatus, ControlStatus.STALE);
  });
});

describe("end-to-end: transaction behaviour", () => {
  test("the whole amendment writes a constant number of keys", async () => {
    const scenario = await buildScenario();
    const { store, backend } = scenario;

    const clausesV1 = await store.getClauses(scenario.versionV1.versionId);
    const clausesV2 = await store.getClauses(scenario.versionV2.versionId);

    const writesBefore = backend.writes.length;
    const compareUow = store.begin();
    await compareContractVersions(
      {
        contractId: CONTRACT_ID,
        priorVersion: scenario.versionV1,
        newVersion: scenario.versionV2,
        priorClauses: clausesV1,
        newClauses: clausesV2,
        submittedBy: "alice",
        classify: classifyDeadlineChange,
      },
      compareUow,
      "alice"
    );
    await compareUow.commit();

    const keysWritten = backend.writes.slice(writesBefore).length;
    assert.ok(
      keysWritten <= 6,
      `an amendment must not scale with record count (wrote ${keysWritten} keys)`
    );
  });

  test("a failed amendment leaves the contract entirely at the prior version", async () => {
    const scenario = await buildScenario();
    const { store, backend } = scenario;

    const clausesV1 = await store.getClauses(scenario.versionV1.versionId);
    const clausesV2 = await store.getClauses(scenario.versionV2.versionId);

    const before = JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID)));
    const beforeEvidence = JSON.stringify(backend.peek(KEYS.evidence(CONTRACT_ID)));

    // Fail the write that lands in the middle of the amendment transaction.
    const writesBefore = backend.writes.length;
    backend.failAt = writesBefore + 2;

    const compareUow = store.begin();
    let threw = false;
    try {
      await compareContractVersions(
        {
          contractId: CONTRACT_ID,
          priorVersion: scenario.versionV1,
          newVersion: scenario.versionV2,
          priorClauses: clausesV1,
          newClauses: clausesV2,
          submittedBy: "alice",
          classify: classifyDeadlineChange,
        },
        compareUow,
        "alice"
      );
      await compareUow.commit();
    } catch {
      threw = true;
    }

    assert.ok(threw, "the failure must surface");
    assert.equal(
      JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID))),
      before,
      "control state is unchanged after a failed amendment"
    );
    assert.equal(
      JSON.stringify(backend.peek(KEYS.evidence(CONTRACT_ID))),
      beforeEvidence,
      "evidence state is unchanged after a failed amendment"
    );
    assert.equal(
      backend.peek<{ items: unknown[] }>(KEYS.impacts(CONTRACT_ID))?.items.length ?? 0,
      0,
      "no impact record is written by a failed amendment"
    );
  });
});
describe("review controls requires actual findings", () => {
  test("empty specialistFindings cannot approve a LOW-risk control", async () => {
    const scenario = await buildScenario();
    const control = scenario.controls.find((c) => c.riskLevel === "LOW") ?? scenario.controls[0];
    // reset status to a reviewable state
    let prep = scenario.store.begin();
    const ctrl = await prep.findControlAnywhere(control.controlId);
    if (ctrl) { ctrl.status = ControlStatus.REQUIRES_REVIEW; await prep.upsertControl(ctrl.contractId, ctrl); await prep.commit(); }

    const u = scenario.store.begin();
    const result = await reviewControls({ controlId: control.controlId, specialistFindings: [], reviewer: "alice", autoApproveLowRisk: true }, u, "alice");
    await u.commit();
    assert.equal(result.decisionRecord.adjudicationResult, VerificationOutcome.REQUIRES_HUMAN_REVIEW);
    assert.notEqual(result.decisionRecord.adjudicationReason.includes("No specialist findings"), false);
    const after = await scenario.store.begin().findControlAnywhere(control.controlId);
    assert.equal(after?.status, ControlStatus.REQUIRES_REVIEW);
  });
});

describe("Jira remediation identity", () => {
  test("a contractual team label is never sent as a Jira assignee account ID", async () => {
    const scenario = await buildScenario();
    const control = scenario.controls.find((c) => c.clauseIdentifier === "8.2")!;
    const memory = new MemoryJira();
    let captured: { assigneeAccountId?: string; description?: string } | undefined;
    const spyJira = {
      searchIssues: (jql: string, max?: number) => memory.searchIssues(jql, max),
      createIssue: async (input: any) => {
        captured = input;
        return memory.createIssue(input);
      },
      addComment: (key: string, body: string) => memory.addComment(key, body),
      addLink: (a: string, t: string, b: string) => memory.addLink(a, t, b),
      getIssue: (key: string) => memory.getIssue(key),
    };

    const u = scenario.store.begin();
    await createRemediationIssue(
      { controlId: control.controlId, projectKey: "SECOPS", issueType: "Task" },
      u,
      spyJira as any,
      "alice"
    );
    await u.commit();

    assert.ok(captured, "createIssue must have been called");
    assert.equal(
      captured!.assigneeAccountId,
      undefined,
      "'sec-ops' is a team label, not a Jira account ID; no assignee may be fabricated"
    );
    assert.match(
      captured!.description ?? "",
      /Internal owner \(team label, not a Jira account\): sec-ops/,
      "the owner must still be preserved in the issue description"
    );
  });
});

