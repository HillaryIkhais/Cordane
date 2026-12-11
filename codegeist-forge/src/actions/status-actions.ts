/**
 * Cordane — Contract Control
 * Actions: get_control_status, generate_audit_receipt
 *
 * Both are read paths. They derive their answers from the committed records,
 * never from a Jira status.
 */

import type {
  Control,
  Evidence,
  VerificationOutcome,
  AmendmentImpact,
  GetControlStatusResult,
  GenerateAuditReceiptResult,
  Contract,
  ContractSummary,
  ScopeVerificationOutcome,
} from "../types";
import type { UnitOfWork } from "../kvs/store";

export interface GetControlStatusInput {
  controlId: string;
}

/** The Jira lookup needed to enrich a status view. */
export interface StatusJira {
  getIssue(issueKey: string): Promise<{ key: string; status: string } | null>;
}

/**
 * Get the full status of a control: its record, every piece of evidence ever
 * submitted for it, the latest verification outcome, the linked Jira issues
 * (with their current Jira status, clearly separated from the verification
 * outcome) and every amendment impact that touched it.
 */
export async function getControlStatus(
  input: GetControlStatusInput,
  uow: UnitOfWork,
  jira: StatusJira
): Promise<GetControlStatusResult> {
  const control = await uow.findControlAnywhere(input.controlId);
  if (!control) {
    throw new Error(`Control ${input.controlId} not found`);
  }

  const evidence = await uow.listEvidenceByControl(control.contractId, control.controlId);
  const impacts = await uow.listAmendmentImpactsByContract(control.contractId);

  const linkedJiraIssues: GetControlStatusResult["linkedJiraIssues"] = [];
  for (const issueKey of control.linkedJiraIssueIds) {
    try {
      const issue = await jira.getIssue(issueKey);
      if (issue && "key" in issue) {
        linkedJiraIssues.push({ issueKey: issue.key, status: issue.status });
      }
    } catch {
      // A Jira outage must not hide the Cordane record. Report the link
      // without a status rather than failing the whole read.
      linkedJiraIssues.push({ issueKey, status: "UNKNOWN" });
    }
  }

  // Latest verification outcome for this control, judged by review time when
  // the evidence was reviewed, falling back to submission time.
  const latestEvidence = [...evidence].sort((a, b) => {
    const at = a.reviewedAt ?? a.submittedAt;
    const bt = b.reviewedAt ?? b.submittedAt;
    return at < bt ? 1 : -1;
  })[0];
  const verificationOutcome: VerificationOutcome | undefined = latestEvidence?.verificationOutcome;

  return {
    control,
    evidence,
    verificationOutcome,
    linkedJiraIssues,
    amendmentImpacts: impacts.filter(
      (i) => i.affectedControls.includes(control.controlId) || i.evaluatedControls.some((e) => e.controlId === control.controlId)
    ),
  };
}

/**
 * The Control Room view: every contract, every control, every piece of
 * evidence and every amendment impact, with the problems surfaced first.
 */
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

export async function getControlRoom(uow: UnitOfWork): Promise<ControlRoomResult> {
  const contracts = await uow.listContractSummaries();
  const controls: Control[] = [];
  const evidence: Evidence[] = [];
  const amendmentImpacts: AmendmentImpact[] = [];

  for (const summary of contracts) {
    controls.push(...(await uow.listControlsByContract(summary.contractId)));
    evidence.push(...(await uow.listEvidenceByContract(summary.contractId)));
    amendmentImpacts.push(...(await uow.listAmendmentImpactsByContract(summary.contractId)));
  }

  return {
    contracts,
    controls,
    evidence,
    amendmentImpacts,
    counts: {
      totalControls: controls.length,
      requiringAttention: controls.filter(
        (c) => c.status === "STALE" || c.status === "CHANGE_REVIEW_REQUIRED" || c.status === "REQUIRES_REVIEW"
      ).length,
      staleEvidence: evidence.filter((e) => e.historicalValidity !== "VALID").length,
      verified: controls.filter((c) => c.status === "VERIFIED").length,
      totalImpacts: amendmentImpacts.length,
    },
  };
}

