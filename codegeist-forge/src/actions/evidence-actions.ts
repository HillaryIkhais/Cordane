/**
 * Cordane — Contract Control
 * Actions: submit_control_evidence, verify_control_evidence
 *
 * Evidence verification is distinct from task completion. A Jira DONE status
 * never automatically means VERIFIED.
 *
 * Every result includes a human-readable reason. High-impact decisions
 * require a human approval gate. The evidence record, the control status and
 * the audit entry are committed as one transaction.
 */

import {
  VerificationOutcome,
  ControlStatus,
  EvidenceValidity,
  EvidenceType,
  type Evidence,
  type Control,
  type SubmitEvidenceResult,
  type VerifyEvidenceResult,
  CriterionAssessment,
} from "../types";
import { createHash as _createHash } from "node:crypto";
import { evidenceId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";
import { assessCriteriaDeterministic, checkOperatingEffectiveness } from "./deterministic-verifier";
import type { ScopeVerificationOutcome } from "../types";

export interface SubmitEvidenceInput {
  controlId: string;
  evidenceReference: string;
  evidenceType: EvidenceType;
  submitter: string;
  contractVersion: string;
  /** Actual readable evidence content. Without it, verification cannot pass. */
  evidenceContent?: string;
  /** Source content type, e.g. text/plain, text/markdown. */
  contentType?: string;
  /** Explicit source in addition to evidenceReference (document/log/system URL). */
  evidenceSource?: string;
  /** CONTROL_DESIGN vs OPERATING_EFFECTIVENESS vs UNSPECIFIED. */
  evidenceScope?: import("../types").EvidenceScope;
}

/** No evidence content is silently truncated. */
export const EVIDENCE_CONTENT_MAX_BYTES = 64 * 1024;

export function sha256Content(text: string): string {
  return _createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Submit evidence for a control. Does not verify — it records the submission
 * with an explicit "not yet verified" outcome. Content, when provided, is
 * stored in full; oversized content is rejected, never truncated.
 */
export async function submitControlEvidence(
  input: SubmitEvidenceInput,
  uow: UnitOfWork,
  actor: string
): Promise<SubmitEvidenceResult> {
  const control = await findControl(uow, input.controlId);
  if (!control) {
    throw new Error(`Control ${input.controlId} not found`);
  }
  if (!input.evidenceReference || input.evidenceReference.trim().length === 0) {
    throw new Error("evidenceReference is required");
  }

  const evidenceContent = input.evidenceContent; // store verbatim, never truncate
  const hasContent = typeof evidenceContent === "string" && evidenceContent.trim().length > 0;
  if (hasContent) {
    const byteLength = Buffer.byteLength(evidenceContent!, "utf8");
    if (byteLength > EVIDENCE_CONTENT_MAX_BYTES) {
      throw new Error(
        `evidenceContent is ${byteLength} bytes, over the ${EVIDENCE_CONTENT_MAX_BYTES} byte limit. Nothing was truncated.`
      );
    }
  }

  const timestamp = now();
  const evidence: Evidence = {
    evidenceId: evidenceId(input.controlId, `${input.submitter}${timestamp}`),
    controlId: input.controlId,
    evidenceReference: input.evidenceReference,
    evidenceType: input.evidenceType,
    submitter: input.submitter,
    submittedAt: timestamp,
    contractVersion: input.contractVersion,
    verificationOutcome: VerificationOutcome.INSUFFICIENT_EVIDENCE,
    reason: hasContent
      ? "Evidence content submitted; awaiting criterion-level verification against the current control"
      : "Only an evidence reference was submitted. Content verification is unavailable; nothing can be VERIFIED.",
    historicalValidity: EvidenceValidity.VALID,
    evidenceScope: input.evidenceScope ?? "UNSPECIFIED",
    evidenceSource: input.evidenceSource ?? input.evidenceReference,
    ...(hasContent
      ? {
          evidenceContent: evidenceContent!,
          contentHash: sha256Content(evidenceContent!),
          contentType: input.contentType ?? "text/plain",
          contentExtractionState: "COMPLETED" as const,
        }
      : { contentExtractionState: "UNAVAILABLE" as const }),
  };

  await uow.appendEvidence(control.contractId, evidence);
  uow.addContractAudit(
    control.contractId,
    auditEntry("submit_evidence", actor, "evidence", evidence.evidenceId, {
      controlId: input.controlId,
      contractVersion: input.contractVersion,
      evidenceType: input.evidenceType,
      evidenceReference: input.evidenceReference,
      contentProvided: hasContent,
      contentHash: evidence.contentHash,
      contentType: evidence.contentType,
      contentLengthBytes: hasContent ? Buffer.byteLength(evidenceContent!, "utf8") : 0,
    }, timestamp)
  );

  return { evidenceId: evidence.evidenceId, controlId: input.controlId };
}

export interface VerifyEvidenceInput {
  evidenceId: string;
  /** Reviewer identity is supplied by authenticated server context, not trusted from the agent. */
  reviewer: string;
}

export type CriterionAssessmentResult = import("../types").CriterionVerification;
export type CriterionAssessmentKind = import("../types").CriterionAssessment;

export interface EvidenceAssessorInput {
  control: Control;
  evidenceText: string;
  evidenceReference: string;
  criteria: string[];
}

/**
 * Content-aware assessor. Production uses explicitly checkable deterministic
 * rules; tests may inject an isolated assessor. The output is re-validated:
 * SUPPORTED requires a verbatim excerpt from evidenceText. Unassessable or
 * ambiguous evidence fails closed.
 */
export type EvidenceAssessor = (
  input: EvidenceAssessorInput
) => Promise<CriterionAssessmentResult[]>;

export interface VerifyEvidenceOptions {
  assess?: EvidenceAssessor;
}

/* ------------------------------------------------------------------ */
/* Criterion-level verification                                        */
/* ------------------------------------------------------------------ */

const CRITERION_ASSESSMENTS = ["SUPPORTED", "NOT_SUPPORTED", "AMBIGUOUS", "NOT_ASSESSED"] as const;

function validateCriterionAssessments(
  raw: unknown,
  criteria: string[],
  evidenceText: string
): CriterionAssessmentResult[] {
  const rawList = Array.isArray(raw) ? raw : [];
  const rawCriteria =
    rawList.length > 0
      ? rawList
      : (rawList as any); // shape validation happens below

  const list = Array.isArray(rawCriteria) ? rawCriteria : [];

  return criteria.map((criterion) => {
    const match = list.find(
      (item: any) =>
        typeof item?.criterion === "string" &&
        item.criterion.trim() === criterion.trim()
    );

    if (!match) {
      return {
        criterion,
        assessment: CriterionAssessment.NOT_ASSESSED,
        explanation: "The content assessor did not return an assessment for this criterion.",
      };
    }

    const assessment = CRITERION_ASSESSMENTS.includes(match.assessment)
      ? match.assessment
      : CriterionAssessment.NOT_ASSESSED;

    const supportingExcerpt =
      typeof match.supportingExcerpt === "string" ? match.supportingExcerpt : "";

    const explanation =
      typeof match.explanation === "string" && match.explanation.trim().length > 0
        ? match.explanation
        : "No explanation was provided.";

    if (assessment === CriterionAssessment.SUPPORTED) {
      if (!supportingExcerpt || !evidenceText.includes(supportingExcerpt)) {
        return {
          criterion,
          assessment: CriterionAssessment.NOT_ASSESSED,
          explanation:
            `A supporting excerpt was proposed but could not be found verbatim in the evidence. ` +
            `The criterion is not supported. (Proposed excerpt withheld.) ${explanation}`,
          excerptRejected: true,
        };
      }
      return {
        criterion,
        assessment: CriterionAssessment.SUPPORTED,
        supportingExcerpt,
        explanation,
      };
    }

    return { criterion, assessment, explanation };
  });
}

export { assessCriteriaDeterministic } from "./deterministic-verifier";

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

/**
 * Verify submitted evidence against the current control acceptance criteria,
 * assessing ACTUAL EVIDENCE CONTENT, not merely a non-empty reference.
 *
 * Ordered rules:
 *   1. Missing evidence reference        -> INSUFFICIENT_EVIDENCE
 *   2. Evidence against another control  -> REJECTED
 *   3. Evidence on an obsolete version   -> STALE
 *   4. Control superseded or stale       -> STALE
 *   5. No readable evidence content      -> INSUFFICIENT_EVIDENCE
 *   6. No acceptance criteria            -> INSUFFICIENT_EVIDENCE
 *   7. Content assessment: any unsupported/unassessed criterion -> not verified
 *      any ambiguous criterion -> REQUIRES_HUMAN_REVIEW
 *   8. HIGH/CRITICAL + no recorded human approval -> REQUIRES_HUMAN_REVIEW
 *   9. Otherwise                         -> VERIFIED
 *
 * The first failure is reported. Nothing is fabricated; verifier errors return
 * REQUIRES_HUMAN_REVIEW / NOT_ASSESSED, never VERIFIED. A Jira issue marked
 * DONE is never consulted. A caller-supplied boolean can never bypass the
 * high-risk human approval gate; approval is a recorded event.
 */
export async function verifyControlEvidence(
  input: VerifyEvidenceInput,
  uow: UnitOfWork,
  actor: string,
  options: VerifyEvidenceOptions = {}
): Promise<VerifyEvidenceResult> {
  const evidence = await findEvidence(uow, input.evidenceId);
  if (!evidence) throw new Error(`Evidence ${input.evidenceId} not found`);
  const control = await findControl(uow, evidence.controlId);
  if (!control) throw new Error(`Control ${evidence.controlId} not found`);

  const contract = await uow.getContract(control.contractId);
  const currentContractVersion = contract?.currentVersion ?? control.sourceVersion;

  let outcome: VerificationOutcome | undefined;
  let reason: string | undefined;
  let criterionAssessments: CriterionAssessmentResult[] = evidence.criterionAssessments ?? [];

  if (!evidence.evidenceReference || evidence.evidenceReference.trim().length === 0) {
    outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
    reason = "No evidence reference provided";
  } else if (control.recompilationState === "REQUIRES_MAPPING_REVIEW" || control.recompilationState === "RECOMPILATION_FAILED") {
    outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
    reason =
      `Control ${control.controlId} amendment recompilation failed or is incomplete (` +
      `${control.recompilationState}); the new obligation, source quotation, deadline and acceptance ` +
      `criteria must be explicitly remapped and reviewed before evidence can be verified against the new version. ` +
      `${control.recompilationError ?? ""}`;
  } else if (evidence.controlId !== control.controlId) {
    outcome = VerificationOutcome.REJECTED;
    reason = `Evidence is attached to control ${evidence.controlId}, not ${control.controlId}`;
  } else if (evidence.contractVersion !== control.sourceVersion) {
    outcome = VerificationOutcome.STALE;
    reason = `Evidence was submitted against version ${evidence.contractVersion} but the control applies to version ${control.sourceVersion}`;
    evidence.historicalValidity = EvidenceValidity.STALE;
  } else if (control.status === ControlStatus.SUPERSEDED || control.status === ControlStatus.STALE) {
    outcome = VerificationOutcome.STALE;
    reason = `Control ${control.controlId} is ${control.status}; evidence cannot be verified against it`;
    evidence.historicalValidity = EvidenceValidity.STALE;
  }

  /* Consequential amendment changes require explicitly recorded human decision. */
  if (outcome === undefined && control.amendmentImpactId) {
    const impacts = await uow.listAmendmentImpactsByContract(control.contractId);
    const impact = impacts.find(
      (i) => i.impactId === control.amendmentImpactId && i.affectedControls.includes(control.controlId)
    );
    if (impact?.humanDecisionRequired && impact.humanDecision !== "APPROVED") {
      outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
      reason =
        `Amendment ${impact.impactId} has consequential changes; humanDecisionRequired=true. ` +
        `Verification requires an authenticated human amendment decision of APPROVED; ` +
        `currently ${impact.humanDecision ?? "PENDING"}.`;
    } else if (impact?.humanDecision === "REJECTED") {
      outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
      reason = `Amendment ${impact.impactId} was rejected by ${impact.humanDecisionBy ?? "a human reviewer"}; re-open or approve before verification.`;
    }
  }

  if (outcome === undefined) {
    const evidenceText = evidence.evidenceContent;
    if (evidence.contentExtractionState !== undefined && evidence.contentExtractionState !== "COMPLETED") {
      outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
      reason = `Evidence content extraction status is ${evidence.contentExtractionState}; readable evidence content is required.`;
    } else if (typeof evidenceText !== "string" || evidenceText.trim().length === 0) {
      outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
      reason =
        `Only an evidence reference was provided; no readable evidence content is available. ` +
        `A reference alone cannot prove fulfilment.`;
    } else if (evidence.contentHash && evidence.contentHash !== sha256Content(evidenceText)) {
      outcome = VerificationOutcome.REJECTED;
      reason = "Evidence content does not match its recorded content hash; it cannot be verified.";
    } else if (control.acceptanceCriteria.length === 0) {
      outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
      reason = `Control ${control.controlId} has no acceptance criteria, so fulfilment cannot be determined`;
    } else {
      const criteria = control.acceptanceCriteria.map((c) => c.trim()).filter((c) => c.length > 0);
      if (criteria.length === 0) {
        outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
        reason = `Control ${control.controlId} has no non-empty acceptance criteria`;
      } else {
        try {
          const assess = options.assess ?? assessCriteriaDeterministic;
          const raw = await assess({
            control,
            evidenceText,
            evidenceReference: evidence.evidenceReference,
            criteria,
          });
          criterionAssessments = validateCriterionAssessments(raw, criteria, evidenceText);
        } catch (err: any) {
          criterionAssessments = criteria.map((criterion) => ({
            criterion,
            assessment: CriterionAssessment.NOT_ASSESSED,
            explanation: `Evidence content assessment failed truthfully: ${err?.message ?? String(err)}`,
          }));
        }

        const unsupported = criterionAssessments.filter((c) => c.assessment === CriterionAssessment.NOT_SUPPORTED);
        const unassessed = criterionAssessments.filter((c) => c.assessment === CriterionAssessment.NOT_ASSESSED);
        const ambiguous = criterionAssessments.filter((c) => c.assessment === CriterionAssessment.AMBIGUOUS);
        const supported = criterionAssessments.filter((c) => c.assessment === CriterionAssessment.SUPPORTED);
        const failing = criterionAssessments.filter((c) => c.assessment !== CriterionAssessment.SUPPORTED);

        if (supported.length !== criteria.length) {
          if (unsupported.length === 0 && unassessed.length === 0 && ambiguous.length > 0) {
            outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
            reason =
              `${ambiguous.length} mandatory criterion(s) are ambiguous and require human review: ` +
              ambiguous.map((c) => c.criterion).join("; ");
          } else if (ambiguous.length === 1 && unsupported.length === 0 && unassessed.length === 0) {
            outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
            reason = `Ambiguous criterion requires human review.`;
          } else {
            outcome = unsupported.length > 0 ? VerificationOutcome.REJECTED : VerificationOutcome.INSUFFICIENT_EVIDENCE;
            reason =
              `Not every mandatory criterion has adequate support. ` +
              failing.map((c) => `[${c.assessment}] ${c.criterion} — ${c.explanation}`).join(" ");
          }
        } else {
          const evidenceScope = evidence.evidenceScope ?? "UNSPECIFIED";
          const operating =
            evidenceScope === "OPERATING_EFFECTIVENESS"
              ? checkOperatingEffectiveness(control, evidenceText, criteria)
              : undefined;

          if (operating && !operating.ok) {
            const contradictoryOrAmbiguous = operating.kind === "CONTRADICTORY";
            outcome = contradictoryOrAmbiguous
              ? VerificationOutcome.REQUIRES_HUMAN_REVIEW
              : operating.kind === "PROCEDURE_ONLY"
                ? VerificationOutcome.INSUFFICIENT_EVIDENCE
                : VerificationOutcome.REJECTED;
            reason = `OPERATING_EFFECTIVENESS cannot be verified: ${operating.reason}`;
          } else {
            const requiresHuman = control.riskLevel === "HIGH" || control.riskLevel === "CRITICAL";
            if (requiresHuman) {
              const approval = evidence.humanApproval;
              const approved =
                approval?.decision === "APPROVED" &&
                !!approval.approvedBy &&
                approval.contractVersion === evidence.contractVersion &&
                approval.evidenceContentHash === sha256Content(evidenceText) &&
                !!approval.approvedAt;
              if (!approved) {
                outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
                reason =
                  `Control ${control.controlId} is ${control.riskLevel} risk. All mandatory criteria have ` +
                  `supporting evidence, but an explicitly recorded human approval for THIS evidence and version ` +
                  `is required before it can be verified.`;
              } else {
                outcome = VerificationOutcome.VERIFIED;
                reason =
                  `All ${criteria.length} mandatory criteria are supported by grounded excerpts; ` +
                  `human approval recorded by ${approval!.approvedBy} at ${approval!.approvedAt}. ` +
                  `Control ${control.controlId} verified at version ${evidence.contractVersion}.`;
              }
            } else {
              outcome = VerificationOutcome.VERIFIED;
              reason =
                `All ${criteria.length} mandatory criteria are supported by grounded excerpts in the submitted ` +
                `evidence. Control ${control.controlId} verified at version ${currentContractVersion}.`;
            }
          }
        }
      }
    }
  }

  const finalOutcome = outcome ?? VerificationOutcome.REQUIRES_HUMAN_REVIEW;
  const finalReason = reason ?? "Verification could not be completed; human review required.";
  const timestamp = now();
  const evidenceScope = evidence.evidenceScope ?? "UNSPECIFIED";
  const scopeOutcome = deriveScopeOutcome(finalOutcome, evidenceScope, criterionAssessments);

  evidence.verificationOutcome = finalOutcome;
  evidence.reason = finalReason;
  evidence.reviewer = input.reviewer;
  evidence.reviewedAt = timestamp;
  evidence.criterionAssessments = criterionAssessments;
  if (finalOutcome === VerificationOutcome.VERIFIED) {
    evidence.verificationSnapshot = {
      contractId: control.contractId,
      contractVersion: evidence.contractVersion,
      sourceVersion: control.sourceVersion,
      sourceClause: control.sourceClause,
      clauseIdentifier: control.clauseIdentifier,
      sourceQuote: control.sourceQuote,
      requiredAction: control.requiredAction,
      acceptanceCriteria: control.acceptanceCriteria.slice(),
      triggerOrCondition: control.triggerOrCondition,
      deadline: control.deadline ? { ...control.deadline } : undefined,
      verificationTimestamp: timestamp,
      reviewer: input.reviewer,
      evidenceContentHash: evidence.contentHash ?? (evidence.evidenceContent ? sha256Content(evidence.evidenceContent) : undefined),
      evidenceReference: evidence.evidenceReference,
      evidenceType: evidence.evidenceType,
      evidenceSource: evidence.evidenceSource ?? evidence.evidenceReference,
      submitter: evidence.submitter,
      submittedAt: evidence.submittedAt,
      contentType: evidence.contentType,
      evidenceScope,
      scopeOutcome,
      humanApproval: evidence.humanApproval ? { ...evidence.humanApproval } : undefined,
    };
  }
  await uow.appendEvidence(control.contractId, evidence);

  if (finalOutcome === VerificationOutcome.VERIFIED) control.status = ControlStatus.VERIFIED;
  else if (finalOutcome === VerificationOutcome.STALE) control.status = ControlStatus.STALE;
  else if (finalOutcome === VerificationOutcome.REJECTED) control.status = ControlStatus.ACTIVE;
  // REQUIRES_HUMAN_REVIEW leaves the control's own status untouched; the
  // evidence records that it cannot proceed without human action.
  control.updatedAt = timestamp;
  await uow.upsertControl(control.contractId, control);

  uow.addContractAudit(
    control.contractId,
    auditEntry("verify_evidence", actor, "evidence", evidence.evidenceId, {
      controlId: control.controlId,
      outcome: finalOutcome,
      reason: finalReason,
      reviewer: input.reviewer,
      criterionAssessments: criterionAssessments.map((c) => ({
        criterion: c.criterion,
        assessment: c.assessment,
        excerptRejected: c.excerptRejected ?? false,
      })),
    }, timestamp)
  );

  return {
    evidenceId: input.evidenceId,
    controlId: evidence.controlId,
    outcome: finalOutcome,
    reason: finalReason,
    controlStatus: control.status,
    evidenceScope,
    operatingEffectivenessVerified:
      finalOutcome === VerificationOutcome.VERIFIED && evidenceScope === "OPERATING_EFFECTIVENESS",
    scopeOutcome,
  };
}

function deriveScopeOutcome(
  outcome: VerificationOutcome,
  evidenceScope: import("../types").EvidenceScope,
  assessments: CriterionAssessmentResult[]
): ScopeVerificationOutcome {
  if (outcome === VerificationOutcome.VERIFIED) {
    if (evidenceScope === "CONTROL_DESIGN") return "DESIGN_ALIGNED";
    if (evidenceScope === "OPERATING_EFFECTIVENESS") return "OPERATING_EVIDENCED";
    return "NOT_EVIDENCED";
  }
  if (outcome === VerificationOutcome.REQUIRES_HUMAN_REVIEW) return "NEEDS_HUMAN_REVIEW";
  if (assessments.some((a) => a.assessment === CriterionAssessment.AMBIGUOUS)) return "NEEDS_HUMAN_REVIEW";
  if (evidenceScope === "OPERATING_EFFECTIVENESS" && outcome === VerificationOutcome.REJECTED) return "OPERATING_GAP";
  return "NOT_EVIDENCED";
}

/* ------------------------------------------------------------------ */
/* Human approval                                                      */
/* ------------------------------------------------------------------ */

export interface ApproveVerificationInput {
  evidenceId: string;
  approvalScope?: string;
}

/**
 * Record an explicitly authenticated human approval event. `actor` comes from
 * server-side invocation context; callers cannot supply a reviewer identity,
 * a boolean flag, or a fabricated approval. Fails closed without an identity.
 */
export async function approveControlVerification(
  input: ApproveVerificationInput,
  uow: UnitOfWork,
  actor: string
): Promise<{ evidenceId: string; approvedBy: string; approvedAt: string }> {
  if (!actor || actor === "system" || actor.trim().length === 0) {
    throw new Error("An authenticated human identity is required to approve verification");
  }

  const evidence = await findEvidence(uow, input.evidenceId);
  if (!evidence) throw new Error(`Evidence ${input.evidenceId} not found`);
  const control = await findControl(uow, evidence.controlId);
  if (!control) throw new Error(`Control ${evidence.controlId} not found`);

  const timestamp = now();
  const contentHash = evidence.contentHash ?? (evidence.evidenceContent ? sha256Content(evidence.evidenceContent) : "");
  if (!contentHash) {
    throw new Error("Cannot approve verification without readable evidence content");
  }

  evidence.humanApproval = {
    approvedBy: actor,
    approvedAt: timestamp,
    decision: "APPROVED",
    contractVersion: evidence.contractVersion,
    evidenceContentHash: contentHash,
    approvalScope: input.approvalScope ?? "criterion-level review of submitted evidence against current acceptance criteria",
  };
  await uow.appendEvidence(control.contractId, evidence);

  uow.addContractAudit(
    control.contractId,
    auditEntry("approve_verification", actor, "evidence", evidence.evidenceId, {
      controlId: control.controlId,
      decision: "APPROVED",
      evidenceContentHash: contentHash,
      contractVersion: evidence.contractVersion,
      approvalScope: evidence.humanApproval.approvalScope,
    }, timestamp)
  );

  return { evidenceId: evidence.evidenceId, approvedBy: actor, approvedAt: timestamp };
}

/* ------------------------------------------------------------------ */
/* Lookups                                                            */
/* ------------------------------------------------------------------ */

/**
 * Find a control by id.
 *
 * Controls live in a per-contract aggregate, so the lookup has to discover
 * which contract owns the control. The store resolves this from the contract
 * index and from any aggregate the current unit of work has already staged.
 */
export async function findControl(
  uow: UnitOfWork,
  controlId: string,
  contractId?: string
): Promise<Control | undefined> {
  if (contractId) {
    const found = await uow.getControl(contractId, controlId);
    if (found) return found;
  }
  return uow.findControlAnywhere(controlId);
}

export async function findEvidence(
  uow: UnitOfWork,
  evidenceId: string,
  contractId?: string
): Promise<Evidence | undefined> {
  if (contractId) {
    const found = await uow.getEvidence(contractId, evidenceId);
    if (found) return found;
  }
  return uow.findEvidenceAnywhere(evidenceId);
}
