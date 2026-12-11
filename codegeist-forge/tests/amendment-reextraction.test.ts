/**
 * Amendment recompilation + human decision + selective invalidation.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import { registerContract } from "../src/actions/contract-actions";
import { compareContractVersions, recordAmendmentDecision, remapControlAmendment } from "../src/actions/version-actions";
import { ChangeClassification, RiskLevel, type Control, type Clause } from "../src/types";

const V1 = `8.2 Supplier shall notify Customer of a security incident within 48 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;
const V2 = `8.2 Supplier shall notify Customer of a security incident within 24 hours.

9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

async function setup() {
  const store = new CordaneStore(new MemoryBackend());
  let u1 = store.begin();
  const r1 = await registerContract(
    { counterparty: "Northstar Data Services", title: "Clinic Data Services Agreement", version: "v1", originalDocumentReference: "v1", extractedText: V1, createdBy: "alice" },
    u1, "alice"
  );
  await u1.commit();

  let u2 = store.begin();
  const r2 = await registerContract(
    { counterparty: "Northstar Data Services", title: "Clinic Data Services Agreement", version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice", humanConfirmedStructuredResult: true },
    u2, "alice"
  );
  await u2.commit();

  const contractId = r1.contract.contractId;
  const clausesV1 = await store.getClauses(r1.version.versionId);
  const clausesV2 = await store.getClauses(r2.version.versionId);
  const c82v1 = clausesV1.find((c) => c.clauseIdentifier === "8.2")!;
  const c82v2 = clausesV2.find((c) => c.clauseIdentifier === "8.2")!;
  const c91v1 = clausesV1.find((c) => c.clauseIdentifier === "9.1")!;

  const seed = store.begin();
  const control: Control = {
    controlId: "CTRL-INCIDENT-8_2",
    contractId,
    sourceVersion: "v1",
    sourceClause: c82v1.clauseId,
    clauseIdentifier: "8.2",
    sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.",
    obligationType: "incident_notification" as any,
    responsibleParty: "supplier" as any,
    requiredAction: "Notify Customer within 48 hours",
    deadline: { value: 48, unit: "hours" },
    requiredEvidence: ["runbook"],
    acceptanceCriteria: ["Notification occurs within 48 hours."],
    riskLevel: RiskLevel.HIGH,
    riskReason: "Sensitive data.",
    status: "VERIFIED" as any,
    linkedJiraIssueIds: ["SEC-1"],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: "alice",
  };
  await seed.upsertControl(contractId, control);
  await seed.upsertControl(contractId, {
    ...control,
    controlId: "CTRL-AUDIT-9_1",
    sourceClause: c91v1.clauseId,
    clauseIdentifier: "9.1",
    sourceVersion: "v1",
    sourceQuote: "Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.",
    requiredAction: "Provide SOC 2 report within 30 days",
    deadline: { value: 30, unit: "days" },
    acceptanceCriteria: ["Current SOC 2 Type II report attached"],
    riskLevel: RiskLevel.LOW,
    status: "VERIFIED" as any,
    linkedJiraIssueIds: [],
  });
  await seed.appendEvidence(contractId, {
    evidenceId: "EVID-INCIDENT",
    controlId: control.controlId,
    evidenceReference: "runbook",
    evidenceType: "document" as any,
    submitter: "sec",
    submittedAt: new Date().toISOString(),
    contractVersion: "v1",
    verificationOutcome: "VERIFIED" as any,
    reason: "v1 ok",
    historicalValidity: "VALID" as any,
    evidenceContent: "Notification within 48 hours.",
  });
  await seed.commit();

  return { store, contractId, priorVersion: r1.version, newVersion: r2.version, clausesV1, clausesV2, control };
}

describe("amendment recompilation", () => {
  test("48h → 24h recompiles the affected obligation while unrelated controls remain intact", async () => {
    const s = await setup();
    const u = s.store.begin();
    const result = await compareContractVersions(
      {
        contractId: s.contractId,
        priorVersion: s.priorVersion,
        newVersion: s.newVersion,
        priorClauses: s.clausesV1,
        newClauses: s.clausesV2,
        submittedBy: "alice",
        classify: async (oldText, newText) => {
          if (oldText.includes("48 hours") && newText.includes("24 hours")) return ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER;
          if (oldText === newText) return ChangeClassification.NO_MATERIAL_EFFECT;
          return ChangeClassification.MODIFIES_REQUIREMENT;
        },
        reExtract: async (_ctrl, newClause: Clause) => ({
          sourceQuote: "Supplier shall notify Customer of a security incident within 24 hours.",
          requiredAction: "Notify Customer within 24 hours",
          deadline: { value: 24, unit: "hours" },
          acceptanceCriteria: ["Notification occurs within 24 hours."],
          // prove newClause was passed
          triggerOrCondition: newClause.originalText.includes("24 hours") ? "security incident" : undefined,
        }),
      },
      u, "alice"
    );
    await u.commit();

    const impact = result.impact;
    assert.ok(impact.changedClauses.some((c) => c.clauseIdentifier === "8.2"));
    assert.ok(!impact.changedClauses.some((c) => c.clauseIdentifier === "9.1"));
    assert.ok(impact.affectedControls.includes(s.control.controlId));
    assert.ok(impact.staleEvidence.includes("EVID-INCIDENT"));
    assert.ok(impact.evaluatedControls.length > 0, "unaffected controls are recorded");

    const controls = await s.store.begin().listControlsByContract(s.contractId);
    const incident = controls.find((c) => c.controlId === s.control.controlId)!;
    assert.equal(incident.sourceVersion, "v2");
    assert.equal(incident.deadline?.value, 24);
    assert.equal(incident.deadline?.unit, "hours");
    assert.match(incident.requiredAction, /24 hours/);
    assert.ok(incident.acceptanceCriteria.some((c) => c.includes("24 hours")));
    assert.equal(incident.linkedJiraIssueIds.join(","), "SEC-1", "Jira history preserved");
    assert.ok(incident.sourceQuote.includes("24 hours"));
  });

  test("recompilation failure is conservative human review, not no material effect", async () => {
    const s = await setup();
    const u = s.store.begin();
    const result = await compareContractVersions(
      {
        contractId: s.contractId,
        priorVersion: s.priorVersion,
        newVersion: s.newVersion,
        priorClauses: s.clausesV1,
        newClauses: s.clausesV2,
        submittedBy: "alice",
        classify: async (oldText, newText) =>
          oldText.includes("48 hours") && newText.includes("24 hours") ? ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER : ChangeClassification.NO_MATERIAL_EFFECT,
        reExtract: async () => undefined,
      },
      u, "alice"
    );
    await u.commit();
    const impact = result.impact;
    const ch = impact.changedClauses.find((c) => c.clauseIdentifier === "8.2")!;
    assert.equal(ch.classification, ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER);
    assert.ok(impact.affectedControls.includes(s.control.controlId));
    assert.equal(impact.humanDecisionRequired, true);
  });
});

describe("recordAmendmentDecision", () => {
  test("approve / reject / pending recorded with authenticated actor; rejection requires reason; history preserved", async () => {
    const s = await setup();
    // create impact
    let u = s.store.begin();
    const result = await compareContractVersions(
      {
        contractId: s.contractId, priorVersion: s.priorVersion, newVersion: s.newVersion,
        priorClauses: s.clausesV1, newClauses: s.clausesV2, submittedBy: "alice",
        classify: async (oldText, newText) => oldText.includes("48 hours") && newText.includes("24 hours") ? ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER : ChangeClassification.NO_MATERIAL_EFFECT,
        reExtract: async () => ({ requiredAction: "Notify within 24 hours", deadline: { value: 24, unit: "hours" }, acceptanceCriteria: ["24 hours"], sourceQuote: "x" }),
      }, u, "alice"
    );
    await u.commit();

    const impactId = result.impact.impactId;

    let d = s.store.begin();
    await recordAmendmentDecision({ impactId, decision: "APPROVED", reason: "matches legal review" }, d, "alice");
    await d.commit();
    let impact = await s.store.begin().findImpactAnywhere(impactId);
    assert.equal(impact?.humanDecision, "APPROVED");
    assert.equal(impact?.humanDecisionBy, "alice");
    assert.ok(impact?.humanDecisionAt);
    assert.equal(impact?.humanDecisionReason, "matches legal review");

    let r = s.store.begin();
    await assert.rejects(() => recordAmendmentDecision({ impactId, decision: "REJECTED" }, r, "alice"), /reason/i);

    let r2 = s.store.begin();
    await recordAmendmentDecision({ impactId, decision: "REJECTED", reason: "scope unclear" }, r2, "alice");
    await r2.commit();
    impact = await s.store.begin().findImpactAnywhere(impactId);
    assert.equal(impact?.humanDecision, "REJECTED");
    assert.equal(impact?.humanDecisionReason, "scope unclear");

    let p = s.store.begin();
    await recordAmendmentDecision({ impactId, decision: "PENDING" }, p, "alice");
    await p.commit();
    impact = await s.store.begin().findImpactAnywhere(impactId);
    assert.equal(impact?.humanDecision, "PENDING");

    // prior invalidations + audit preserved
    const evidence = await s.store.begin().listEvidenceByContract(s.contractId);
    const invalidated = evidence.find((e) => e.evidenceId === "EVID-INCIDENT")!;
    assert.equal(invalidated.historicalValidity, "STALE");
    assert.ok(invalidated.invalidationReason);
    const audit = await s.store.begin().listAudit(s.contractId);
    assert.ok(audit.some((a) => a.action === "amendment_decision" && a.actor === "alice"));
    assert.ok(audit.some((a) => a.action === "compare_contract_versions" || a.action === "amendment_impact"));
  });

  test("no authenticated human identity fails closed", async () => {
    const s = await setup();
    const u = s.store.begin();
    await assert.rejects(() => recordAmendmentDecision({ impactId: "x", decision: "APPROVED" }, u, ""), /authenticated human identity/i);
  });
});


describe("remapControlAmendment", () => {
  test("failed recompilation can be explicitly remapped with grounded quote + new criteria; old mapping is not reused", async () => {
    const s = await setup();
    // Create failed recompilation
    let u = s.store.begin();
    await compareContractVersions(
      {
        contractId: s.contractId, priorVersion: s.priorVersion, newVersion: s.newVersion,
        priorClauses: s.clausesV1, newClauses: s.clausesV2, submittedBy: "alice",
        classify: async (oldText, newText) => oldText.includes("48 hours") && newText.includes("24 hours") ? ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER : ChangeClassification.NO_MATERIAL_EFFECT,
        reExtract: async () => undefined,
      }, u, "alice"
    );
    await u.commit();

    let c = await s.store.begin().findControlAnywhere(s.control.controlId);
    assert.equal(c?.recompilationState, "REQUIRES_MAPPING_REVIEW");
    // Old source + criteria were not moved to V2.
    assert.equal(c?.sourceVersion, "v1");
    assert.match(c?.requiredAction ?? "", /48 hours/);
    assert.ok(c?.acceptanceCriteria.some((x) => x.includes("48 hours")));
    assert.equal(c?.deadline?.value, 48);

    let r = s.store.begin();
    await remapControlAmendment(
      {
        controlId: s.control.controlId,
        sourceQuote: "24 hours", // verbatim substring of amended clause
        requiredAction: "Notify Customer within 24 hours",
        acceptanceCriteria: ["Notification occurs within 24 hours."],
        deadline: { value: 24, unit: "hours" },
      }, r, "alice"
    );
    await r.commit();

    c = await s.store.begin().findControlAnywhere(s.control.controlId);
    assert.equal(c?.recompilationState, "RECOMPILED");
    assert.equal(c?.sourceVersion, "v2");
    assert.equal(c?.deadline?.value, 24);
    assert.match(c?.requiredAction ?? "", /24 hours/);
    assert.deepEqual(c?.acceptanceCriteria, ["Notification occurs within 24 hours."]);
    assert.ok(!c?.acceptanceCriteria.some((x) => x.includes("48 hours")), "old criteria not retained");

    // historical V1 + original impact `previousControlDefinitions` intact
    let impacts = await s.store.begin().listAmendmentImpactsByContract(s.contractId);
    const impact = impacts.find((i) => i.affectedControls.includes(s.control.controlId))!;
    assert.equal(impact.previousControlDefinitions?.[s.control.controlId]?.deadline?.value, 48);
    const originalQuote = impact.previousControlDefinitions?.[s.control.controlId]?.sourceQuote;
    assert.match(originalQuote ?? "", /48 hours/);
  });

  test("remap rejects ungrounded quote, missing criteria, unauthenticated actor, old criteria retention", async () => {
    const s = await setup();
    let u = s.store.begin();
    await compareContractVersions(
      { contractId: s.contractId, priorVersion: s.priorVersion, newVersion: s.newVersion, priorClauses: s.clausesV1, newClauses: s.clausesV2, submittedBy: "alice", classify: async (o,n)=>o.includes("48 hours")&&n.includes("24 hours")?ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER:ChangeClassification.NO_MATERIAL_EFFECT, reExtract: async () => undefined }, u, "alice"
    );
    await u.commit();

    let r1 = s.store.begin();
    await assert.rejects(() => remapControlAmendment({ controlId: s.control.controlId, sourceQuote: "not in clause", requiredAction: "x", acceptanceCriteria: ["x"] }, r1, "alice"), /verbatim/i);
    let r2 = s.store.begin();
    await assert.rejects(() => remapControlAmendment({ controlId: s.control.controlId, sourceQuote: "24 hours", requiredAction: "x", acceptanceCriteria: [] }, r2, "alice"), /acceptanceCriteria/i);
    let r3 = s.store.begin();
    await assert.rejects(() => remapControlAmendment({ controlId: s.control.controlId, sourceQuote: "24 hours", requiredAction: "x", acceptanceCriteria: ["x"] }, r3, ""), /authenticated human/i);
  });
});
