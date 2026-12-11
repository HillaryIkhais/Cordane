/**
 * Zero-cost deterministic verification: adversarial production-logic tests.
 * Injected test doubles are not used; no live systems are claimed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import {
  registerContract,
  registerAmendment,
  classifyChange,
  submitControlEvidence,
  verifyControlEvidence,
  generateAuditReceipt,
} from "../src/actions";
import type { ScopeVerificationOutcome as ScopeOutcome } from "../src/types";
import {
  ControlStatus,
  EvidenceType,
  EvidenceValidity,
  ObligationType,
  ResponsibleParty,
  RiskLevel,
  VerificationOutcome,
  type Control,
} from "../src/types";

// Compile-time check that public type is exported.
const _scopeType: ScopeOutcome = "NEEDS_HUMAN_REVIEW";
void _scopeType;

const CRITERION = "Notification occurs within 24 hours of discovery.";

async function seed(opts: { scopeEvidenceContent?: string; evidenceScope?: "CONTROL_DESIGN" | "OPERATING_EFFECTIVENESS" | "UNSPECIFIED" } = {}) {
  void opts;
  return seedVerification("CONTROL_DESIGN", "Notification occurred within 24 hours of discovery.");
}

async function seedVerification(
  evidenceScope: "CONTROL_DESIGN" | "OPERATING_EFFECTIVENESS" | "UNSPECIFIED",
  evidenceContent: string,
  overrides: Partial<Control> = {}
) {
  const store = new CordaneStore(new MemoryBackend());
  const regUow = store.begin();
  const registered = await registerContract(
    {
      counterparty: "Northstar Data Services",
      title: "Clinic Data Services Agreement",
      version: "v1",
      originalDocumentReference: "clinic-v1.txt",
      extractedText: "8.2 Supplier shall notify Customer of a security incident within 24 hours.",
      createdBy: "alice",
    },
    regUow,
    "alice"
  );
  await regUow.commit();

  const contractId = registered.contract.contractId;
  const clauseId = `CLAUSE-${registered.version.versionId}-8_2`;
  const control: Control = {
    controlId: "CTRL-INCIDENT-8_2",
    contractId,
    sourceVersion: "v1",
    sourceClause: clauseId,
    clauseIdentifier: "8.2",
    sourceQuote: "Supplier shall notify Customer of a security incident within 24 hours.",
    obligationType: ObligationType.INCIDENT_NOTIFICATION,
    responsibleParty: ResponsibleParty.SUPPLIER,
    requiredAction: "Notify Customer within 24 hours",
    triggerOrCondition: "A security incident occurs",
    deadline: { value: 24, unit: "hours" },
    requiredEvidence: ["notification log"],
    acceptanceCriteria: [CRITERION],
    riskLevel: RiskLevel.LOW,
    riskReason: "Explicit test control",
    status: ControlStatus.APPROVED,
    linkedJiraIssueIds: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: "alice",
    ...overrides,
  };
  const seedUow = store.begin();
  await seedUow.upsertControl(contractId, control);
  await seedUow.commit();

  const submitUow = store.begin();
  const submitted = await submitControlEvidence(
    {
      controlId: control.controlId,
      evidenceReference: "actual-notification-log.txt",
      evidenceType: EvidenceType.DOCUMENT,
      submitter: "sec-ops",
      contractVersion: "v1",
      evidenceContent,
      contentType: "text/plain",
      evidenceScope,
      evidenceSource: "SEC incident record + notification log",
    },
    submitUow,
    "sec-ops"
  );
  await submitUow.commit();
  return { store, contractId, control, evidenceId: submitted.evidenceId };
}

async function verify(store: CordaneStore, evidenceId: string) {
  const uow = store.begin();
  const result = await verifyControlEvidence({ evidenceId, reviewer: "alice" }, uow, "alice");
  await uow.commit();
  return result;
}

test("48-hour → 24-hour production remapping: invalidate affected only; preserve unaffected + history", async () => {
  assert.equal(
    await classifyChange(
      "8.2 Supplier shall notify Customer of a security incident within 48 hours.",
      "8.2 Supplier shall notify Customer of a security incident within 24 hours."
    ),
    "CHANGES_DEADLINE_OR_TRIGGER"
  );

  const store = new CordaneStore(new MemoryBackend());
  const contract = { counterparty: "Northstar", title: "Clinic Data Services Agreement" };
  let u1 = store.begin();
  const r1 = await registerContract({ ...contract, version: "v1", originalDocumentReference: "v1", extractedText: `8.2 Supplier shall notify Customer of a security incident within 48 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`, createdBy: "alice" }, u1, "alice");
  await u1.commit();
  const contractId = r1.contract.contractId;
  const clauses1 = await store.getClauses(r1.version.versionId);
  const c82 = clauses1.find((c) => c.clauseIdentifier === "8.2")!;
  const c91 = clauses1.find((c) => c.clauseIdentifier === "9.1")!;

  const seedUow = store.begin();
  const incident: Control = {
    controlId: "CTRL-8_2", contractId, sourceVersion: "v1", sourceClause: c82.clauseId, clauseIdentifier: "8.2",
    sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.", obligationType: ObligationType.INCIDENT_NOTIFICATION,
    responsibleParty: ResponsibleParty.SUPPLIER, requiredAction: "Notify within 48 hours", deadline: { value: 48, unit: "hours" },
    requiredEvidence: ["notification log"], acceptanceCriteria: ["Notification occurs within 48 hours."], riskLevel: RiskLevel.HIGH,
    riskReason: "time-sensitive", status: ControlStatus.VERIFIED, linkedJiraIssueIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "alice",
  };
  const unaffected: Control = { ...incident, controlId: "CTRL-9_1", sourceClause: c91.clauseId, clauseIdentifier: "9.1", sourceVersion: "v1", sourceQuote: "Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.", requiredAction: "Provide SOC 2 report", acceptanceCriteria: ["Current SOC 2 Type II report attached"], riskLevel: RiskLevel.LOW, deadline: undefined };
  await seedUow.upsertControl(contractId, incident); await seedUow.upsertControl(contractId, unaffected);
  await seedUow.appendEvidence(contractId, { evidenceId: "EVID-INCIDENT", controlId: incident.controlId, evidenceReference: "v1-log", evidenceType: EvidenceType.DOCUMENT, submitter: "sec", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: VerificationOutcome.VERIFIED, reason: "v1 proof", historicalValidity: EvidenceValidity.VALID });
  await seedUow.appendEvidence(contractId, { evidenceId: "EVID-SOC2", controlId: unaffected.controlId, evidenceReference: "soc2", evidenceType: EvidenceType.DOCUMENT, submitter: "sec", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: VerificationOutcome.VERIFIED, reason: "unaffected proof", historicalValidity: EvidenceValidity.VALID });
  await seedUow.commit();

  const amendmentUow = store.begin();
  const result = await registerAmendment({ ...contract, version: "v2", originalDocumentReference: "v2", extractedText: `8.2 Supplier shall notify Customer of a security incident within 24 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`, createdBy: "alice", humanConfirmedStructuredResult: true }, amendmentUow, "alice");
  await amendmentUow.commit();

  const remapped = await store.begin().findControlAnywhere(incident.controlId);
  assert.equal(remapped?.deadline?.value, 24);
  assert.equal(remapped?.sourceVersion, "v2");
  assert.ok(remapped?.acceptanceCriteria.some((c) => c.includes("24 hours")));
  assert.ok(!remapped?.acceptanceCriteria.some((c) => c.includes("48 hours")));
  assert.equal(remapped?.recompilationState, "RECOMPILED");

  const evidence = await store.begin().listEvidenceByContract(contractId);
  assert.equal(evidence.find((e) => e.evidenceId === "EVID-INCIDENT")?.historicalValidity, EvidenceValidity.STALE);
  assert.equal(evidence.find((e) => e.evidenceId === "EVID-SOC2")?.historicalValidity, EvidenceValidity.VALID);
  assert.ok(result.impact.staleEvidence.includes("EVID-INCIDENT"));
  assert.ok(!result.impact.staleEvidence.includes("EVID-SOC2"));
  assert.ok(result.impact.evaluatedControls.some((e) => e.controlId === unaffected.controlId));
  assert.ok(result.impact.affectedControls.includes(incident.controlId));
  assert.ok(!result.impact.affectedControls.includes(unaffected.controlId));

  // Original V1 clause + verification history are retained.
  const v1Clauses = await store.getClauses(r1.version.versionId);
  assert.ok(v1Clauses.find((c) => c.clauseIdentifier === "8.2")?.originalText.includes("48 hours"));
  assert.ok(evidence.find((e) => e.evidenceId === "EVID-INCIDENT")?.invalidationReason);
});

test("no amendment can commit before explicitly human-confirmed structured result + classification", async () => {
  const store = new CordaneStore(new MemoryBackend());
  const contract = { counterparty: "Northstar", title: "Clinic Data Services Agreement" };
  let u1 = store.begin();
  const registered = await registerContract({ ...contract, version: "v1", originalDocumentReference: "v1", extractedText: "8.2 Supplier shall notify Customer within 48 hours.", createdBy: "alice" }, u1, "alice");
  await u1.commit();
  const contractId = registered.contract.contractId;

  let rejected = store.begin();
  await assert.rejects(
    () => registerContract({ ...contract, version: "v2", originalDocumentReference: "v2", extractedText: "8.2 Supplier shall notify Customer within 24 hours.", createdBy: "alice" }, rejected, "alice"),
    /humanConfirmedStructuredResult=true.*no change was committed/i
  );
  let current = await store.begin().getContract(contractId);
  assert.equal(current?.currentVersion, "v1");

  let rejectedAmendment = store.begin();
  await assert.rejects(
    () => registerAmendment({ ...contract, version: "v3", originalDocumentReference: "v3", extractedText: "8.2 Supplier shall notify Customer within 24 hours.", createdBy: "alice" }, rejectedAmendment, "alice"),
    /humanConfirmedStructuredResult=true.*no change was committed/i
  );
  current = await store.begin().getContract(contractId);
  assert.equal(current?.currentVersion, "v1");
});

test("procedure/runbook can establish CONTROL_DESIGN, not OPERATING_EFFECTIVENESS", async () => {
  const procedure = "Procedure/runbook. Vendor will notify clinic within 24 hours of discovery.";
  const design = await seedVerification("CONTROL_DESIGN", procedure);
  const designResult = await verify(design.store, design.evidenceId);
  assert.equal(designResult.outcome, VerificationOutcome.VERIFIED, designResult.reason);
  assert.equal(designResult.scopeOutcome, "DESIGN_ALIGNED" satisfies ScopeOutcome);
  assert.equal(designResult.operatingEffectivenessVerified, false);

  const operating = await seedVerification("OPERATING_EFFECTIVENESS", procedure);
  const operatingResult = await verify(operating.store, operating.evidenceId);
  assert.notEqual(operatingResult.outcome, VerificationOutcome.VERIFIED);
  assert.notEqual(operatingResult.scopeOutcome, "OPERATING_EVIDENCED");
});

test("timestamped incident/notification record meeting actual deadline proves OPERATING_EVIDENCE", async () => {
  const evidence = [
    "record_type: incident_notification_log",
    "actual event; notification sent",
    "discovery_at: 2026-12-01T00:00:00Z",
    "notification_at: 2026-12-01T12:00:00Z",
    "event_id: INC-1",
  ].join("\n");
  const { store, evidenceId } = await seedVerification("OPERATING_EFFECTIVENESS", evidence);
  const result = await verify(store, evidenceId);
  assert.equal(result.outcome, VerificationOutcome.VERIFIED, result.reason);
  assert.equal(result.scopeOutcome, "OPERATING_EVIDENCED" satisfies ScopeOutcome);
  assert.equal(result.operatingEffectivenessVerified, true);
});

test("timestamped operating record FAILING actual deadline is OPERATING_GAP, not verified", async () => {
  const evidence = [
    "record_type: incident_notification_log",
    "actual event; notification sent",
    "discovery_at: 2026-12-01T00:00:00Z",
    "notification_at: 2026-12-02T12:00:00Z", // 36 hours > 24
    "event_id: INC-2",
  ].join("\n");
  const { store, evidenceId } = await seedVerification("OPERATING_EFFECTIVENESS", evidence);
  const result = await verify(store, evidenceId);
  assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
  assert.equal(result.scopeOutcome, "OPERATING_GAP" satisfies ScopeOutcome);
  assert.match(result.reason, /36.*24|not met|not establish/i);
});

test("missing evidence fails closed as NOT_EVIDENCED", async () => {
  const { store, evidenceId } = await seedVerification("OPERATING_EFFECTIVENESS", "No relevant actual records; only background text.");
  const result = await verify(store, evidenceId);
  assert.notEqual(result.outcome, VerificationOutcome.VERIFIED);
  assert.equal(result.scopeOutcome, "NOT_EVIDENCED" satisfies ScopeOutcome);
});

test("contradictory evidence requires human review", async () => {
  const evidence = "Notification occurred within 24 hours. Conflicting log says notification occurred after 48 hours.";
  const { store, evidenceId } = await seedVerification("OPERATING_EFFECTIVENESS", evidence);
  const result = await verify(store, evidenceId);
  assert.equal(result.outcome, VerificationOutcome.REQUIRES_HUMAN_REVIEW, result.reason);
  assert.equal(result.scopeOutcome, "NEEDS_HUMAN_REVIEW" satisfies ScopeOutcome);
});

test("ambiguous evidence requires human review", async () => {
  const evidence = "Notification occurred within 24 hours, perhaps. Another reading is unclear.";
  const { store, evidenceId } = await seedVerification("CONTROL_DESIGN", evidence);
  const result = await verify(store, evidenceId);
  assert.equal(result.outcome, VerificationOutcome.REQUIRES_HUMAN_REVIEW, result.reason);
  assert.equal(result.scopeOutcome, "NEEDS_HUMAN_REVIEW" satisfies ScopeOutcome);
});

test("numeric threshold, date, required-field checks are explicitly checked when applicable", async () => {
  // These test the production verifier against structured evidence, not a
  // model's claim. Each uses a separately mapped acceptance criterion.
  const cases = [
    { criterion: "NUMERIC_THRESHOLD: uptime >= 99.9", evidence: "uptime: 99.95", ok: true },
    { criterion: "NUMERIC_THRESHOLD: open_incidents < 3", evidence: "open_incidents: 4", ok: false },
    { criterion: "DATE: report_date on or before 2026-12-01", evidence: "report_date: 2026-12-02", ok: false },
    { criterion: "REQUIRED_FIELD: event_id", evidence: "event_id: INC-1", ok: true },
    { criterion: "REQUIRED_FIELD: event_id", evidence: "event_name: INC-1", ok: false },
  ];
  for (const c of cases) {
    const { store, evidenceId } = await seedVerification("UNSPECIFIED", c.evidence, { acceptanceCriteria: [c.criterion] });
    const result = await verify(store, evidenceId);
    assert.equal(result.outcome === VerificationOutcome.VERIFIED, c.ok, `${c.criterion}: ${result.reason}`);
  }
});

test("receipt preserves scope, verbatim provenance, current version, criterion checks, content hash", async () => {
  const content = "Procedure/runbook. Vendor will notify clinic within 24 hours of discovery.";
  const { store, contractId, control, evidenceId } = await seedVerification("CONTROL_DESIGN", content);
  const verified = await verify(store, evidenceId);
  assert.equal(verified.outcome, VerificationOutcome.VERIFIED, verified.reason);

  const receipt = await generateAuditReceipt(control.controlId, evidenceId, store.begin());
  assert.equal(receipt.scopeOutcome, "DESIGN_ALIGNED" satisfies ScopeOutcome);
  assert.equal(receipt.operatingEffectivenessVerified, false);
  assert.equal(receipt.evidenceScope, "CONTROL_DESIGN");
  assert.equal(receipt.contractVersion, "v1");
  assert.equal(receipt.sourceClause, control.clauseIdentifier);
  assert.equal(receipt.clauseIdentifier, control.clauseIdentifier);
  assert.equal(receipt.evidenceProvenance?.sourceClause, control.sourceClause);
  assert.equal(receipt.originalAcceptanceCriteria?.[0], CRITERION);
  assert.ok(receipt.criterionAssessments?.every((c) => c.assessment === "SUPPORTED"));
  for (const c of receipt.criterionAssessments ?? []) {
    assert.ok(c.supportingExcerpt);
    assert.ok(content.includes(c.supportingExcerpt!));
  }
  assert.ok(receipt.evidenceContentHash);
  assert.equal(receipt.evidenceProvenance?.contentHash, receipt.evidenceContentHash);
  assert.equal(receipt.evidenceProvenance?.evidenceReference, "actual-notification-log.txt");
  assert.equal(receipt.evidenceProvenance?.evidenceSource, "SEC incident record + notification log");
  assert.equal(receipt.evidenceProvenance?.submitter, "sec-ops");
  assert.equal(receipt.evidenceProvenance?.evidenceType, EvidenceType.DOCUMENT);
  assert.equal(receipt.evidenceProvenance?.contractVersion, "v1");
  assert.ok(receipt.reviewer);
  assert.ok(receipt.verificationTimestamp);
  void contractId;
});

// Keep `seed` referenced for type-checked backwards-compatible test fixture.
void seed;
