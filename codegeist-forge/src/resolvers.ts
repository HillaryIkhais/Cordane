/**
 * Cordane — Contract Control
 * Forge resolvers.
 *
 * Every resolver is a thin shell around the shared action layer:
 *
 *   1. Construct a store for THIS invocation. Nothing tenant-bearing lives at
 *      module scope, so one installation can never see another installation's
 *      data.
 *   2. Open a unit of work.
 *   3. Run the shared action, which stages every change.
 *   4. Claim the contract revision, verify it did not move, and commit every
 *      staged change in ONE transaction.
 *
 * Read-only resolvers skip the lock and the commit entirely.
 *
 * A failure is reported truthfully. The resolvers never return a successful
 * result for work that did not happen.
 */

import {
  registerContract,
  extractControls,
  reviewControls,
  compareContractVersions,
  registerAmendment,
  recordAmendmentDecision,
  remapControlAmendment,
  getAmendmentImpact,
  createRemediationIssue,
  submitControlEvidence,
  verifyControlEvidence,
  approveControlVerification,
  getControlStatus,
  getControlRoom,
  generateAuditReceipt,
} from "./actions";
import { CordaneStore, type UnitOfWork } from "./kvs/store";
import { EvidenceType, type SpecialistFinding } from "./types";
import type { ObligationProposal } from "./actions/extract-actions";
import { ForgeBackend, RevisionConflictError, StorageLimitError } from "./kvs/backend";
import { ForgeJira, type JiraService } from "./jira";

/* ------------------------------------------------------------------ */
/* Dependency construction                                             */
/* ------------------------------------------------------------------ */

/**
 * Build the storage backend for this invocation.
 *
 * Inside Forge, `@forge/kvs` is auto-namespaced per installation, which gives
 * tenant isolation for free. Failures are reported truthfully.
 *
 * The in-memory backend is NEVER selected implicitly: a production
 * installation must not silently serve volatile, fabricated state. Tests
 * construct `MemoryBackend` explicitly.
 */
function buildBackend(): any {
  return new ForgeBackend();
}

/**
 * Build the Jira service for this invocation.
 *
 * Jira REST is reached through `@forge/api` `requestJira`. The in-memory fake
 * is NEVER selected implicitly: reporting remediation that was not actually
 * filed would be a false report. Failures propagate to the caller.
 */
function buildJira(): JiraService {
  return new ForgeJira();
}

function buildStore(): CordaneStore {
  return new CordaneStore(buildBackend());
}

/* ------------------------------------------------------------------ */
/* Authenticated identity                                              */
/* ------------------------------------------------------------------ */

/**
 * Account id derived from authenticated server-side invocation context.
 * Caller-supplied payload identities are never trusted for authorship,
 * review, approval or submission attribution. Fails closed when no
 * authenticated human identity is available.
 */
export function authenticatedAccountId(ctx: any): string | undefined {
  const c = ctx ?? {};
  const principal = (c.principal as { accountId?: string } | undefined) ?? {};
  const candidates = [c.accountId, c.actorAccountId, principal.accountId];
  for (const id of candidates) {
    if (typeof id === "string" && id.trim().length > 0) return id;
  }
  return undefined;
}

function requireHuman(ctx: any, purpose: string): string {
  const id = authenticatedAccountId(ctx);
  if (!id) throw new Error(`An authenticated human identity is required to ${purpose}`);
  return id;
}

/* ------------------------------------------------------------------ */
/* Mutation plumbing                                                   */
/* ------------------------------------------------------------------ */

export interface ActionContext {
  uow: UnitOfWork;
  store: CordaneStore;
  jira: JiraService;
  actor: string;
}

/**
 * Run a mutating action transactionally.
 *
 * The action runs while an exclusive lock is held, the contract's revision is
 * claimed, and the revision is re-checked immediately before the commit. If
 * the revision moved, the write is REFUSED with REVISION_CONFLICT rather than
 * overwriting a concurrent change.
 */
