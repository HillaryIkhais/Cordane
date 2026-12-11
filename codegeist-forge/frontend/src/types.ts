/**
 * Cordane — Contract Control
 * Frontend types (mirrored from backend/src/types.ts).
 */

export type ControlStatus =
  | "REQUIRES_REVIEW"
  | "APPROVED"
  | "ACTIVE"
  | "CHANGE_REVIEW_REQUIRED"
  | "STALE"
  | "SUPERSEDED"
  | "VERIFIED"
  | "REVOKED";

export type VerificationOutcome =
  | "VERIFIED"
  | "REJECTED"
  | "INSUFFICIENT_EVIDENCE"
  | "STALE"
  | "REQUIRES_HUMAN_REVIEW";

export type EvidenceValidity = "VALID" | "STALE" | "SUPERSEDED";

export interface ContractSummary {
  contractId: string;
  counterparty: string;
  title: string;
  currentVersion: string;
  currentVersionId?: string;
  reviewState: string;
  updatedAt: string;
}

export interface Control {
  controlId: string;
  contractId: string;
  sourceVersion: string;
  sourceClause: string;
  clauseIdentifier?: string;
  sourceQuote: string;
  obligationType: string;
  responsibleParty: string;
  requiredAction: string;
  triggerOrCondition?: string;
  deadline?: { value: number; unit: string; recurring?: boolean };
  requiredEvidence: string[];
  acceptanceCriteria: string[];
  consequenceOfNonFulfilment?: string;
  internalOwner?: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  riskReason: string;
  status: ControlStatus;
  linkedJiraIssueIds: string[];
  amendmentImpactId?: string;
  recompilationState?: "RECOMPILED" | "RECOMPILATION_FAILED" | "REQUIRES_MAPPING_REVIEW";
  recompilationError?: string;
}

export type CriterionAssessment =
  | "SUPPORTED"
  | "NOT_SUPPORTED"
  | "AMBIGUOUS"
  | "NOT_ASSESSED";

export interface CriterionVerification {
  criterion: string;
  assessment: CriterionAssessment;
  supportingExcerpt?: string;
  explanation: string;
  excerptRejected?: boolean;
}

export interface HumanApproval {
  approvedBy: string;
  approvedAt: string;
  decision: "APPROVED";
  contractVersion: string;
  evidenceContentHash: string;
  approvalScope: string;
}

export interface Evidence {
  evidenceId: string;
  controlId: string;
  evidenceReference: string;
  evidenceType: string;
  submitter: string;
  submittedAt: string;
  contractVersion: string;
  verificationOutcome: VerificationOutcome;
  reason: string;
  reviewer?: string;
  reviewedAt?: string;
  historicalValidity: EvidenceValidity;
  evidenceContent?: string;
  contentType?: string;
  contentHash?: string;
  contentExtractionState?: "COMPLETED" | "UNAVAILABLE" | "UNSUPPORTED" | "FAILED";
  criterionAssessments?: CriterionVerification[];
  humanApproval?: HumanApproval;
  invalidationReason?: string;
  invalidatedByImpactId?: string;
}

export interface AmendmentImpact {
  impactId: string;
  contractId: string;
  priorVersion: string;
  newVersion: string;
  changedClauses: Array<{
    clauseId: string;
    clauseIdentifier?: string;
    oldText: string;
    newText: string;
    classification: string;
    semanticImpact: string;
  }>;
  affectedControls: string[];
  /** Controls the amendment evaluated and deliberately left intact. */
  evaluatedControls: Array<{ controlId: string; reason: string }>;
  staleEvidence: string[];
  requiredRemediation: string[];
  humanDecisionRequired: boolean;
  humanDecision?: "APPROVED" | "REJECTED" | "PENDING";
  humanDecisionBy?: string;
  humanDecisionAt?: string;
  humanDecisionReason?: string;
  auditTimestamp: string;
}

/** The Control Room view returned by the shared action layer. */
export interface ControlRoomResult {
  contracts: ContractSummary[];
  controls: Control[];
  evidence: Evidence[];
  amendmentImpacts: AmendmentImpact[];
  counts: {
    totalControls: number;
    requiringAttention: number;
    staleEvidence: number;
    verified: number;
    totalImpacts: number;
  };
}

/** The failure shape every resolver returns when an action does not succeed. */
export interface ActionFailure {
  error: string;
  code: string;
  detail?: unknown;
}

export function isFailure(value: unknown): value is ActionFailure {
  return !!value && typeof value === "object" && typeof (value as any).error === "string";
}
