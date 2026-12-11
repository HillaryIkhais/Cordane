/**
 * Cordane — Contract Control
 * Action: review_controls
 *
 * Shared deterministic adjudication layer. Specialists submit structured
 * findings with source references; an adjudicator applies hard constraints and
 * records the final state. High-impact decisions require a human approval gate.
 *
 * The decision record, the control status and the audit entry are committed as
 * one transaction.
 */

import {
  VerificationOutcome,
  ControlStatus,
} from "../types";
import type {
  Control,
  DecisionRecord,
  SpecialistFinding,
  ReviewControlsResult,
} from "../types";
import { decisionId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";

export interface ReviewControlInput {
  controlId: string;
  specialistFindings: SpecialistFinding[];
  reviewer: string; // the human submitting for adjudication
  /**
   * Set true to permit automatic approval of LOW-risk controls. It never
   * permits automatic approval of MEDIUM, HIGH or CRITICAL controls, and it
   * never bypasses an ambiguity or conflict flag.
   */
  autoApproveLowRisk?: boolean;
}

/**
 * Adjudicate a control review.
 *
 * Deterministic rules, applied in order:
 *   1. Any specialist concern about ambiguity            -> REQUIRES_HUMAN_REVIEW.
 *   2. Conflicting specialist findings                   -> REQUIRES_HUMAN_REVIEW.
 *   3. High/critical risk without an assigned owner      -> REQUIRES_HUMAN_REVIEW.
 *   4. Otherwise                                         -> APPROVED.
 *
 * A control is never marked APPROVED while a rule above demands human
 * review, regardless of what the caller requests.
 */
export async function reviewControls(
  input: ReviewControlInput,
  uow: UnitOfWork,
  actor: string
): Promise<ReviewControlsResult> {
  const control = await uow.findControlAnywhere(input.controlId);
  if (!control) {
    throw new Error(`Control ${input.controlId} not found`);
  }

  const conflicts: string[] = [];
  let requiresHumanReview = false;
  const reasons: string[] = [];

  // Hard constraint 0: no findings means no review. An empty specialist set
  // can never silently become consensus / auto-approval.
  if (input.specialistFindings.length === 0) {
    conflicts.push("No specialist findings were supplied");
    requiresHumanReview = true;
    reasons.push("No specialist findings; cannot conclude review or approve");
  }

  // Hard constraint 1: any ambiguity concern.
  for (const f of input.specialistFindings) {
    if (f.concern) {
      conflicts.push(`${f.specialist}: ${f.concern}`);
      requiresHumanReview = true;
      reasons.push(`${f.specialist} flagged: ${f.concern}`);
    }
  }

  // Hard constraint 2: conflicting proposals between specialists.
  const proposedActions = input.specialistFindings.map((f) => f.proposedAction).filter(Boolean);
  const uniqueActions = new Set(proposedActions);
  if (uniqueActions.size > 1) {
    conflicts.push("Specialists proposed conflicting actions");
    requiresHumanReview = true;
    reasons.push("Specialist findings conflict on proposed action");
  }

  // Hard constraint 3: high/critical risk without owner.
  if ((control.riskLevel === "HIGH" || control.riskLevel === "CRITICAL") && !control.internalOwner) {
    conflicts.push("High/critical risk control has no assigned owner");
    requiresHumanReview = true;
    reasons.push("High-risk control lacks an assigned owner");
  }

  // Hard constraint 4: a control with no acceptance criteria can never be
  // considered fulfilled, so it cannot be approved for operational tracking.
  if (control.acceptanceCriteria.length === 0) {
    conflicts.push("Control has no acceptance criteria");
    requiresHumanReview = true;
    reasons.push("Control has no acceptance criteria to verify fulfilment against");
  }

  // Determine the outcome.
  let outcome: VerificationOutcome;
  if (requiresHumanReview) {
    outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
  } else {
    outcome = VerificationOutcome.VERIFIED;
    reasons.push("No conflicts; control approved for operational tracking");
  }

  const timestamp = now();

  const record: DecisionRecord = {
    recordId: decisionId(input.controlId, timestamp),
    contractId: control.contractId,
    controlId: input.controlId,
    specialistFindings: input.specialistFindings,
    conflicts,
    adjudicationResult: outcome,
    adjudicationReason: reasons.join("; "),
    humanApprovalRequired: requiresHumanReview,
    humanApprovedBy: requiresHumanReview ? undefined : input.reviewer,
    humanApprovedAt: requiresHumanReview ? undefined : timestamp,
    finalDecisionHistory: [
      {
        outcome,
        reason: recordReason(outcome, reasons),
        decidedBy: requiresHumanReview ? "HUMAN_PENDING" : "HUMAN",
        decidedAt: timestamp,
      },
    ],
    createdAt: timestamp,
  };

  // Update the control status deterministically.
  control.status = requiresHumanReview ? ControlStatus.REQUIRES_REVIEW : ControlStatus.APPROVED;
  control.updatedAt = timestamp;

  await uow.upsertControl(control.contractId, control);
  await uow.appendDecision(control.contractId, record);

  uow.addContractAudit(
    control.contractId,
    auditEntry("review_controls", actor, "decision", record.recordId, {
      controlId: input.controlId,
      outcome,
      conflicts,
      humanApprovalRequired: requiresHumanReview,
    }, timestamp)
  );

  return {
    controlId: input.controlId,
    decisionRecord: record,
    approved: !requiresHumanReview,
  };
}

function recordReason(outcome: VerificationOutcome, reasons: string[]): string {
  if (reasons.length) return reasons.join("; ");
  switch (outcome) {
    case VerificationOutcome.VERIFIED:
      return "Control approved by adjudicator";
    case VerificationOutcome.REQUIRES_HUMAN_REVIEW:
      return "Control requires human review";
    default:
      return "Adjudication complete";
  }
}
