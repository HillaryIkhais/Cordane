/**
 * Cordane — Contract Control
 * Action: create_remediation_issue
 *
 * Creates or links Jira remediation work for a control. Avoids duplicates by
 * searching for existing relevant issues first. Links the issue back to the
 * control record.
 *
 * Jira is NOT the source of contractual truth. Moving a Jira issue to DONE
 * changes nothing in Cordane: only `verify_control_evidence` can mark
 * evidence VERIFIED. The issue description always states the contract
 * obligation and the acceptance criteria so the Jira reader has the same
 * context Cordane does.
 */

import type {
  Control,
  CreateRemediationIssueResult,
} from "../types";
import type { JiraIssue } from "../jira";
import { now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";

export interface CreateRemediationIssueInput {
  controlId: string;
  projectKey: string;
  summary?: string;
  description?: string;
  issueType?: string;
  labels?: string[];
  assigneeAccountId?: string;
}

/** The Jira operations this action needs. Injectable for tests. */
export interface RemediationJira {
  searchIssues(jql: string, maxResults?: number): Promise<JiraIssue[]>;
  createIssue(input: {
    projectKey: string;
    summary: string;
    description: string;
    issueType: string;
    labels: string[];
    assigneeAccountId?: string;
  }): Promise<JiraIssue>;
  addComment(issueKeyOrId: string, comment: string): Promise<void>;
}

/**
 * Create (or link) a remediation Jira issue for a control.
 *
 * Searches for existing issues mentioning this control first, so re-running
 * the action does not spam the project with duplicates. The control-to-issue
 * link is stored in the control record in the same transaction as the audit
 * entry.
 */
export async function createRemediationIssue(
  input: CreateRemediationIssueInput,
  uow: UnitOfWork,
  jira: RemediationJira,
  actor: string
): Promise<CreateRemediationIssueResult> {
  const control = await uow.findControlAnywhere(input.controlId);
  if (!control) {
    throw new Error(`Control ${input.controlId} not found`);
  }

  const timestamp = now();

  // Avoid duplicates: search for existing issues mentioning this control.
  const existing = await jira.searchIssues(
    `text ~ "${input.controlId}" OR text ~ "${control.sourceQuote.slice(0, 40)}"`,
    10
  );

  const obligationBlock = [
    `Cordane control: ${control.controlId}`,
    `Contract: ${control.contractId}`,
    `Clause: ${control.clauseIdentifier ?? control.sourceClause}`,
    `Version: ${control.sourceVersion}`,
    `Requirement: ${control.requiredAction}`,
    `Acceptance criteria: ${control.acceptanceCriteria.join("; ")}`,
    `Evidence required: ${control.requiredEvidence.join(", ") || "not specified"}`,
    `Risk: ${control.riskLevel} — ${control.riskReason}`,
    `Responsible owner (contractual): ${control.responsibleParty ?? "not specified"}`,
    `Internal owner (team label, not a Jira account): ${control.internalOwner ?? "not specified"}`,
  ].join("\n");

  let issue: JiraIssue;
  let created = false;

  if (existing.length > 0) {
    // Link existing work rather than creating a duplicate.
    issue = existing[0];
    await jira.addComment(
      issue.key,
      `Cordane remediation linked to control ${input.controlId} (contract ${control.contractId}, version ${control.sourceVersion}).`
    );
  } else {
    created = true;
    issue = await jira.createIssue({
      projectKey: input.projectKey,
      summary: input.summary ?? buildSummary(control),
      description: input.description ?? obligationBlock,
      issueType: input.issueType ?? "Task",
      labels: [
        ...(input.labels ?? []),
        `cordane-control-${control.controlId}`,
        `cordane-contract-${control.contractId}`,
      ],
      // `internalOwner` is a contractual team label (e.g. "sec-ops"), not a
      // Jira account ID. Never send it as an assignee: Jira rejects it and a
      // forced assignment would fabricate an identity. Record it in the
      // description instead; assign only a real account ID when supplied.
      assigneeAccountId: input.assigneeAccountId,
    });
  }

  // Record the contractual obligation on the issue so a Jira reader has the
  // same context Cordane does.
  await jira.addComment(issue.key, obligationBlock);

  if (!control.linkedJiraIssueIds.includes(issue.key)) {
    control.linkedJiraIssueIds.push(issue.key);
    control.updatedAt = timestamp;
    await uow.upsertControl(control.contractId, control);
  }

  uow.addContractAudit(
    control.contractId,
    auditEntry("create_remediation_issue", actor, "control", control.controlId, {
      issueKey: issue.key,
      issueId: issue.id,
      projectKey: input.projectKey,
      created,
      linkedExisting: !created,
    }, timestamp)
  );

  return { controlId: input.controlId, issueKey: issue.key, issueId: issue.id };
}

/** Build a default issue summary from the contractual obligation. */
export function buildSummary(control: Control): string {
  const clause = control.clauseIdentifier ?? control.sourceClause;
  const action = control.requiredAction.length > 80
    ? `${control.requiredAction.slice(0, 77)}...`
    : control.requiredAction;
  return `[${clause}] ${action}`;
}