async function runMutation<T>(
  contractId: string | undefined,
  actor: string,
  fn: (ctx: ActionContext) => Promise<T>
): Promise<T> {
  const store = buildStore();
  const jira = buildJira();

  const execute = async (uow: UnitOfWork): Promise<T> => {
    const expectedRevision = contractId ? await uow.getContractRevision(contractId) : 0;
    const claimedRevision = contractId
      ? await uow.claimRevision(contractId, expectedRevision)
      : 0;

    const result = await fn({ uow, store, jira, actor });

    if (contractId) {
      // Re-read the revision strictly consistently. If it moved while we were
      // working, another writer committed and we must not overwrite it.
      const currentRevision = await store.getContractRevision(contractId);
      if (currentRevision !== expectedRevision) {
        throw new RevisionConflictError(
          `Contract ${contractId} was modified concurrently (expected revision ${expectedRevision}, current ${currentRevision}). No changes were written.`,
          { contractId, expectedRevision, currentRevision }
        );
      }
      uow.setContractRevision(contractId, claimedRevision);
      await uow.commit(uow.revisionMap(contractId, claimedRevision));
    } else {
      await uow.commit();
    }

    return result;
  };

  if (!contractId) {
    return execute(store.begin());
  }
  return store.withContractLock(contractId, execute);
}

/** Run a read-only action. */
async function runRead<T>(fn: (ctx: ActionContext) => Promise<T>): Promise<T> {
  const store = buildStore();
  return fn({ uow: store.begin(), store, jira: buildJira(), actor: "system" });
}

/**
 * Convert a thrown error into a truthful, typed failure payload.
 *
 * The UI and Rovo both need to distinguish "the action failed" from "the
 * action succeeded with a negative result". A failed action never returns a
 * success shape.
 */
export function toFailure(err: unknown): { error: string; code: string; detail?: unknown } {
  if (err instanceof RevisionConflictError) {
    return { error: err.message, code: err.code, detail: err.detail };
  }
  if (err instanceof StorageLimitError) {
    return { error: err.message, code: err.code, detail: err.detail };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { error: message, code: "ACTION_FAILED" };
}

/* ------------------------------------------------------------------ */
/* Resolvers                                                           */
/* ------------------------------------------------------------------ */


export async function registerAmendmentResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "register an amendment");
    const { contractId: cid } = require("./id");
    const contractId = payload.contractId ?? cid(payload.counterparty, payload.title);

    return await runMutation(contractId, actor, async ({ uow }) =>
      registerAmendment(
        {
          counterparty: payload.counterparty,
          title: payload.title,
          version: payload.version,
          originalDocumentReference: payload.originalDocumentReference,
          extractedText: payload.extractedText,
          effectiveDate: payload.effectiveDate,
          expiryDate: payload.expiryDate,
          priorVersionReferences: payload.priorVersionReferences,
          createdBy: actor,
          humanConfirmedStructuredResult: payload.humanConfirmedStructuredResult === true,
        },
        uow,
        actor
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function registerContractResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "register a contract");
    const { contractId: cid } = require("./id");
    const contractId = payload.contractId ?? cid(payload.counterparty, payload.title);

    // Registering a NEW version of an existing contract is an amendment:
    // route it through the atomic register + impact path. It can no longer
    // advance `currentVersion` without reconciliation.
    const reader = buildStore().begin();
    const existing = await reader.getContract(contractId);
    if (existing?.currentVersionId && existing.currentVersion !== payload.version) {
      return await registerAmendmentResolver(payload, ctx ?? payload?.context);
    }

    return await runMutation(contractId, actor, async ({ uow }) =>
      registerContract(
        {
          counterparty: payload.counterparty,
          title: payload.title,
          version: payload.version,
          originalDocumentReference: payload.originalDocumentReference,
          extractedText: payload.extractedText,
          effectiveDate: payload.effectiveDate,
          expiryDate: payload.expiryDate,
          priorVersionReferences: payload.priorVersionReferences,
          createdBy: actor,
        },
        uow,
        actor
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function extractControlsResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "extract controls");
    return await runMutation(payload.contractId, actor, async ({ uow }) => {
      const version = await uow.getVersion(payload.versionId);
      if (!version) {
        throw new Error(`Version ${payload.versionId} not found`);
      }
      const clauses = await uow.listClausesByVersion(version.versionId);

      if (payload.confirmedProposals === undefined) {
        // With no paid model or heuristic inference, extraction requires an
        // explicitly human-confirmed structured result. Fail truthfully.
        return extractControls(version, clauses, uow, actor);
      }
      if (payload.humanConfirmedStructuredResult !== true) {
        throw new Error("humanConfirmedStructuredResult=true is required; an agent cannot invent or silently confirm contractual obligations");
      }
      let suppliedProposals = payload.confirmedProposals;
      if (typeof suppliedProposals === "string") {
        try { suppliedProposals = JSON.parse(suppliedProposals); }
        catch (err: any) { throw new Error(`confirmedProposals is not valid JSON: ${err?.message ?? String(err)}`); }
      }
      if (!Array.isArray(suppliedProposals)) {
        throw new Error("confirmedProposals must be an array or JSON-encoded array of human-confirmed structured obligations");
      }
      const confirmedProposals = suppliedProposals as ObligationProposal[];
      return extractControls(version, clauses, uow, actor, {
        propose: async () => ({ ok: true, obligations: confirmedProposals }),
      });
    });
  } catch (err) {
    return toFailure(err);
  }
}

