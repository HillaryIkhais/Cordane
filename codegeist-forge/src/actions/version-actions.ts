/**
 * Cordane — Contract Control
 * Actions: compare_contract_versions, get_amendment_impact
 *
 * The signature feature. Compares a new contract version against the previous
 * one, classifies each clause change, and propagates the impact to controls
 * and evidence.
 *
 * Two rules govern the propagation, and they are the difference between a
 * useful tool and a destructive one:
 *
 *   1. ONLY controls whose source clause changed are reconsidered. Evidence
 *      attached to an unaffected control is never touched. An amendment to
 *      clause 8.2 does not invalidate proof of the SOC 2 obligation in 9.1.
 *
 *   2. Every affected item carries an explanation. Controls that were
 *      evaluated and left intact are recorded with the reason they were
 *      unaffected. Evidence that becomes stale records why.
 */

import {
  ChangeClassification,
  ControlStatus,
  EvidenceValidity,
  type AmendmentImpact,
  type Control,
  type Evidence,
  type GetAmendmentImpactResult,
  type CompareVersionsResult,
  type Clause,
  type ContractVersion,
  type Deadline,
} from "../types";
import { amendmentId, contractId as makeContractId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";
import { CordaneStore } from "../kvs/store";
import { MemoryBackend } from "../kvs/backend";
import { extractControls, isGrounded } from "./extract-actions";
import { registerContract, sha256Hex, type RegisterContractInput } from "./contract-actions";
import { independentAmendmentGuard, type IndependentMaterialChangeVerifier } from "./amendment-guard";
import { llm } from "../llm";

export interface CompareVersionsInput {
  contractId: string;
  priorVersion: ContractVersion;
  newVersion: ContractVersion;
  priorClauses: Clause[];
  newClauses: Clause[];
  submittedBy: string;
  /**
   * Override the change classifier.
   *
   * It exists so the PROPAGATION rule — which controls are invalidated and
   * which are deliberately left alone — can be tested deterministically
   * against each change classification. In production the classifier is the
   * LLM, and an LLM failure falls back to the conservative
   * MODIFIES_REQUIREMENT rather than silently assuming "no material effect".
   */
  classify?: (oldText: string, newText: string) => Promise<ChangeClassification>;
  /**
   * Independently verify a proposed NO_MATERIAL_EFFECT verdict. Injectable
   * for adversarial tests; production uses a separate conservative check.
   */
  verifyNoMaterialEffect?: IndependentMaterialChangeVerifier;
  /**
   * Recompile an impacted control's obligation from the amended clause.
   * Production uses grounded Forge-LLM extraction; tests can inject a
   * deterministic result. `undefined` means recompilation failed conservatively
   * (human review), never that there is no material effect.
   */
  reExtract?: (ctrl: Control, newClause: Clause, newVersion: ContractVersion) => Promise<Partial<Control> | undefined>;
}

async function reExtractControl(
  ctrl: Control,
  newClause: Clause,
  newVersion: ContractVersion
): Promise<Partial<Control> | undefined> {
  try {
    const scratch = new CordaneStore(new MemoryBackend()).begin();
    const extraction = await extractControls(newVersion, [newClause], scratch, "amendment-reextraction");
    const match =
      extraction.controls.find((c) => c.sourceClause === newClause.clauseId) ??
      extraction.controls.find((c) => c.clauseIdentifier === newClause.clauseIdentifier);
    if (!match) return undefined;

    // Only fields that the amended clause can legitimately change. Identity,
    // history, Jira links, ownership overrides and review status are preserved.
    return {
      sourceQuote: match.sourceQuote,
      obligationType: match.obligationType,
      responsibleParty: match.responsibleParty,
      requiredAction: match.requiredAction,
      triggerOrCondition: match.triggerOrCondition,
      deadline: match.deadline,
      requiredEvidence: match.requiredEvidence,
      acceptanceCriteria: match.acceptanceCriteria,
      consequenceOfNonFulfilment: match.consequenceOfNonFulfilment,
      riskLevel: match.riskLevel,
      riskReason: match.riskReason,
    };
  } catch {
    return undefined;
  }
}

function recompiledIsAdmissible(recompiled: Partial<Control>, newClause: Clause): recompiled is Partial<Control> & {
  sourceQuote: string;
  requiredAction: string;
  acceptanceCriteria: string[];
} {
  const quote = typeof recompiled.sourceQuote === "string" ? recompiled.sourceQuote.trim() : "";
  const requiredAction = typeof recompiled.requiredAction === "string" ? recompiled.requiredAction.trim() : "";
  const acceptanceCriteria = Array.isArray(recompiled.acceptanceCriteria)
    ? recompiled.acceptanceCriteria.map((c) => String(c).trim()).filter((c) => c.length > 0)
    : [];
  if (!quote || !requiredAction || acceptanceCriteria.length === 0) return false;
  return isGrounded(quote, newClause.originalText);
}

function applyRecompiled(
  ctrl: Control,
  recompiled: Partial<Control>,
  newClause: Clause,
  newVersion: ContractVersion
): boolean {
  if (!recompiledIsAdmissible(recompiled, newClause)) return false;

  // Only a grounded, sufficiently recompiled control moves onto V2. A failed
  // re-extraction leaves sourceVersion/sourceClause + old obligation intact.
  ctrl.sourceVersion = newVersion.version;
  ctrl.sourceClause = newClause.clauseId;
  ctrl.clauseIdentifier = newClause.clauseIdentifier ?? ctrl.clauseIdentifier;

  const assign = (key: keyof Control, value: unknown) => {
    if (value !== undefined) (ctrl[key] as any) = value;
  };

  assign("sourceQuote", recompiled.sourceQuote!.trim());
  assign("obligationType", recompiled.obligationType);
  assign("responsibleParty", recompiled.responsibleParty);
  assign("requiredAction", recompiled.requiredAction!.trim());
  ctrl.triggerOrCondition = recompiled.triggerOrCondition ?? undefined;
  ctrl.deadline = recompiled.deadline ?? undefined;
  assign("requiredEvidence", recompiled.requiredEvidence);
  assign("acceptanceCriteria", recompiled.acceptanceCriteria!.map((c) => c.trim()).filter((c) => c.length > 0));
  assign("consequenceOfNonFulfilment", recompiled.consequenceOfNonFulfilment);
  assign("riskLevel", recompiled.riskLevel);
  assign("riskReason", recompiled.riskReason);
  ctrl.recompilationState = "RECOMPILED";
  ctrl.recompilationError = undefined;
  ctrl.pendingRecompilation = undefined;
  return true;
}

function markRecompilationFailed(
  ctrl: Control,
  newClause: Clause,
  newVersion: ContractVersion,
  reason: string
): void {
  // Fail closed. Nothing claims V2 mapping succeeded. Old V1 definition,
  // evidence history, Jira links and prior receipts remain intact.
  ctrl.status = ControlStatus.CHANGE_REVIEW_REQUIRED;
  ctrl.recompilationState = "REQUIRES_MAPPING_REVIEW";
  ctrl.recompilationError = reason;
  ctrl.pendingRecompilation = {
    targetSourceVersion: newVersion.version,
    targetSourceClause: newClause.clauseId,
    targetClauseIdentifier: newClause.clauseIdentifier,
    targetClauseOriginalText: newClause.originalText,
    reason,
  };
  // Do NOT change sourceVersion / sourceClause / sourceQuote / requiredAction
  // / deadline / acceptanceCriteria.
}


export interface RegisterAmendmentResult {
  contract: { contractId: string } & Record<string, unknown>;
  version: ContractVersion;
  warnings: string[];
  impact: AmendmentImpact;
  priorVersionId: string;
  newVersionId: string;
}

/**
 * Register an amendment + propagate impact atomically.
 *
 * The caller supplies the SAME contract identity + original counterparty /
 * title + a NEW version + actual new source text. One unit-of-work receives:
 * contract `currentVersion` advance, new version + clauses, recompilation,
 * evidence invalidation, unaffected preservation, impact, audit. Any failure
 * rolls back to V1/current prior version; no partially registered amendment.
 */
export async function registerAmendment(
  input: RegisterContractInput,
  uow: UnitOfWork,
  actor: string
): Promise<RegisterAmendmentResult> {
  const id = makeContractId(input.counterparty, input.title);
  const existing = await uow.getContract(id);
  if (!existing) throw new Error(`Contract ${id} not found; register the original version first`);
  if (!existing.currentVersionId) throw new Error(`Contract ${id} has no current version to amend`);

  /* ---- idempotency: same version + same content + already-recorded impact ---- */
  if (existing.currentVersion === input.version) {
    const currentVersion = await uow.getVersion(existing.currentVersionId);
    if (!currentVersion) throw new Error("Current version record is missing");
    const incomingHash = sha256Hex(input.extractedText ?? "");
    if (currentVersion.documentHash === incomingHash) {
      const priorVersionId = currentVersion.previousVersion;
      const priorVersion = priorVersionId ? await uow.getVersion(priorVersionId) : undefined;
      if (priorVersionId && priorVersion) {
        const impactId = amendmentId(id, priorVersion.version, currentVersion.version);
        const impact = await uow.findImpactAnywhere(impactId);
        if (impact) {
          return {
            contract: { contractId: id },
            version: currentVersion,
            warnings: ["Amendment already registered; no duplicate version or impact created"],
            impact,
            priorVersionId,
            newVersionId: currentVersion.versionId,
          };
        }
      }
    }
    throw new Error(`Version ${input.version} is already current and no matching completed amendment can be returned; nothing was changed`);
  }

  // `existing.currentVersion` is the label; we need its `versionId`.
  const priorVersion = await uow.getVersion(existing.currentVersionId);
  if (!priorVersion) throw new Error("Prior version record is missing");
  const priorClauses = await uow.listClausesByVersion(priorVersion.versionId);

  // Fail if input would re-register same version label w/ different content.
  if (priorVersion.version === input.version) throw new Error(`Version ${input.version} already exists`);

  const priorVersionId = priorVersion.versionId;

  const registration = await registerContract(
    {
      ...input,
      priorVersionReferences: [...new Set([...(existing.priorVersionReferences ?? []), priorVersionId, ...(input.priorVersionReferences ?? [])])],
    },
    uow,
    actor
  );

  const newVersion = registration.version;
  const newClauses = await uow.listClausesByVersion(newVersion.versionId);

  const comparison = await compareContractVersions(
    {
      contractId: id,
      priorVersion,
      newVersion,
      priorClauses,
      newClauses,
      submittedBy: actor,
    },
    uow,
    actor
  );

  return {
    contract: { contractId: id },
    version: newVersion,
    warnings: registration.warnings ?? [],
    impact: comparison.impact,
    priorVersionId,
    newVersionId: newVersion.versionId,
  };
}

export interface RemapControlAmendmentInput {
  controlId: string;
  /** Verbatim excerpt from the amended clause. */
  sourceQuote: string;
  /** New contractual obligation. */
  requiredAction: string;
  /** Explicitly remapped mandatory criteria. */
  acceptanceCriteria: string[];
  /** New deadline; null explicitly clears a previous deadline. */
  deadline?: Deadline | null;
  triggerOrCondition?: string;
  requiredEvidence?: string[];
  clauseIdentifier?: string;
  sourceClause?: string;
  sourceVersion?: string;
  approvalScope?: string;
}

/**
 * Human remap of a failed automatic recompilation. This is fail-closed: every
 * mandatory element must be explicitly supplied, `sourceQuote` must occur
 * verbatim in the amended clause, acceptance criteria must be non-empty, and
 * no old criteria are retained. `actor` must be an authenticated human.
 */
export async function remapControlAmendment(
  input: RemapControlAmendmentInput,
  uow: UnitOfWork,
  actor: string
): Promise<{ controlId: string; recompilationState: "RECOMPILED"; mappedBy: string }> {
  if (!actor || actor === "system" || actor.trim().length === 0) {
    throw new Error("An authenticated human identity is required to remap an amendment");
  }
  const control = await uow.findControlAnywhere(input.controlId);
  if (!control) throw new Error(`Control ${input.controlId} not found`);
  if (control.recompilationState !== "REQUIRES_MAPPING_REVIEW" && control.recompilationState !== "RECOMPILATION_FAILED") {
    throw new Error(`Control ${control.controlId} is not awaiting recompilation review`);
  }

  const sourceQuote = (input.sourceQuote ?? "").trim();
  const requiredAction = (input.requiredAction ?? "").trim();
  const acceptanceCriteria = (input.acceptanceCriteria ?? []).map((c) => String(c).trim()).filter((c) => c.length > 0);
  if (!sourceQuote) throw new Error("A verbatim sourceQuote from the amended clause is required");
  if (!requiredAction) throw new Error("The amended requiredAction is required");
  if (acceptanceCriteria.length === 0) throw new Error("Explicitly remapped acceptanceCriteria are required");

  const contract = await uow.getContract(control.contractId);
  if (!contract) throw new Error(`Contract ${control.contractId} not found`);
  const pending = control.pendingRecompilation;
  const targetVersion = input.sourceVersion ?? pending?.targetSourceVersion ?? contract.currentVersion;
  const targetSourceClause = input.sourceClause ?? pending?.targetSourceClause;
  const targetClauseIdentifier = input.clauseIdentifier ?? pending?.targetClauseIdentifier;

  // Find the amended clause. Prefer exact clause id, then clause identifier.
  let clauses: Clause[] = [];
  if (contract.currentVersionId) clauses = await uow.listClausesByVersion(contract.currentVersionId);
  const clause =
    (targetSourceClause ? clauses.find((c) => c.clauseId === targetSourceClause) : undefined) ??
    (targetClauseIdentifier ? clauses.find((c) => c.clauseIdentifier === targetClauseIdentifier) : undefined) ??
    clauses.find((c) => c.clauseId === pending?.targetSourceClause);

  if (!clause) throw new Error("Could not locate the amended clause in the current contract version");
  if (!isGrounded(sourceQuote, clause.originalText)) {
    throw new Error("sourceQuote must appear verbatim in the amended clause; nothing is inferred");
  }

  control.sourceVersion = targetVersion;
  control.sourceClause = clause.clauseId;
  control.clauseIdentifier = clause.clauseIdentifier ?? targetClauseIdentifier ?? control.clauseIdentifier;
  control.sourceQuote = sourceQuote;
  control.requiredAction = requiredAction;
  control.acceptanceCriteria = acceptanceCriteria;
  control.deadline = input.deadline ?? undefined;
  control.triggerOrCondition = input.triggerOrCondition?.trim() || undefined;
  if (input.requiredEvidence) control.requiredEvidence = input.requiredEvidence.map((r) => String(r).trim()).filter((r) => r.length > 0);
  control.status = ControlStatus.CHANGE_REVIEW_REQUIRED; // still requires evidence + human verification
  control.recompilationState = "RECOMPILED";
  control.recompilationError = undefined;
  control.pendingRecompilation = undefined;
  control.updatedAt = now();
  await uow.upsertControl(control.contractId, control);

  uow.addContractAudit(
    control.contractId,
    auditEntry("amendment_mapping_review", actor, "control", control.controlId, {
      sourceVersion: control.sourceVersion,
      sourceClause: control.sourceClause,
      sourceQuote: control.sourceQuote,
      requiredAction: control.requiredAction,
      acceptanceCriteria: control.acceptanceCriteria,
      deadline: control.deadline,
      approvalScope: input.approvalScope ?? "explicit human remapping of failed amendment re-extraction",
      mappedBy: actor,
    }, control.updatedAt)
  );

  return { controlId: control.controlId, recompilationState: "RECOMPILED", mappedBy: actor };
}

/**
 * Compare two contract versions and propagate the impact.
 *
 * The impact record, the control updates, the evidence invalidations and the
 * audit entry commit as ONE transaction. A crash leaves the contract entirely
 * at the prior version — never half-amended.
 */
export async function compareContractVersions(
  input: CompareVersionsInput,
  uow: UnitOfWork,
  actor: string
): Promise<CompareVersionsResult> {
  const { contractId, priorVersion, newVersion, priorClauses, newClauses } = input;

  const priorById = new Map<string, Clause>();
  for (const c of priorClauses) priorById.set(c.clauseIdentifier ?? c.clauseId, c);
  const newById = new Map<string, Clause>();
  for (const c of newClauses) newById.set(c.clauseIdentifier ?? c.clauseId, c);

  const allIdentifiers = new Set([...priorById.keys(), ...newById.keys()]);
  const changedClauses: AmendmentImpact["changedClauses"] = [];

  for (const id of allIdentifiers) {
    const oldClause = priorById.get(id);
    const newClause = newById.get(id);

    if (!oldClause && newClause) {
      changedClauses.push({
        clauseId: newClause.clauseId,
        clauseIdentifier: newClause.clauseIdentifier,
        oldText: "",
        newText: newClause.originalText,
        classification: ChangeClassification.INTRODUCES_REQUIREMENT,
        semanticImpact: "New clause introduced — no prior obligation exists.",
      });
      continue;
    }

    if (oldClause && !newClause) {
      changedClauses.push({
        clauseId: oldClause.clauseId,
        clauseIdentifier: oldClause.clauseIdentifier,
        oldText: oldClause.originalText,
        newText: "",
        classification: ChangeClassification.REMOVES_REQUIREMENT,
        semanticImpact: "Clause removed — prior obligation superseded.",
      });
      continue;
    }

    // An identical clause is not a change. It must not appear in
    // `changedClauses` at all, because every downstream consumer treats that
    // list as "the clauses this amendment touched". Listing an unchanged
    // clause here would mark its control as affected and reset its status —
    // exactly the over-invalidation this action exists to prevent.
    if (oldClause?.originalText === newClause?.originalText) {
      continue;
    }

    const classify = input.classify ?? classifyChange;
    let classification = await classify(oldClause?.originalText ?? "", newClause?.originalText ?? "");
    let independentReason: string | undefined;

    // An LLM's NO_MATERIAL_EFFECT verdict cannot by itself establish that an
    // amendment is safe. Run an independent obligation-delta check. If it
    // finds (or cannot rule out) a material change, route reconciliation;
    // never silently leave stale evidence valid.
    if (classification === ChangeClassification.NO_MATERIAL_EFFECT) {
      const guard = await independentAmendmentGuard(
        oldClause?.originalText ?? "",
        newClause?.originalText ?? "",
        classification,
        input.verifyNoMaterialEffect
      );
      independentReason = guard.reason;
      if (guard.materialChange) {
        classification = guard.classification ?? ChangeClassification.MODIFIES_REQUIREMENT;
      } else if (guard.uncertain) {
        classification = ChangeClassification.MODIFIES_REQUIREMENT;
      }
    }

    changedClauses.push({
      clauseId: oldClause?.clauseId ?? "",
      clauseIdentifier: oldClause?.clauseIdentifier,
      oldText: oldClause?.originalText ?? "",
      newText: newClause?.originalText ?? "",
      classification,
      semanticImpact: independentReason ?? describeImpact(classification),
    });
  }

  /* ---------------------- propagate to controls -------------------- */

  const controls = await uow.listControlsByContract(contractId);
  const evidence = await uow.listEvidenceByContract(contractId);

  const affectedControls: string[] = [];
  const evaluatedControls: AmendmentImpact["evaluatedControls"] = [];
  const staleEvidence: string[] = [];
  const requiredRemediation: string[] = [];
  const previousControlDefinitions: AmendmentImpact["previousControlDefinitions"] = {};
  let humanDecisionRequired = false;

  const impactId = amendmentId(contractId, priorVersion.version, newVersion.version);

  for (const change of changedClauses) {
    const clauseIdentifier = change.clauseIdentifier ?? change.clauseId;

    // Controls whose source clause is this clause.
    const impacted = controls.filter(
      (c) => c.sourceClause === change.clauseId || c.clauseIdentifier === clauseIdentifier
    );

    for (const ctrl of impacted) {
      const ctrlEvidence = evidence.filter((e) => e.controlId === ctrl.controlId);
      const originalDefinition = {
        sourceQuote: ctrl.sourceQuote,
        deadline: ctrl.deadline ? { ...ctrl.deadline } : undefined,
        acceptanceCriteria: ctrl.acceptanceCriteria.slice(),
        status: ctrl.status,
      };

      /* Recompile the contractual obligation itself from the amended clause. */
      const recompileKinds = new Set<string>([
        ChangeClassification.MODIFIES_REQUIREMENT,
        ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER,
        ChangeClassification.CHANGES_EXCEPTION_OR_CONDITION,
        ChangeClassification.CHANGES_EVIDENCE_STANDARD,
      ]);
      if (recompileKinds.has(change.classification)) {
        const matchingNewClause =
          newClauses.find((c) => (c.clauseIdentifier ?? c.clauseId) === clauseIdentifier) ??
          newClauses.find((c) => c.clauseId === change.clauseId);
        if (matchingNewClause) {
          const reExtract = input.reExtract ?? reExtractControl;
          let recompiled: Partial<Control> | undefined;
          try {
            recompiled = await reExtract(ctrl, matchingNewClause, newVersion);
          } catch {
            recompiled = undefined; // conservative human review, not no-effect
          }
          if (!applyRecompiled(ctrl, recompiled ?? {}, matchingNewClause, newVersion)) {
            markRecompilationFailed(
              ctrl,
              matchingNewClause,
              newVersion,
              recompiled === undefined
                ? "Automatic re-extraction failed to produce a grounded obligation for the amended clause."
                : "Automatic re-extraction did not provide verbatim source quotation, required action, acceptance criteria, or clause match."
            );
          }
        }
      }

      switch (change.classification) {
        case ChangeClassification.NO_MATERIAL_EFFECT: {
          // The clause text changed but the requirement did not. The control
          // and its evidence are evaluated and LEFT INTACT — no status
          // change, no invalidation, no remediation.
          evaluatedControls.push({
            controlId: ctrl.controlId,
            reason:
              `Clause ${clauseIdentifier} was edited in version ${newVersion.version}, but the change has no ` +
              `material effect on this control's requirement. The control and its evidence are untouched.`,
          });
          continue;
        }

        case ChangeClassification.CHANGES_EXCEPTION_OR_CONDITION: {
          // An exception or condition moved. We cannot tell from the text
          // alone whether it applies to this control, so the proof is NOT
          // destroyed — the control is flagged for a human to confirm
          // applicability, and the reason is recorded.
          affectedControls.push(ctrl.controlId);
          previousControlDefinitions[ctrl.controlId] = originalDefinition;
          ctrl.status = ControlStatus.CHANGE_REVIEW_REQUIRED;
          requiredRemediation.push(ctrl.controlId);
          humanDecisionRequired = true;
          evaluatedControls.push({
            controlId: ctrl.controlId,
            reason:
              `An exception or condition in clause ${clauseIdentifier} changed in version ${newVersion.version}. ` +
              `The existing evidence is retained, but a human must confirm that the exception does not apply ` +
              `to this control before the evidence can be relied upon.`,
          });
          ctrl.updatedAt = now();
          ctrl.amendmentImpactId = impactId;
          await uow.upsertControl(contractId, ctrl);
          break;
        }
      }

      affectedControls.push(ctrl.controlId);
      previousControlDefinitions[ctrl.controlId] = originalDefinition;

      switch (change.classification) {
        case ChangeClassification.REMOVES_REQUIREMENT: {
          ctrl.status = ControlStatus.SUPERSEDED;
          requiredRemediation.push(ctrl.controlId);
          humanDecisionRequired = true;
          for (const e of ctrlEvidence) {
            if (e.historicalValidity === EvidenceValidity.VALID) {
              e.historicalValidity = EvidenceValidity.SUPERSEDED;
              e.invalidationReason = `Clause ${clauseIdentifier} was removed from version ${newVersion.version}.`;
              e.invalidatedByImpactId = impactId;
              staleEvidence.push(e.evidenceId);
              await uow.appendEvidence(contractId, e);
            }
          }
          break;
        }

        case ChangeClassification.CHANGES_EVIDENCE_STANDARD: {
          ctrl.status = ControlStatus.CHANGE_REVIEW_REQUIRED;
          requiredRemediation.push(ctrl.controlId);
          humanDecisionRequired = true;
          for (const e of ctrlEvidence) {
            if (e.historicalValidity !== EvidenceValidity.SUPERSEDED) {
              e.historicalValidity = EvidenceValidity.STALE;
              e.invalidationReason = `The evidence standard for clause ${clauseIdentifier} changed in version ${newVersion.version}.`;
              e.invalidatedByImpactId = impactId;
              staleEvidence.push(e.evidenceId);
              await uow.appendEvidence(contractId, e);
            }
          }
          break;
        }

        case ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER: {
          // The deadline changed. Prior proof was verified against the OLD
          // deadline, so it cannot demonstrate the NEW one. The control's
          // substantive requirement is unchanged, so the control stays live
          // but needs re-verification.
          ctrl.status = ControlStatus.CHANGE_REVIEW_REQUIRED;
          humanDecisionRequired = true;
          requiredRemediation.push(ctrl.controlId);
          for (const e of ctrlEvidence) {
            if (e.historicalValidity === EvidenceValidity.VALID) {
              e.historicalValidity = EvidenceValidity.STALE;
              e.invalidationReason =
                `Evidence was verified against the previous deadline for clause ${clauseIdentifier}; ` +
                `version ${newVersion.version} changes that deadline, so this proof no longer demonstrates compliance.`;
              e.invalidatedByImpactId = impactId;
              staleEvidence.push(e.evidenceId);
              await uow.appendEvidence(contractId, e);
            }
          }
          break;
        }

        case ChangeClassification.MODIFIES_REQUIREMENT: {
          ctrl.status = ControlStatus.CHANGE_REVIEW_REQUIRED;
          requiredRemediation.push(ctrl.controlId);
          humanDecisionRequired = true;
          for (const e of ctrlEvidence) {
            if (e.historicalValidity === EvidenceValidity.VALID) {
              e.historicalValidity = EvidenceValidity.STALE;
              e.invalidationReason = `The requirement in clause ${clauseIdentifier} was substantively changed in version ${newVersion.version}.`;
              e.invalidatedByImpactId = impactId;
              staleEvidence.push(e.evidenceId);
              await uow.appendEvidence(contractId, e);
            }
          }
          break;
        }

        case ChangeClassification.INTRODUCES_REQUIREMENT: {
          requiredRemediation.push(ctrl.controlId);
          humanDecisionRequired = true;
          break;
        }
      }

      ctrl.updatedAt = now();
      ctrl.amendmentImpactId = impactId;
      await uow.upsertControl(contractId, ctrl);
    }
  }

  // Controls whose clause did not change at all. Explicitly recorded as
  // evaluated and untouched, with the reason. A control that appears in
  // neither bucket would be invisible, so this loop closes the set.
  const touchedClauses = new Set(changedClauses.map((c) => c.clauseIdentifier ?? c.clauseId));
  for (const ctrl of controls) {
    if (affectedControls.includes(ctrl.controlId)) continue;
    if (evaluatedControls.some((e) => e.controlId === ctrl.controlId)) continue;
    const key = ctrl.clauseIdentifier ?? ctrl.sourceClause;
    if (touchedClauses.has(key)) continue;
    evaluatedControls.push({
      controlId: ctrl.controlId,
      reason: `Clause ${key} was not changed by this amendment. The control and its evidence are untouched.`,
    });
  }

  const impact: AmendmentImpact = {
    impactId,
    contractId,
    priorVersion: priorVersion.version,
    newVersion: newVersion.version,
    changedClauses,
    affectedControls: [...new Set(affectedControls)],
    evaluatedControls,
    staleEvidence: [...new Set(staleEvidence)],
    requiredRemediation: [...new Set(requiredRemediation)],
    humanDecisionRequired,
    auditTimestamp: now(),
    previousControlDefinitions,
  };

  await uow.appendImpact(contractId, impact);

  uow.addContractAudit(
    contractId,
    auditEntry("compare_contract_versions", actor, "amendment", impactId, {
      priorVersion: priorVersion.version,
      newVersion: newVersion.version,
      affectedControls: impact.affectedControls.length,
      staleEvidence: impact.staleEvidence.length,
      humanDecisionRequired,
    })
  );

  return {
    contractId,
    priorVersion: priorVersion.version,
    newVersion: newVersion.version,
    impact,
  };
}

/**
 * Get the full amendment impact view: impact record, controls, stale evidence
 * and linked Jira issues.
 *
 * The impact record is read from the committed aggregate, so what is shown is
 * exactly what was written — never a recomputed guess.
 */

/* ------------------------------------------------------------------ */
/* Human amendment decisions                                           */
/* ------------------------------------------------------------------ */

export interface AmendmentDecisionInput {
  impactId: string;
  decision: "APPROVED" | "REJECTED" | "PENDING";
  reason?: string;
}

/**
 * Record an explicitly authenticated human decision on an amendment's
 * consequential impact. `actor` must come from server-side authenticated
 * invocation context. A rejection or reopening records history; prior stale
 * invalidations and prior receipts are not silently erased.
 */
export async function recordAmendmentDecision(
  input: AmendmentDecisionInput,
  uow: UnitOfWork,
  actor: string
): Promise<{ impactId: string; humanDecision: "APPROVED" | "REJECTED" | "PENDING"; decidedBy: string }> {
  if (!actor || actor === "system" || actor.trim().length === 0) {
    throw new Error("An authenticated human identity is required to decide an amendment");
  }
  if (input.decision === "REJECTED" && !(input.reason && input.reason.trim().length > 0)) {
    throw new Error("A reason is required when rejecting an amendment impact");
  }

  const impact = await uow.findImpactAnywhere(input.impactId);
  if (!impact) throw new Error(`Amendment impact ${input.impactId} not found`);

  const timestamp = now();
  impact.humanDecision = input.decision;
  impact.humanDecisionBy = actor;
  impact.humanDecisionAt = timestamp;
  impact.humanDecisionReason = input.reason?.trim() || undefined;
  await uow.appendImpact(impact.contractId, impact);

  uow.addContractAudit(
    impact.contractId,
    auditEntry("amendment_decision", actor, "amendment", impact.impactId, {
      decision: input.decision,
      reason: input.reason?.trim() || undefined,
      affectedControls: impact.affectedControls,
      staleEvidence: impact.staleEvidence,
      decidedBy: actor,
      decidedAt: timestamp,
    }, timestamp)
  );

  return { impactId: impact.impactId, humanDecision: impact.humanDecision, decidedBy: actor };
}


export async function getAmendmentImpact(
  impactId: string,
  uow: UnitOfWork,
  jira: { getIssue: (key: string) => Promise<{ key: string; status: string } | null> }
): Promise<GetAmendmentImpactResult> {
  const impact = await uow.findImpactAnywhere(impactId);
  if (!impact) {
    throw new Error(`Amendment impact ${impactId} not found`);
  }

  const allControls = await uow.listControlsByContract(impact.contractId);
  const controls = allControls.filter(
    (c) => impact.affectedControls.includes(c.controlId) || impact.evaluatedControls.some((e) => e.controlId === c.controlId)
  );

  const allEvidence = await uow.listEvidenceByContract(impact.contractId);
  const staleEvidence = allEvidence.filter((e) => impact.staleEvidence.includes(e.evidenceId));

  const linkedJiraIssues: GetAmendmentImpactResult["linkedJiraIssues"] = [];
  for (const control of controls) {
    for (const issueKey of control.linkedJiraIssueIds) {
      let status = "UNKNOWN";
      try {
        const issue = await jira.getIssue(issueKey);
        if (issue && "key" in issue) status = issue.status;
      } catch {
        // A Jira outage must not hide the impact record.
      }
      linkedJiraIssues.push({ issueKey, controlId: control.controlId, status });
    }
  }

  return { impact, controls, staleEvidence, linkedJiraIssues };
}

/* ------------------------------------------------------------------ */
/* LLM-backed change classification                                   */
/* ------------------------------------------------------------------ */

export async function classifyChange(oldText: string, newText: string): Promise<ChangeClassification> {
  const result = await llm.completeJson<{ classification: string; reason: string }>(
    [
      {
        role: "system",
        content:
          "Classify the semantic change between an old contract clause and a new one. " +
          "Return one of: MODIFIES_REQUIREMENT, INTRODUCES_REQUIREMENT, REMOVES_REQUIREMENT, " +
          "CHANGES_DEADLINE_OR_TRIGGER, CHANGES_EVIDENCE_STANDARD, CHANGES_EXCEPTION_OR_CONDITION, NO_MATERIAL_EFFECT. " +
          "Use CHANGES_DEADLINE_OR_TRIGGER when only a time period or triggering event changed but the " +
          "underlying obligation is the same. Use NO_MATERIAL_EFFECT when the change is cosmetic.",
      },
      {
        role: "user",
        content: `OLD: ${oldText}\nNEW: ${newText}`,
      },
    ],
    { temperature: 0.1, maxTokens: 300 }
  );

  if (!result.ok) {
    // Truthful failure: treat as needing human review, not "no effect".
    return ChangeClassification.MODIFIES_REQUIREMENT;
  }

  const c = String(result.data.classification ?? "").toUpperCase();
  switch (c) {
    case "MODIFIES_REQUIREMENT": return ChangeClassification.MODIFIES_REQUIREMENT;
    case "INTRODUCES_REQUIREMENT": return ChangeClassification.INTRODUCES_REQUIREMENT;
    case "REMOVES_REQUIREMENT": return ChangeClassification.REMOVES_REQUIREMENT;
    case "CHANGES_DEADLINE_OR_TRIGGER": return ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER;
    case "CHANGES_EVIDENCE_STANDARD": return ChangeClassification.CHANGES_EVIDENCE_STANDARD;
    case "CHANGES_EXCEPTION_OR_CONDITION": return ChangeClassification.CHANGES_EXCEPTION_OR_CONDITION;
    case "NO_MATERIAL_EFFECT": return ChangeClassification.NO_MATERIAL_EFFECT;
    default: return ChangeClassification.MODIFIES_REQUIREMENT;
  }
}

function describeImpact(classification: ChangeClassification): string {
  switch (classification) {
    case ChangeClassification.MODIFIES_REQUIREMENT:
      return "The requirement was substantively altered. Existing controls and evidence must be re-evaluated.";
    case ChangeClassification.INTRODUCES_REQUIREMENT:
      return "A new obligation is introduced with no prior equivalent.";
    case ChangeClassification.REMOVES_REQUIREMENT:
      return "The obligation was removed; prior controls are superseded.";
    case ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER:
      return "The deadline or trigger changed. The substantive requirement is unchanged, but prior proof was verified against the old deadline and must be re-verified.";
    case ChangeClassification.CHANGES_EVIDENCE_STANDARD:
      return "The evidence standard changed; prior proof may be incompatible.";
    case ChangeClassification.CHANGES_EXCEPTION_OR_CONDITION:
      return "An exception or condition changed; applicability of the obligation may shift.";
    default:
      return "No material effect on existing controls.";
  }
}
