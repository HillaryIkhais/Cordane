/**
 * Cordane — Contract Control
 * Shared action layer.
 *
 * ONE deterministic business-logic layer that both the UI and Rovo actions
 * call. The UI and Rovo must not implement separate versions of the same
 * business logic.
 *
 * Required actions:
 *   register_contract
 *   extract_controls
 *   review_controls
 *   compare_contract_versions
 *   get_amendment_impact
 *   create_remediation_issue
 *   submit_control_evidence
 *   verify_control_evidence
 *   get_control_status
 *   generate_audit_receipt
 */

export { registerContract, segmentClauses, sha256Hex } from "./contract-actions";
export type { RegisterContractInput } from "./contract-actions";

export { extractControls, isGrounded, normaliseForGrounding } from "./extract-actions";
export type { ExtractControlsOptions, ObligationProposal } from "./extract-actions";

export { reviewControls } from "./review-actions";
export type { ReviewControlInput } from "./review-actions";

export { compareContractVersions, getAmendmentImpact, classifyChange, recordAmendmentDecision, remapControlAmendment, registerAmendment } from "./version-actions";
export type { CompareVersionsInput, AmendmentDecisionInput, RemapControlAmendmentInput } from "./version-actions";

export { createRemediationIssue, buildSummary } from "./jira-actions";
export type { CreateRemediationIssueInput, RemediationJira } from "./jira-actions";

export { submitControlEvidence, verifyControlEvidence, approveControlVerification, findControl, findEvidence } from "./evidence-actions";
export type { SubmitEvidenceInput, VerifyEvidenceInput, ApproveVerificationInput, VerifyEvidenceOptions, EvidenceAssessor } from "./evidence-actions";

export { getControlStatus, getControlRoom, generateAuditReceipt } from "./status-actions";
export type { GetControlStatusInput, StatusJira, ControlRoomResult } from "./status-actions";

export { CordaneStore, UnitOfWork, KEYS, auditEntry } from "../kvs/store";
export type { Revisioned } from "../kvs/store";
export {
  ForgeBackend,
  MemoryBackend,
  StorageLimitError,
  RevisionConflictError,
  KeyExistsError,
  KVS_LIMITS,
} from "../kvs/backend";
export type { StorageBackend, SetOptions } from "../kvs/backend";

export type {
  Contract,
  ContractVersion,
  ContractSummary,
  Clause,
  Control,
  Evidence,
  AmendmentImpact,
  DecisionRecord,
  SpecialistFinding,
  AuditEntry,
  RegisterContractResult,
  ExtractControlsResult,
  ReviewControlsResult,
  CompareVersionsResult,
  GetAmendmentImpactResult,
  CreateRemediationIssueResult,
  SubmitEvidenceResult,
  VerifyEvidenceResult,
  GetControlStatusResult,
  GenerateAuditReceiptResult,
  VerificationOutcome,
  ControlStatus,
  EvidenceValidity,
  ChangeClassification,
  RiskLevel,
  ObligationType,
  ResponsibleParty,
  EvidenceType,
  ContractReviewState,
  ExtractionState,
  ISODateString,
} from "../types";