/**
 * Accept specialist findings as an array (UI / Rovo JSON payloads) or as a
 * JSON-encoded array string. A malformed payload is a truthful error, never
 * silently treated as "no findings".
 */
export function parseSpecialistFindings(value: unknown): SpecialistFinding[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value as SpecialistFinding[];
  if (typeof value === "string") {
    if (value.trim().length === 0) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch (err: any) {
      throw new Error(`specialistFindings is not valid JSON: ${err?.message ?? String(err)}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error("specialistFindings must decode to an array of findings");
    }
    return parsed as SpecialistFinding[];
  }
  throw new Error("specialistFindings must be an array or a JSON-encoded array");
}

export async function reviewControlsResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "review a control");
    const specialistFindings = parseSpecialistFindings(payload.specialistFindings);
    return await runMutation(payload.contractId, actor, async ({ uow }) => {
      const control = await uow.findControlAnywhere(payload.controlId);
      if (!control) {
        throw new Error(`Control ${payload.controlId} not found`);
      }
      return reviewControls(
        {
          controlId: payload.controlId,
          specialistFindings,
          reviewer: actor, // authenticated server identity; payload cannot override
          autoApproveLowRisk: payload.autoApproveLowRisk,
        },
        uow,
        actor
      );
    });
  } catch (err) {
    return toFailure(err);
  }
}

export async function compareVersionsResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "compare contract versions");
    return await runMutation(payload.contractId, actor, async ({ uow }) => {
      const prior = await uow.getVersion(payload.priorVersionId);
      const next = await uow.getVersion(payload.newVersionId);
      if (!prior || !next) {
        throw new Error(
          `Version not found: ${payload.priorVersionId} / ${payload.newVersionId}`
        );
      }
      if (prior.contractId !== next.contractId) {
        throw new Error(
          `Versions belong to different contracts (${prior.contractId} and ${next.contractId})`
        );
      }
      const priorClauses = await uow.listClausesByVersion(prior.versionId);
      const newClauses = await uow.listClausesByVersion(next.versionId);
      return compareContractVersions(
        {
          contractId: prior.contractId,
          priorVersion: prior,
          newVersion: next,
          priorClauses,
          newClauses,
          submittedBy: actor,
        },
        uow,
        actor
      );
    });
  } catch (err) {
    return toFailure(err);
  }
}

export async function getAmendmentImpactResolver(payload: any): Promise<any> {
  try {
    return await runRead(async ({ uow, jira }) =>
      getAmendmentImpact(payload.impactId, uow, {
        getIssue: async (key: string) => {
          const issue = await jira.getIssue(key);
          return issue ? { key: issue.key, status: issue.status } : null;
        },
      })
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function amendmentDecisionResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "decide an amendment");
    const impactId = payload.impactId;
    if (!impactId) throw new Error("impactId is required");
    const decision = payload.decision ?? payload.humanDecision;
    if (decision !== "APPROVED" && decision !== "REJECTED" && decision !== "PENDING") {
      throw new Error('decision must be "APPROVED", "REJECTED" or "PENDING"');
    }

    let contractId = payload.contractId;
    if (!contractId) {
      const reader = buildStore().begin();
      const impact = await reader.findImpactAnywhere(impactId);
      if (!impact) throw new Error(`Amendment impact ${impactId} not found`);
      contractId = impact.contractId;
    }

    return await runMutation(contractId, actor, async ({ uow }) =>
      recordAmendmentDecision(
        { impactId, decision, reason: payload.reason ?? payload.humanDecisionReason },
        uow,
        actor
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}


export async function remapControlResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "remap an amendment");
    const controlId = payload.controlId;
    if (!controlId) throw new Error("controlId is required");

    let contractId = payload.contractId;
    if (!contractId) {
      const reader = buildStore().begin();
      const control = await reader.findControlAnywhere(controlId);
      if (!control) throw new Error(`Control ${controlId} not found`);
      contractId = control.contractId;
    }

    return await runMutation(contractId, actor, async ({ uow }) =>
      remapControlAmendment(
        {
          controlId,
          sourceQuote: payload.sourceQuote,
          requiredAction: payload.requiredAction,
          acceptanceCriteria: payload.acceptanceCriteria,
          ...(payload.deadline !== undefined ? { deadline: payload.deadline } : {}),
          triggerOrCondition: payload.triggerOrCondition,
          requiredEvidence: payload.requiredEvidence,
          clauseIdentifier: payload.clauseIdentifier,
          sourceClause: payload.sourceClause,
          sourceVersion: payload.sourceVersion,
          approvalScope: payload.approvalScope,
        },
        uow,
        actor
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function createRemediationResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "create remediation");
    return await runMutation(payload.contractId, actor, async ({ uow, jira }) => {
      const control = await uow.findControlAnywhere(payload.controlId);
      if (!control) {
        throw new Error(`Control ${payload.controlId} not found`);
      }
      return createRemediationIssue(
        {
          controlId: payload.controlId,
          projectKey: payload.projectKey,
          summary: payload.summary,
          description: payload.description,
          issueType: payload.issueType ?? "Task",
          labels: payload.labels,
          assigneeAccountId: payload.assigneeAccountId,
        },
        uow,
        jira,
        actor
      );
    });
  } catch (err) {
    return toFailure(err);
  }
}

/** Evidence types are a closed set; anything else is a truthful error. */
export function normaliseEvidenceType(value: unknown): EvidenceType {
  if (value === undefined || value === null || value === "") return EvidenceType.DOCUMENT;
  const candidate = String(value);
  const allowed = Object.values(EvidenceType) as string[];
  if (allowed.includes(candidate)) return candidate as EvidenceType;
  throw new Error(`evidenceType must be one of ${allowed.join(", ")}; received "${candidate}"`);
}

export async function submitEvidenceResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "submit evidence");
    return await runMutation(payload.contractId, actor, async ({ uow }) => {
      const control = await uow.findControlAnywhere(payload.controlId);
      if (!control) {
        throw new Error(`Control ${payload.controlId} not found`);
      }
      return submitControlEvidence(
        {
          controlId: payload.controlId,
          evidenceReference: payload.evidenceReference,
          evidenceType: normaliseEvidenceType(payload.evidenceType),
          submitter: actor,
          contractVersion: payload.contractVersion,
          evidenceContent: payload.evidenceContent,
          contentType: payload.contentType,
          evidenceScope: payload.evidenceScope,
          evidenceSource: payload.evidenceSource ?? payload.evidenceReference,
        },
        uow,
        actor
      );
    });
  } catch (err) {
    return toFailure(err);
  }
}

export async function verifyEvidenceResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context ?? payload?._context, "verify evidence");
    const evidenceId = payload.evidenceId;
    if (!evidenceId) throw new Error("evidenceId is required");
    if (!payload.contractId) throw new Error("contractId is required for verify_control_evidence");

    return await runMutation(payload.contractId, actor, async ({ uow }) => {
      const evidence = await uow.findEvidenceAnywhere(evidenceId);
      if (!evidence) throw new Error(`Evidence ${evidenceId} not found`);
      return verifyControlEvidence({ evidenceId, reviewer: actor }, uow, actor);
    });
  } catch (err) {
    return toFailure(err);
  }
}

export async function approveControlVerificationResolver(payload: any, ctx?: any): Promise<any> {
  try {
    const actor = requireHuman(ctx ?? payload?.context, "approve verification");
    const evidenceId = payload.evidenceId;
    if (!evidenceId) throw new Error("evidenceId is required");

    let contractId = payload.contractId;
    if (!contractId) {
      const reader = buildStore().begin();
      const evidence = await reader.findEvidenceAnywhere(evidenceId);
      if (!evidence) throw new Error(`Evidence ${evidenceId} not found`);
      const control = await reader.findControlAnywhere(evidence.controlId);
      if (!control) throw new Error(`Control ${evidence.controlId} not found`);
      contractId = control.contractId;
    }

    return await runMutation(contractId, actor, async ({ uow }) =>
      approveControlVerification(
        { evidenceId, approvalScope: payload.approvalScope },
        uow,
        actor
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}

/**
 * Control status.
 *
 * Three shapes, depending on what the caller supplies:
 *
 *   - `controlId`      -> one control's full status.
 *   - `issueKey`       -> the control linked to that Jira issue (issue panel).
 *   - neither          -> the whole Control Room (global and project pages).
 */
export async function getControlStatusResolver(payload: any): Promise<any> {
  try {
    if (!payload || (!payload.controlId && !payload.issueKey)) {
      return await runRead(async ({ uow }) => getControlRoom(uow));
    }

    if (payload.controlId) {
      return await runRead(async ({ uow, jira }) =>
        getControlStatus(
          { controlId: payload.controlId },
          uow,
          {
            getIssue: async (key: string) => {
              const issue = await jira.getIssue(key);
              return issue ? { key: issue.key, status: issue.status } : null;
            },
          }
        )
      );
    }

    // Issue panel: find the control whose remediation work is this issue.
    const issueKey = payload.issueKey;
    const room = await runRead(async ({ uow }) => getControlRoom(uow));
    const match = room.controls.find((c) => c.linkedJiraIssueIds.includes(issueKey));
    if (!match) {
      return {
        control: null,
        evidence: [],
        verificationOutcome: undefined,
        linkedJiraIssues: [],
        amendmentImpacts: [],
        message: `No Cordane control is linked to ${issueKey}.`,
      };
    }
    return await runRead(async ({ uow, jira }) =>
      getControlStatus(
        { controlId: match.controlId },
        uow,
        {
          getIssue: async (key: string) => {
            const issue = await jira.getIssue(key);
            return issue ? { key: issue.key, status: issue.status } : null;
          },
        }
      )
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function generateAuditReceiptResolver(payload: any): Promise<any> {
  try {
    return await runRead(async ({ uow }) =>
      generateAuditReceipt(payload.controlId, payload.evidenceId, uow)
    );
  } catch (err) {
    return toFailure(err);
  }
}

/** The audit trail for a contract. Read-only, eventually consistent. */
export async function getAuditTrailResolver(payload: any): Promise<any> {
  try {
    return await runRead(async ({ uow }) => ({
      contractId: payload.contractId,
      entries: await uow.listAudit(payload.contractId),
    }));
  } catch (err) {
    return toFailure(err);
  }
}

export const resolvers = {
  registerContractResolver,
  registerAmendmentResolver,
  extractControlsResolver,
  reviewControlsResolver,
  compareVersionsResolver,
  amendmentDecisionResolver,
  remapControlResolver,
  getAmendmentImpactResolver,
  createRemediationResolver,
  submitEvidenceResolver,
  verifyEvidenceResolver,
  getControlStatusResolver,
  generateAuditReceiptResolver,
  getAuditTrailResolver,
};

export default resolvers;
