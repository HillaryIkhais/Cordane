/**
 * Cordane — Contract Control
 * Core data model.
 *
 * Versioned, auditable records. Structured data rather than untyped JSON blobs.
 * Every state-changing action must be auditable.
 */

export type ISODateString = string;

/* ------------------------------------------------------------------ */
/* Enumerations                                                       */
/* ------------------------------------------------------------------ */

export enum ContractReviewState {
  DRAFT = "DRAFT",
  PENDING_APPROVAL = "PENDING_APPROVAL",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
}

export enum ExtractionState {
  NOT_STARTED = "NOT_STARTED",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
  REQUIRES_HUMAN_REVIEW = "REQUIRES_HUMAN_REVIEW",
}

export enum ChangeClassification {
  MODIFIES_REQUIREMENT = "MODIFIES_REQUIREMENT",
  INTRODUCES_REQUIREMENT = "INTRODUCES_REQUIREMENT",
  REMOVES_REQUIREMENT = "REMOVES_REQUIREMENT",
  CHANGES_DEADLINE_OR_TRIGGER = "CHANGES_DEADLINE_OR_TRIGGER",
  CHANGES_EVIDENCE_STANDARD = "CHANGES_EVIDENCE_STANDARD",
  CHANGES_EXCEPTION_OR_CONDITION = "CHANGES_EXCEPTION_OR_CONDITION",
  NO_MATERIAL_EFFECT = "NO_MATERIAL_EFFECT",
}

export enum ControlStatus {
  REQUIRES_REVIEW = "REQUIRES_REVIEW",
  APPROVED = "APPROVED",
  ACTIVE = "ACTIVE",
  CHANGE_REVIEW_REQUIRED = "CHANGE_REVIEW_REQUIRED",
  STALE = "STALE",
  SUPERSEDED = "SUPERSEDED",
  VERIFIED = "VERIFIED",
  REVOKED = "REVOKED",
  REQUIRES_MAPPING_REVIEW = "REQUIRES_MAPPING_REVIEW",
}

export enum ObligationType {
  INCIDENT_NOTIFICATION = "incident_notification",
  SECURITY_REPORT = "security_report",
  SUBPROCESSOR_NOTIFICATION = "subprocessor_notification",
  PAYMENT = "payment",
  PENALTY = "penalty",
  LIABILITY = "liability",
  RENEWAL = "renewal",
  MINIMUM_SPEND = "minimum_spend",
  DATA_HANDLING = "data_handling",
  AUDIT = "audit",
  REGULATORY = "regulatory",
  CONFIDENTIALITY = "confidentiality",
  OTHER = "other",
}

export enum ResponsibleParty {
  SUPPLIER = "supplier",
  CUSTOMER = "customer",
  BOTH = "both",
}

export enum EvidenceType {
  DOCUMENT = "document",
  ISSUE_ATTACHMENT = "issue_attachment",
  CONFLUENCE_PAGE = "confluence_page",
  LINKED_WORK_ITEM = "linked_work_item",
}

export enum VerificationOutcome {
  VERIFIED = "VERIFIED",
  REJECTED = "REJECTED",
  INSUFFICIENT_EVIDENCE = "INSUFFICIENT_EVIDENCE",
  STALE = "STALE",
  REQUIRES_HUMAN_REVIEW = "REQUIRES_HUMAN_REVIEW",
}

/**
 * What the verified evidence establishes, independently of `VerificationOutcome`.
 * No single boolean can safely distinguish design alignment, actual operation,
 * an operating shortfall, missing evidence, and uncertainty.
 */
export type ScopeVerificationOutcome =
  | "DESIGN_ALIGNED"
  | "OPERATING_EVIDENCED"
  | "OPERATING_GAP"
  | "NOT_EVIDENCED"
  | "NEEDS_HUMAN_REVIEW";

export enum RiskLevel {
  LOW = "LOW",
  MEDIUM = "MEDIUM",
  HIGH = "HIGH",
  CRITICAL = "CRITICAL",
}

export enum EvidenceValidity {
  VALID = "VALID",
  STALE = "STALE",
  SUPERSEDED = "SUPERSEDED",
}

/* ------------------------------------------------------------------ */
/* Entities                                                           */
/* ------------------------------------------------------------------ */

export interface Contract {
  contractId: string;
  counterparty: string;
  title: string;
  effectiveDate?: ISODateString;
  expiryDate?: ISODateString;
  currentVersion: string; // e.g. "v1"
  /** Version ID of the current version record. */
  currentVersionId?: string;
  priorVersionReferences: string[]; // version IDs
  originalDocumentReference: string; // storage/media reference
  documentHash: string; // sha256 of the extracted text
  reviewState: ContractReviewState;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  createdBy: string; // Atlassian accountId
  updatedBy?: string;
}

