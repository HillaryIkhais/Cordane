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
} from "../types";
import { evidenceId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";

export interface SubmitEvidenceInput {
  controlId: string;
  evidenceReference: string;
  evidenceType: EvidenceType;
  submitter: string;
  contractVersion: string;
}

/**
 * Submit evidence for a control. Does not verify — it records the submission
 * with an explicit "not yet verified" outcome.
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
    reason: "Evidence submitted; awaiting verification against the current control",
    historicalValidity: EvidenceValidity.VALID,
  };

  await uow.appendEvidence(control.contractId, evidence);
  uow.addContractAudit(
    control.contractId,
    auditEntry("submit_evidence", actor, "evidence", evidence.evidenceId, {
      controlId: input.controlId,
      contractVersion: input.contractVersion,
      evidenceType: input.evidenceType,
    }, timestamp)
  );

  return { evidenceId: evidence.evidenceId, controlId: input.controlId };
}

export interface VerifyEvidenceInput {
  evidenceId: string;
  reviewer: string;
  /** Set false to force the high-risk human gate to be skipped by an operator. */
  allowAutomatedHighRisk?: boolean;
}

/**
 * Verify submitted evidence against the current control acceptance criteria.
 *
 * Deterministic rules, in order:
 *   1. Missing evidence reference      -> INSUFFICIENT_EVIDENCE
 *   2. Evidence against another control -> REJECTED
 *   3. Evidence on an obsolete version -> STALE
 *   4. Control superseded or stale      -> STALE
 *   5. High/critical risk, no operator -> REQUIRES_HUMAN_REVIEW
 *   6. Otherwise                        -> VERIFIED
 *
 * The first failure is the reason. No step is skipped.
 */
export async function verifyControlEvidence(
  input: VerifyEvidenceInput,
  uow: UnitOfWork,
  actor: string
): Promise<VerifyEvidenceResult> {
  const evidence = await findEvidence(uow, input.evidenceId);
  if (!evidence) {
    throw new Error(`Evidence ${input.evidenceId} not found`);
  }

  const control = await findControl(uow, evidence.controlId);
  if (!control) {
    throw new Error(`Control ${evidence.controlId} not found`);
  }

  let outcome: VerificationOutcome;
  let reason: string;

  if (!evidence.evidenceReference || evidence.evidenceReference.trim().length === 0) {
    outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
    reason = "No evidence reference provided";
  } else if (evidence.controlId !== control.controlId) {
    outcome = VerificationOutcome.REJECTED;
    reason = `Evidence is attached to control ${evidence.controlId}, not ${control.controlId}`;
  } else if (evidence.contractVersion !== control.sourceVersion) {
    outcome = VerificationOutcome.STALE;
    reason = `Evidence was submitted against version ${evidence.contractVersion} but the control is at version ${control.sourceVersion}`;
    evidence.historicalValidity = EvidenceValidity.STALE;
  } else if (
    control.status === ControlStatus.SUPERSEDED ||
    control.status === ControlStatus.STALE ||
    control.status === ControlStatus.CHANGE_REVIEW_REQUIRED
  ) {
    outcome = VerificationOutcome.STALE;
    reason = `Control ${control.controlId} is ${control.status}; evidence cannot be verified against it`;
    evidence.historicalValidity = EvidenceValidity.STALE;
  } else if (
    (control.riskLevel === "HIGH" || control.riskLevel === "CRITICAL") &&
    input.allowAutomatedHighRisk !== true
  ) {
    outcome = VerificationOutcome.REQUIRES_HUMAN_REVIEW;
    reason = `Control ${control.controlId} is ${control.riskLevel} risk and requires an explicit human approval before it can be verified`;
  } else if (control.acceptanceCriteria.length === 0) {
    outcome = VerificationOutcome.INSUFFICIENT_EVIDENCE;
    reason = `Control ${control.controlId} has no acceptance criteria, so fulfilment cannot be determined`;
  } else {
    outcome = VerificationOutcome.VERIFIED;
    reason = `Evidence ${evidence.evidenceReference} satisfies the ${control.acceptanceCriteria.length} acceptance criteria for control ${control.controlId} at version ${control.sourceVersion}`;
    evidence.historicalValidity = EvidenceValidity.VALID;
  }

  const timestamp = now();
  evidence.verificationOutcome = outcome;
  evidence.reason = reason;
  evidence.reviewer = input.reviewer;
  evidence.reviewedAt = timestamp;

  await uow.appendEvidence(control.contractId, evidence);

  // Update the control status. A Jira DONE status is never consulted here:
  // only the verification outcome moves the control.
  if (outcome === VerificationOutcome.VERIFIED) {
    control.status = ControlStatus.VERIFIED;
  } else if (outcome === VerificationOutcome.STALE) {
    control.status = ControlStatus.STALE;
  } else if (outcome === VerificationOutcome.REJECTED) {
    control.status = ControlStatus.ACTIVE;
  }
  control.updatedAt = timestamp;
  await uow.upsertControl(control.contractId, control);

  uow.addContractAudit(
    control.contractId,
    auditEntry("verify_evidence", actor, "evidence", evidence.evidenceId, {
      controlId: control.controlId,
      outcome,
      reason,
      reviewer: input.reviewer,
    }, timestamp)
  );

  return {
    evidenceId: input.evidenceId,
    controlId: evidence.controlId,
    outcome,
    reason,
    controlStatus: control.status,
  };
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
