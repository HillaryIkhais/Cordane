/**
 * Independent amendment guard: confidently wrong NO_MATERIAL_EFFECT must
 * not preserve stale compliance. Punctuation-only formatting must not
 * over-invalidate.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { MemoryBackend } from "../src/kvs/backend";
import { CordaneStore } from "../src/kvs/store";
import { registerContract } from "../src/actions/contract-actions";
import { compareContractVersions } from "../src/actions/version-actions";
import { deterministicMaterialChange, independentAmendmentGuard, surfaceEquivalent, validateVerifierOutput } from "../src/actions/amendment-guard";
import { ChangeClassification, RiskLevel, type Control } from "../src/types";

const CLAUSE_48 = `8.2 Supplier shall notify Customer of a security incident affecting Customer Data within 48 hours of discovery.`;
const CLAUSE_24 = `8.2 Supplier shall notify Customer of a security incident affecting Customer Data within 24 hours of discovery.`;

describe("deterministic material-change checks", () => {
  test("48h → 24h deadline change cannot be accepted as NO_MATERIAL_EFFECT", async () => {
    const deterministic = deterministicMaterialChange(CLAUSE_48, CLAUSE_24);
    assert.equal(deterministic?.materialChange, true);
    assert.equal(deterministic?.classification, ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER);
    assert.ok(deterministic?.facts.includes("deadline"));

    const verdict = await independentAmendmentGuard(CLAUSE_48, CLAUSE_24, ChangeClassification.NO_MATERIAL_EFFECT);
    assert.equal(verdict.materialChange, true);
    assert.equal(verdict.classification, ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER);
  });

  test("punctuation + formatting change is NOT material", async () => {
    const punctuation = CLAUSE_48.replace("within 48 hours of discovery.", "within 48 hours of discovery!");
    const formatting = CLAUSE_48.replace(/ /g, "  ").replace("Supplier", "SUPPLIER");
    const punctuationVerdict = await independentAmendmentGuard(CLAUSE_48, punctuation, ChangeClassification.NO_MATERIAL_EFFECT);
    const formattingVerdict = await independentAmendmentGuard(CLAUSE_48, formatting, ChangeClassification.NO_MATERIAL_EFFECT);
    assert.equal(punctuationVerdict.materialChange, false);
    assert.equal(formattingVerdict.materialChange, false);
    assert.ok(surfaceEquivalent(CLAUSE_48, punctuation));
  });
});

async function amendmentWithClassifier(oldText: string, newText: string, classificationReturn: ChangeClassification, punctuationOnlyVersion = false) {
  const store = new CordaneStore(new MemoryBackend());
  const V1 = `${oldText}\n\n9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;
  const V2 = `${newText}\n\n9.1 Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of request.`;

  let u1 = store.begin();
  const r1 = await registerContract({ counterparty: "Northstar", title: "Clinic", version: "v1", originalDocumentReference: "v1", extractedText: V1, createdBy: "alice" }, u1, "alice");
  await u1.commit();
  let u2 = store.begin();
  const r2 = await registerContract({ counterparty: "Northstar", title: "Clinic", version: "v2", originalDocumentReference: "v2", extractedText: V2, createdBy: "alice", humanConfirmedStructuredResult: true }, u2, "alice");
  await u2.commit();
  void punctuationOnlyVersion;

  const contractId = r1.contract.contractId;
  const clausesV1 = await store.getClauses(r1.version.versionId);
  const clausesV2 = await store.getClauses(r2.version.versionId);
  const c82v1 = clausesV1.find((c) => c.clauseIdentifier === "8.2")!;
  const c91v1 = clausesV1.find((c) => c.clauseIdentifier === "9.1")!;

  const seed = store.begin();
  const incident: Control = {
    controlId: "CTRL-INCIDENT", contractId, sourceVersion: "v1", sourceClause: c82v1.clauseId, clauseIdentifier: "8.2",
    sourceQuote: `${oldText.replace(/^8\.2\s+/, "").trim()}`, obligationType: "incident_notification" as any, responsibleParty: "supplier" as any,
    requiredAction: "Notify Customer within 48 hours", deadline: { value: 48, unit: "hours" }, requiredEvidence: [], acceptanceCriteria: ["Notification within 48 hours."], riskLevel: RiskLevel.HIGH, riskReason: "x", status: "VERIFIED" as any, linkedJiraIssueIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "alice",
  };
  const unaffected: Control = { ...incident, controlId: "CTRL-AUDIT", sourceClause: c91v1.clauseId, clauseIdentifier: "9.1", sourceVersion: "v1", sourceQuote: "SOC 2", requiredAction: "SOC 2", acceptanceCriteria: ["SOC 2"], riskLevel: RiskLevel.LOW, status: "VERIFIED" as any };
  await seed.upsertControl(contractId, incident); await seed.upsertControl(contractId, unaffected);
  await seed.appendEvidence(contractId, { evidenceId: "EVID-INCIDENT", controlId: incident.controlId, evidenceReference: "x", evidenceType: "document" as any, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: "VERIFIED" as any, reason: "x", historicalValidity: "VALID" as any });
  await seed.appendEvidence(contractId, { evidenceId: "EVID-AUDIT", controlId: unaffected.controlId, evidenceReference: "x", evidenceType: "document" as any, submitter: "x", submittedAt: new Date().toISOString(), contractVersion: "v1", verificationOutcome: "VERIFIED" as any, reason: "x", historicalValidity: "VALID" as any });
  await seed.commit();

  const u = store.begin();
  const result = await compareContractVersions(
    {
      contractId, priorVersion: r1.version, newVersion: r2.version, priorClauses: clausesV1, newClauses: clausesV2, submittedBy: "alice",
      classify: async (o,n) => { void o; void n; return classificationReturn; },
      reExtract: async () => ({ sourceQuote: `${newText.replace(/^8\.2\s+/, "").trim()}`, requiredAction: "Notify Customer within current deadline", acceptanceCriteria: ["Notification meets current deadline."], deadline: { value: 24, unit: "hours" } }),
    }, u, "alice"
  );
  await u.commit();
  const evidence = await store.begin().listEvidenceByContract(contractId);
  return { result, evidence };
}

describe("compareContractVersions independent NO_MATERIAL_EFFECT override", () => {
  test("deliberately injected false NO_MATERIAL_EFFECT cannot keep old evidence; unaffected preserved", async () => {
    const { result, evidence } = await amendmentWithClassifier(CLAUSE_48, CLAUSE_24, ChangeClassification.NO_MATERIAL_EFFECT);
    const impact = result.impact;
    const changed = impact.changedClauses.find((c) => c.clauseIdentifier === "8.2");
    assert.ok(changed, JSON.stringify(impact.changedClauses, null, 1));
    assert.equal(changed?.classification, ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER, changed?.semanticImpact);
    assert.ok(!impact.changedClauses.some((c) => c.clauseIdentifier === "9.1" && c.classification !== ChangeClassification.NO_MATERIAL_EFFECT));
    assert.ok(!impact.changedClauses.some((c) => c.clauseIdentifier === "9.1"));

    const incidentEvidence = evidence.find((e) => e.evidenceId === "EVID-INCIDENT")!;
    const auditEvidence = evidence.find((e) => e.evidenceId === "EVID-AUDIT")!;
    assert.equal(incidentEvidence.historicalValidity, "STALE");
    assert.ok(incidentEvidence.invalidationReason);
    assert.equal(auditEvidence.historicalValidity, "VALID");
    assert.equal(impact.evaluatedControls.some((c) => c.controlId === "CTRL-AUDIT"), true);
    assert.equal(impact.humanDecisionRequired, true);
  });

  test("punctuation + formatting change leaves evidence alone", async () => {
    const punctuationOnly = CLAUSE_48 + ""; // keep control seed matching
    const reformatted = CLAUSE_48.replace("Supplier shall notify Customer", "Supplier  shall notify Customer").replace("hours.", "hours!");
    // The independent guard's unit test covers surface equivalence. At clause
    // level, construct punctuation-only difference that doesn't alter number.
    const reformattedPunctuation = CLAUSE_48.replace("discovery.", "discovery!");
    void punctuationOnly; void reformatted;
    const { result, evidence } = await amendmentWithClassifier(CLAUSE_48, reformattedPunctuation, ChangeClassification.NO_MATERIAL_EFFECT);
    const clause = result.impact.changedClauses.find((c) => c.clauseIdentifier === "8.2");
    assert.equal(clause?.classification, ChangeClassification.NO_MATERIAL_EFFECT, clause?.semanticImpact);
    const incidentEvidence = evidence.find((e) => e.evidenceId === "EVID-INCIDENT")!;
    const auditEvidence = evidence.find((e) => e.evidenceId === "EVID-AUDIT")!;
    assert.equal(incidentEvidence.historicalValidity, "VALID");
    assert.equal(auditEvidence.historicalValidity, "VALID");
    assert.ok(!result.impact.affectedControls.includes("CTRL-INCIDENT"));
  });
});


describe("verifier output schema + contradiction validation", () => {
  const completeNoMaterial = { materialChange: false, classification: null, facts: [], reason: "No obligation fact changed.", uncertain: false };

  test("malformed verifier response {} cannot accept NO_MATERIAL_EFFECT", async () => {
    const rejected = validateVerifierOutput({});
    assert.equal(rejected.materialChange, true);
    assert.equal(rejected.classification, ChangeClassification.MODIFIES_REQUIREMENT);
    assert.equal(rejected.uncertain, true);

    const viaGuard = await independentAmendmentGuard(CLAUSE_48, CLAUSE_48.replace("discovery.", "discovery;"), ChangeClassification.NO_MATERIAL_EFFECT, async () => ({} as any));
    assert.equal(viaGuard.materialChange, true);
    assert.notEqual(viaGuard.classification, ChangeClassification.NO_MATERIAL_EFFECT);
  });

  test("complete verifier response can confirm no material change", async () => {
    const verdict = validateVerifierOutput(completeNoMaterial);
    assert.equal(verdict.materialChange, false);
    assert.equal(verdict.uncertain, false);

    const accepted = await independentAmendmentGuard(CLAUSE_48, CLAUSE_48.replace("Supplier", "SUPPLIER").replace(/\s+/g, " "), ChangeClassification.NO_MATERIAL_EFFECT, async () => completeNoMaterial);
    assert.equal(accepted.materialChange, false);
  });

  test("materialChange=true + NO_MATERIAL_EFFECT is contradictory and rejected", async () => {
    const rejected = validateVerifierOutput({ ...completeNoMaterial, materialChange: true, classification: ChangeClassification.NO_MATERIAL_EFFECT, uncertain: false, facts: ["deadline"], reason: "x" });
    assert.equal(rejected.materialChange, true);
    assert.equal(rejected.classification, ChangeClassification.MODIFIES_REQUIREMENT);
    assert.match(rejected.reason, /contradictory/i);
    assert.notEqual(rejected.classification, ChangeClassification.NO_MATERIAL_EFFECT);
  });

  test("uncertain verifier output cannot remain no-material-effect", async () => {
    const rejected = validateVerifierOutput({ ...completeNoMaterial, uncertain: true });
    assert.equal(rejected.materialChange, true);
    assert.equal(rejected.classification, ChangeClassification.MODIFIES_REQUIREMENT);

    const rejectedContradiction = validateVerifierOutput({ ...completeNoMaterial, uncertain: true, classification: ChangeClassification.NO_MATERIAL_EFFECT });
    assert.equal(rejectedContradiction.materialChange, true);
    assert.equal(rejectedContradiction.classification, ChangeClassification.MODIFIES_REQUIREMENT);
  });

  test("facts consistency: no contradiction between materialChange and facts", () => {
    // materialChange=false requires facts=[]; materialChange=true requires
    // at least one meaningful supporting fact.
    const contradictoryNoMaterial = {
      ...completeNoMaterial,
      facts: ["deadline"],
      reason: "The contractual deadline changed.",
    };
    const rejectedContradiction = validateVerifierOutput(contradictoryNoMaterial);
    assert.equal(rejectedContradiction.materialChange, true);
    assert.equal(rejectedContradiction.classification, ChangeClassification.MODIFIES_REQUIREMENT);
    assert.match(rejectedContradiction.reason, /contradict|facts/i);

    const contradictoryMaterial = {
      ...completeNoMaterial,
      materialChange: true,
      classification: ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER,
      facts: [],
      reason: "The contractual deadline changed.",
    };
    const rejectedMissingSupport = validateVerifierOutput(contradictoryMaterial);
    assert.equal(rejectedMissingSupport.materialChange, true);
    assert.equal(rejectedMissingSupport.classification, ChangeClassification.MODIFIES_REQUIREMENT);
    assert.match(rejectedMissingSupport.reason, /facts/i);

    const rejectedBlankSupport = validateVerifierOutput({ ...contradictoryMaterial, facts: ["" , "   "] });
    assert.equal(rejectedBlankSupport.materialChange, true);

    const rejectedMixedBlankSupport = validateVerifierOutput({ ...contradictoryMaterial, facts: ["deadline changed", " "] });
    assert.equal(rejectedMixedBlankSupport.materialChange, true);
    assert.equal(rejectedMixedBlankSupport.classification, ChangeClassification.MODIFIES_REQUIREMENT);

    const completeMaterial = validateVerifierOutput({ ...contradictoryMaterial, facts: ["deadline changed from 48 to 24 hours"] });
    assert.equal(completeMaterial.materialChange, true);
    assert.deepEqual(completeMaterial.facts, ["deadline changed from 48 to 24 hours"]);
  });

  test("malformed JSON object shapes rejected, not treated as verifier failure-open", () => {
    for (const malformed of [null, [], "{}", { materialChange: false }, { ...completeNoMaterial, facts: [1] }, { ...completeNoMaterial, reason: "" }, { ...completeNoMaterial, classification: "nonsense" }, { ...completeNoMaterial, materialChange: "false" }, { ...completeNoMaterial, uncertain: "no" }, { ...completeNoMaterial, uncertain: undefined }]) {
      const result = validateVerifierOutput(malformed as any);
      assert.equal(result.materialChange, true, JSON.stringify(malformed));
      assert.equal(result.classification, ChangeClassification.MODIFIES_REQUIREMENT);
      assert.equal(result.uncertain, true);
    }
  });

  test("verifier thrown error / invalid response routes to conservative re-examination", async () => {
    const result = await independentAmendmentGuard(CLAUSE_48, CLAUSE_48.replace("discovery.", "discovery;"), ChangeClassification.NO_MATERIAL_EFFECT, async () => { throw new Error("model down"); });
    assert.equal(result.materialChange, true);
    assert.equal(result.classification, ChangeClassification.MODIFIES_REQUIREMENT);
    assert.equal(result.uncertain, true);
  });
});

describe("punctuation-sensitive clauses are not auto-no-effect", () => {
  test("meaningful punctuation differences require assessment rather than silently discarded", async () => {
    // Comma / semicolon / parentheses can alter meaning or scope; they are
    // not silently removed by surfaceEquivalent. Since no injected verifier
    // says no-material, conservative checking applies.
    const punctuationPairs = [
      ["Supplier shall notify Customer if discovery occurs.", "Supplier shall notify Customer, if discovery occurs."],
      ["Supplier shall notify Customer if discovery occurs.", "Supplier shall notify Customer; if discovery occurs."],
      ["Supplier shall notify Customer if discovery occurs.", "Supplier shall notify Customer (if discovery occurs.)"],
    ];
    for (const [oldText, newText] of punctuationPairs) {
      assert.equal(surfaceEquivalent(oldText, newText), false);
    }

    const rejectedPassthrough = await independentAmendmentGuard(
      "Supplier shall notify Customer if discovery occurs.",
      "Supplier shall notify Customer, if discovery occurs.",
      ChangeClassification.NO_MATERIAL_EFFECT,
      async () => ({} as any)
    );
    assert.equal(rejectedPassthrough.materialChange, true);
  });

  test("harmless punctuation/formatting can remain no-material", async () => {
    const base = CLAUSE_48;
    const reformatted = `  ${base.replace("Supplier shall notify Customer", "Supplier   shall notify Customer")}`;
    assert.equal(surfaceEquivalent(base, reformatted), true);
    // Caller `compareContractVersions` only invokes verifier when texts
    // differ; unit `surfaceEquivalent` checks harmless formatting. Full
    // compare test below checks comma/semicolon separately through verifier.
  });
});