/**
 * Generate a human-readable audit receipt for a verified control.
 *
 * The receipt is a DERIVED view: it is recomputed from the committed records
 * every time, so it can never contradict the evidence it cites. It carries the
 * amendment history at the time of generation, which is what preserves the
 * old proof — a receipt issued against version 1 remains a historical fact
 * even after version 2 supersedes it.
 */
export async function generateAuditReceipt(
  controlId: string,
  evidenceId: string,
  uow: UnitOfWork
): Promise<GenerateAuditReceiptResult> {
  const control = await uow.findControlAnywhere(controlId);
  if (!control) throw new Error(`Control ${controlId} not found`);

  const evidence = (await uow.listEvidenceByContract(control.contractId)).find(
    (e) => e.evidenceId === evidenceId
  );
  if (!evidence) throw new Error(`Evidence ${evidenceId} not found`);
  if (evidence.controlId !== control.controlId) throw new Error("Evidence does not belong to this control");

  // Nothing but evidence that WAS verified can receive a receipt. A rejected,
  // insufficient, stale-submission or never-reviewed record is not a
  // verification result. `historicalValidity` may subsequently have changed.
  if (evidence.verificationOutcome !== "VERIFIED") {
    throw new Error(
      `Cannot generate audit receipt: evidence outcome is ${evidence.verificationOutcome}, not VERIFIED. No receipt claims unverified compliance.`
    );
  }
  if (!evidence.reviewer || evidence.reviewer === "system" || evidence.reviewer.trim().length === 0) {
    throw new Error("Cannot generate audit receipt without an authenticated human reviewer");
  }
  if (!evidence.reviewedAt) throw new Error("Cannot generate audit receipt without a verification timestamp");
  if (!evidence.verificationSnapshot) {
    throw new Error("Cannot generate audit receipt without a preserved verification snapshot; nothing is reconstructed falsely.");
  }
  if (evidence.contentHash && evidence.evidenceContent && evidence.contentHash !== sha256Content(evidence.evidenceContent)) {
    throw new Error("Cannot generate audit receipt: stored evidence content does not match its recorded hash");
  }

  const snapshot = evidence.verificationSnapshot;
  const amendmentHistory = await uow.listAmendmentImpactsByContract(control.contractId);
  const historicalValidity = evidence.historicalValidity;
  const snapshotSourceClause = snapshot.clauseIdentifier ?? snapshot.sourceClause;

  // CURRENT COMPLIANCE requires every currently applicable check to hold.
  const impact = control.amendmentImpactId
    ? amendmentHistory.find((i) => i.impactId === control.amendmentImpactId && i.affectedControls.includes(control.controlId))
    : undefined;
  const amendmentClear = !impact?.humanDecisionRequired || impact.humanDecision === "APPROVED";
  const amendmentRejected = impact?.humanDecision === "REJECTED";
  const contentHashMatches =
    !!evidence.contentHash && !!evidence.evidenceContent && evidence.contentHash === sha256Content(evidence.evidenceContent);
  const highRisk = control.riskLevel === "HIGH" || control.riskLevel === "CRITICAL";
  const humanApprovalValid =
    !highRisk ||
    (evidence.humanApproval?.decision === "APPROVED" &&
      !!evidence.humanApproval.approvedBy &&
      !!evidence.humanApproval.approvedAt &&
      evidence.humanApproval.contractVersion === evidence.contractVersion &&
      evidence.humanApproval.evidenceContentHash === evidence.contentHash);

  // Evaluate without mixing trailing boolean operators.
  const currentComplianceSafe =
    evidence.verificationOutcome === "VERIFIED" &&
    historicalValidity === "VALID" &&
    evidence.contentExtractionState === "COMPLETED" &&
    evidence.contractVersion === control.sourceVersion &&
    snapshot.contractVersion === evidence.contractVersion &&
    snapshot.sourceVersion === control.sourceVersion &&
    snapshot.sourceClause === control.sourceClause &&
    snapshot.sourceQuote === control.sourceQuote &&
    snapshot.requiredAction === control.requiredAction &&
    snapshot.acceptanceCriteria.join("\u0000") === control.acceptanceCriteria.join("\u0000") &&
    snapshot.evidenceContentHash === evidence.contentHash &&
    snapshot.evidenceReference === evidence.evidenceReference &&
    snapshot.evidenceType === evidence.evidenceType &&
    snapshot.submitter === evidence.submitter &&
    snapshot.submittedAt === evidence.submittedAt &&
    control.status === "VERIFIED" &&
    (!control.recompilationState || control.recompilationState === "RECOMPILED") &&
    amendmentClear &&
    !amendmentRejected &&
    contentHashMatches &&
    humanApprovalValid;

  const receiptMode = currentComplianceSafe ? "CURRENT_COMPLIANCE" : "HISTORICAL";
  const evidenceScope = evidence.evidenceScope ?? "UNSPECIFIED";
  const scopeOutcome: ScopeVerificationOutcome =
    snapshot.scopeOutcome ??
    (evidenceScope === "CONTROL_DESIGN"
      ? "DESIGN_ALIGNED"
      : evidenceScope === "OPERATING_EFFECTIVENESS"
        ? "OPERATING_EVIDENCED"
        : "NOT_EVIDENCED");

  return {
    receiptId: `RECEIPT-${controlId}-${evidence.evidenceId.slice(0, 8)}`,
    contractId: control.contractId,
    contractVersion: snapshot.contractVersion || evidence.contractVersion,
    controlId: control.controlId,
    sourceClause: snapshotSourceClause,
    evidenceReferences: [evidence.evidenceReference],
    verificationOutcome: evidence.verificationOutcome,
    verificationTimestamp: snapshot.verificationTimestamp || evidence.reviewedAt || evidence.submittedAt,
    reviewer: snapshot.reviewer || evidence.reviewer,
    reason: evidence.reason,
    amendmentHistory,
    receiptMode,
    currentCompliance: currentComplianceSafe,
    evidenceScope,
    operatingEffectivenessVerified:
      currentComplianceSafe && evidenceScope === "OPERATING_EFFECTIVENESS",
    scopeOutcome,
    evidenceProvenance: {
      evidenceReference: evidence.evidenceReference,
      evidenceType: evidence.evidenceType,
      evidenceSource: evidence.evidenceSource ?? snapshot.evidenceSource ?? evidence.evidenceReference,
      submitter: evidence.submitter,
      submittedAt: evidence.submittedAt,
      contractVersion: evidence.contractVersion,
      sourceVersion: snapshot.sourceVersion,
      sourceClause: snapshot.sourceClause,
      clauseIdentifier: snapshot.clauseIdentifier,
      contentType: evidence.contentType ?? snapshot.contentType,
      evidenceScope,
      contentHash: evidence.contentHash ?? snapshot.evidenceContentHash,
    },
    historicalValidity,
    clauseIdentifier: snapshot.clauseIdentifier,
    sourceQuote: snapshot.sourceQuote,
    originalRequiredAction: snapshot.requiredAction,
    originalAcceptanceCriteria: snapshot.acceptanceCriteria.slice(),
    evidenceContentHash: evidence.contentHash ?? snapshot.evidenceContentHash,
    criterionAssessments: evidence.criterionAssessments ? evidence.criterionAssessments.slice() : undefined,
    invalidationReason: evidence.invalidationReason,
    invalidatedByImpactId: evidence.invalidatedByImpactId,
  };
}

// Re-export for callers that want content verification in receipts.
function sha256Content(text: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require("node:crypto") as typeof import("node:crypto");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Read a contract record by id. */
export async function getContract(contractId: string, uow: UnitOfWork): Promise<Contract | undefined> {
  return uow.getContract(contractId);
}