export interface ContractVersion {
  versionId: string;
  contractId: string;
  version: string; // e.g. "v1", "v2"
  originalDocumentReference: string;
  documentHash: string;
  uploadedAt: ISODateString;
  uploadedBy: string;
  previousVersion?: string; // versionId
  extractionState: ExtractionState;
  extractionError?: string;
  /** Reliably extracted document text. Empty means extraction failed. */
  extractedText?: string;
  /** Clause identifiers detected in this version, in document order. */
  clauseIdentifiers?: string[];
}

export interface Clause {
  clauseId: string;
  versionId: string;
  clauseIdentifier?: string; // e.g. "8.2"
  originalText: string;
  pageNumber?: number;
  textAnchor?: string; // character offset / selector for locating in doc
  changeStatus: ChangeClassification;
  sourceQuote?: string; // verbatim excerpt supporting the clause
}

export interface Deadline {
  value: number;
  unit: "hours" | "days" | "months" | "years";
  recurring?: boolean;
}

/** What kind of proof evidence provides; separate from verification outcome. */
export type EvidenceScope =
  | "CONTROL_DESIGN"        // documented process/runbook is aligned with requirement
  | "OPERATING_EFFECTIVENESS" // actual performance records show operation
  | "UNSPECIFIED";

export type RecompilationState = "RECOMPILED" | "RECOMPILATION_FAILED" | "REQUIRES_MAPPING_REVIEW";

export interface PendingRecompilation {
  targetSourceVersion: string;
  targetSourceClause: string;
  targetClauseIdentifier?: string;
  targetClauseOriginalText?: string;
  reason: string;
}

export interface Control {
  controlId: string;
  contractId: string;
  sourceVersion: string; // contract version
  sourceClause: string; // clauseId
  clauseIdentifier?: string;
  sourceQuote: string; // verbatim clause text
  obligationType: ObligationType;
  responsibleParty: ResponsibleParty;
  requiredAction: string;
  triggerOrCondition?: string;
  deadline?: Deadline;
  requiredEvidence: string[]; // evidence type keys
  acceptanceCriteria: string[];
  consequenceOfNonFulfilment?: string;
  internalOwner?: string; // Atlassian accountId / team
  recommendedOwner?: string;
  riskLevel: RiskLevel;
  riskReason: string;
  status: ControlStatus;
  linkedJiraIssueIds: string[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
  createdBy: string;
  supersededBy?: string; // controlId of replacement control
  supersedes?: string; // controlId of replaced control
  amendmentImpactId?: string; // the amendment that last impacted this control
  /** Whether the amended obligation was successfully mapped. Failed mapping fails closed. */
  recompilationState?: RecompilationState;
  recompilationError?: string;
  /** Target clause/version to remap to when automatic re-extraction failed. */
  pendingRecompilation?: PendingRecompilation;
}

export enum CriterionAssessment {
  SUPPORTED = "SUPPORTED",
  NOT_SUPPORTED = "NOT_SUPPORTED",
  AMBIGUOUS = "AMBIGUOUS",
  NOT_ASSESSED = "NOT_ASSESSED",
}

/** Criterion-level assessment of actual evidence content. */
export interface CriterionVerification {
  /** The acceptance criterion, verbatim from the control. */
  criterion: string;
  assessment: CriterionAssessment;
  /** Excerpt from the evidence. Required for SUPPORTED; validated verbatim. */
  supportingExcerpt?: string;
  /** Human-readable explanation. */
  explanation: string;
  /** True when a model proposed an excerpt that is not in the evidence. */
  excerptRejected?: boolean;
}

/** An explicitly recorded, authenticated human approval event. */
export interface HumanApproval {
  approvedBy: string; // authenticated Atlassian accountId
  approvedAt: ISODateString;
  decision: "APPROVED";
  contractVersion: string;
  evidenceContentHash: string;
  /** Which checks the human is approving, e.g. criterion-level review. */
  approvalScope: string;
}

export interface EvidenceVerificationSnapshot {
  contractId: string;
  contractVersion: string; // contract version against which evidence was verified
  sourceVersion: string;
  sourceClause: string;
  clauseIdentifier?: string;
  sourceQuote: string;
  requiredAction: string;
  acceptanceCriteria: string[];
  triggerOrCondition?: string;
  deadline?: Deadline;
  verificationTimestamp: ISODateString;
  reviewer: string;
  evidenceContentHash?: string;
  /** Provenance retained with the verification snapshot, not inferred later. */
  evidenceReference?: string;
  evidenceType?: EvidenceType;
  evidenceSource?: string; // originalDocumentReference / source + evidenceReference
  submitter?: string;
  submittedAt?: ISODateString;
  contentType?: string;
  evidenceScope?: EvidenceScope;
  /** Distinct verification result; never collapsed to currentCompliance=true. */
  scopeOutcome?: ScopeVerificationOutcome;
  humanApproval?: HumanApproval;
}

export interface Evidence {
  evidenceId: string;
  controlId: string;
  evidenceReference: string; // attachment id, confluence page id, issue key
  evidenceType: EvidenceType;
  submitter: string; // Atlassian accountId
  submittedAt: ISODateString;
  contractVersion: string; // version against which evidence was submitted
  verificationOutcome: VerificationOutcome;
  reason: string; // human-readable explanation
  reviewer?: string; // Atlassian accountId who reviewed
  reviewedAt?: ISODateString;
  historicalValidity: EvidenceValidity;
  /** Actual evidence content. Required for content verification. */
  evidenceContent?: string;
  /** Source content type (e.g. text/plain, text/markdown). */
  contentType?: string;
  /** SHA-256 of evidenceContent, when content is available. */
  contentHash?: string;
  /** Content extraction status; unreadable evidence can never verify. */
  contentExtractionState?: "COMPLETED" | "UNAVAILABLE" | "UNSUPPORTED" | "FAILED";
  /** Per-criterion assessments, each with grounded evidence excerpts. */
  criterionAssessments?: CriterionVerification[];
  /** Explicit human approval, when a risky control requires one. */
  humanApproval?: HumanApproval;
  supersededBy?: string; // evidenceId of replacement
  /** Why this evidence stopped being valid, when it did. */
  invalidationReason?: string;
  /** The amendment impact that invalidated this evidence. */
  invalidatedByImpactId?: string;
  /** CONTROL_DESIGN vs OPERATING_EFFECTIVENESS vs UNSPECIFIED. */
  evidenceScope?: EvidenceScope;
  /** Explicit source retained in addition to evidenceReference. */
  evidenceSource?: string;
  /** What was true when evidence was verified; never rewritten on amendment. */
  verificationSnapshot?: EvidenceVerificationSnapshot;
}

export interface AmendmentImpact {
  impactId: string;
  contractId: string;
  priorVersion: string;
  newVersion: string;
  changedClauses: {
    clauseId: string;
    clauseIdentifier?: string;
    oldText: string;
    newText: string;
    classification: ChangeClassification;
    semanticImpact: string;
  }[];
  affectedControls: string[]; // controlIds
  /** Controls that were evaluated against a changed clause and left intact. */
  evaluatedControls: Array<{ controlId: string; reason: string }>;
  staleEvidence: string[]; // evidenceIds
  requiredRemediation: string[]; // controlIds needing new Jira work
  humanDecisionRequired: boolean;
  humanDecision?: "APPROVED" | "REJECTED" | "PENDING";
  humanDecisionBy?: string;
  humanDecisionAt?: ISODateString;
  humanDecisionReason?: string;
  auditTimestamp: ISODateString;
  /** The control definitions as they stood before this amendment. */
  previousControlDefinitions?: Record<string, Pick<Control, "sourceQuote" | "deadline" | "acceptanceCriteria" | "status">>;
}

export interface SpecialistFinding {
  specialist: "LEGAL" | "FINANCE" | "RISK" | "OPERATIONS";
  claim: string;
  sourceReference: string; // clauseId or quote
  concern?: string;
  proposedAction?: string;
  unresolvedQuestions: string[];
  confidence: "HIGH" | "MEDIUM" | "LOW";
}

export interface DecisionRecord {
  recordId: string;
  contractId: string;
  controlId?: string;
  specialistFindings: SpecialistFinding[];
  conflicts: string[]; // descriptions of disagreements between specialists
  adjudicationResult: VerificationOutcome;
  adjudicationReason: string;
  humanApprovalRequired: boolean;
  humanApprovedBy?: string;
  humanApprovedAt?: ISODateString;
  finalDecisionHistory: {
    outcome: VerificationOutcome;
    reason: string;
    decidedBy: string; // "AUTO" | "HUMAN"
    decidedAt: ISODateString;
  }[];
  createdAt: ISODateString;
}

/* ------------------------------------------------------------------ */
/* Action results                                                     */
/* ------------------------------------------------------------------ */

export interface RegisterContractResult {
  contract: Contract;
  version: ContractVersion;
  warnings: string[];
}

export interface ExtractControlsResult {
  contractId: string;
  version: string;
  controls: Control[];
  decisionRecords: DecisionRecord[];
  requiresHumanReview: string[]; // controlIds
  warnings: string[];
}

export interface ReviewControlsResult {
  controlId: string;
  decisionRecord: DecisionRecord;
  approved: boolean;
}

export interface CompareVersionsResult {
  contractId: string;
  priorVersion: string;
  newVersion: string;
  impact: AmendmentImpact;
}

export interface GetAmendmentImpactResult {
  impact: AmendmentImpact;
  controls: Control[];
  staleEvidence: Evidence[];
  linkedJiraIssues: Array<{ issueKey: string; controlId: string; status: string }>;
}

export interface CreateRemediationIssueResult {
  controlId: string;
  issueKey: string;
  issueId: string;
}

export interface SubmitEvidenceResult {
  evidenceId: string;
  controlId: string;
}

export interface VerifyEvidenceResult {
  evidenceId: string;
  controlId: string;
  outcome: VerificationOutcome;
  reason: string;
  controlStatus: ControlStatus;
  /** What this verdict establishes, not just whether it passed. */
  evidenceScope?: EvidenceScope;
  /** True only when currently valid + evidenceScope=OPERATING_EFFECTIVENESS. */
  operatingEffectivenessVerified?: boolean;
  /** Explicit verification scope; not reducible to currentCompliance=true. */
  scopeOutcome?: ScopeVerificationOutcome;
}

export interface GetControlStatusResult {
  control: Control;
  evidence: Evidence[];
  verificationOutcome?: VerificationOutcome;
  linkedJiraIssues: Array<{ issueKey: string; status: string }>;
  amendmentImpacts: AmendmentImpact[];
}

export interface GenerateAuditReceiptResult {
  receiptId: string;
  contractId: string;
  contractVersion: string;
  controlId: string;
  sourceClause: string;
  evidenceReferences: string[];
  verificationOutcome: VerificationOutcome;
  verificationTimestamp: ISODateString;
  reviewer: string;
  reason: string;
  amendmentHistory: AmendmentImpact[];
  pdfReference?: string;
  /** `CURRENT_COMPLIANCE` or accurately labelled `HISTORICAL`. */
  receiptMode: "CURRENT_COMPLIANCE" | "HISTORICAL";
  /** True only when the evidence currently proves the currently applicable obligation. */
  currentCompliance: boolean;
  /**
   * What `currentCompliance` establishes. CONTROL_DESIGN does not imply
   * OPERATING_EFFECTIVENESS. 
   */
  evidenceScope?: EvidenceScope;
  /** True only when currentCompliance + evidenceScope=OPERATING_EFFECTIVENESS. */
  operatingEffectivenessVerified?: boolean;
  /** Distinct verdict; `currentCompliance=true` alone is never a scope verdict. */
  scopeOutcome: ScopeVerificationOutcome;
  /** Full provenance + version retained for independent checking. */
  evidenceProvenance?: {
    evidenceReference: string;
    evidenceType: EvidenceType;
    evidenceSource?: string;
    submitter: string;
    submittedAt: ISODateString;
    contractVersion: string;
    sourceVersion: string;
    sourceClause: string;
    clauseIdentifier?: string;
    contentType?: string;
    evidenceScope: EvidenceScope;
    contentHash?: string;
  };
  historicalValidity: "VALID" | "STALE" | "SUPERSEDED";
  clauseIdentifier?: string;
  sourceQuote?: string;
  originalRequiredAction?: string;
  originalAcceptanceCriteria?: string[];
  evidenceContentHash?: string;
  criterionAssessments?: CriterionVerification[];
  invalidationReason?: string;
  invalidatedByImpactId?: string;
}

/* ------------------------------------------------------------------ */
/* Index shapes                                                       */
/* ------------------------------------------------------------------ */

/**
 * A lightweight pointer to a contract, stored in the contract index so the
 * Control Room can enumerate contracts without reading every contract record.
 */
export interface ContractSummary {
  contractId: string;
  counterparty: string;
  title: string;
  currentVersion: string;
  currentVersionId?: string;
  reviewState: ContractReviewState;
  updatedAt: ISODateString;
}

export interface AuditEntry {
  id: string;
  action: string;
  actor: string;
  targetType: "contract" | "control" | "evidence" | "amendment" | "decision";
  targetId: string;
  timestamp: ISODateString;
  details: Record<string, unknown>;
}
