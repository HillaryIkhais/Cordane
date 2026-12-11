/**
 * Cordane — Contract Control
 * Action: extract_controls
 *
 * Compiles contractual obligations into clause-grounded controls.
 *
 * Grounding rule: a control may only exist if its source quote appears
 * VERBATIM in the source clause. This is enforced deterministically. Semantic
 * interpretation requires explicitly human-confirmed structured proposals;
 * this action never silently invents obligations. A proposed obligation whose
 * quote cannot be found in the document is rejected outright, not downgraded.
 *
 * Unsupported fields (dates, amounts, consequences) are left unknown and the
 * control is flagged for human review rather than invented.
 */

import {
  VerificationOutcome,
  ControlStatus,
  ObligationType,
  ResponsibleParty,
  RiskLevel,
  type Control,
  type DecisionRecord,
  type SpecialistFinding,
  type ExtractControlsResult,
  type ContractVersion,
  type Clause,
} from "../types";
import { controlId, decisionId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";

/** Below this confidence the control is flagged for human review. */
export const LOW_CONFIDENCE_THRESHOLD = 0.6;

/**
 * Normalise a quote for grounding comparison: collapse whitespace and case.
 * This tolerates PDF line-wrapping without weakening the verbatim rule.
 */
export function normaliseForGrounding(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * A quote is grounded if it appears in the clause text.
 *
 * The rule is deliberately one-directional: the quote must be present in the
 * clause. A model that returns a span wider than the clause it cites has
 * cited something it cannot ground, and the proposal is rejected rather than
 * accepted on the strength of the clause being a substring of the quote.
 */
export function isGrounded(quote: string | undefined, clauseText: string): boolean {
  if (!quote || quote.trim().length === 0) return false;
  const q = normaliseForGrounding(quote);
  const c = normaliseForGrounding(clauseText);
  if (q.length === 0 || c.length === 0) return false;
  return c.includes(q);
}

/** A candidate obligation proposed by a human-confirmed structured result. */
export interface ObligationProposal {
  sourceClauseId?: string;
  clauseIdentifier?: string;
  obligationType?: string;
  responsibleParty?: string;
  requiredAction?: string;
  triggerOrCondition?: string;
  deadline?: { value: number; unit: "hours" | "days" | "months" | "years"; recurring?: boolean };
  requiredEvidence?: string[];
  acceptanceCriteria?: string[];
  consequenceOfNonFulfilment?: string;
  riskLevel?: string;
  riskReason?: string;
  recommendedOwner?: string;
  confidence?: number;
  ambiguous?: boolean;
  unresolvedQuestions?: string[];
  sourceQuote?: string;
}

/**
 * Options for extraction.
 *
 * `propose` supplies explicitly human-confirmed structured obligations. The
 * action still validates clause identity, verbatim quotation, required
 * criteria and provenance. With no `propose`, it fails closed; no paid model
 * or heuristic fallback invents contractual meaning.
 */
export interface ExtractControlsOptions {
  propose?: (
    clauses: Clause[],
    version: ContractVersion
  ) => Promise<{ ok: true; obligations: ObligationProposal[] } | { ok: false; error: string }>;
}

/**
 * Extract controls from a contract version.
 *
 * Every human-confirmed candidate is validated deterministically against the
 * source document. The whole extraction — controls, decision records, audit
 * entry — commits as one transaction. Uninterpreted clauses are not converted
 * into invented obligations.
 */
export async function extractControls(
  version: ContractVersion,
  clauses: Clause[],
  uow: UnitOfWork,
  actor: string,
  options: ExtractControlsOptions = {}
): Promise<ExtractControlsResult> {
  const controls: Control[] = [];
  const decisionRecords: DecisionRecord[] = [];
  const requiresHumanReview: string[] = [];
  const warnings: string[] = [];

  const text = version.extractedText ?? "";
  if (!text || clauses.length === 0) {
    warnings.push("No source text or clauses available; no controls were compiled");
    return {
      contractId: version.contractId,
      version: version.version,
      controls,
      decisionRecords,
      requiresHumanReview,
      warnings,
    };
  }

  const extraction = options.propose
    ? await options.propose(clauses, version)
    : {
        ok: false as const,
        error:
          "No explicitly human-confirmed structured obligations were supplied. " +
          "Deterministic validation cannot infer arbitrary contractual meaning; no paid model is used.",
      };
  if (!extraction.ok) {
    // Truthful failure. Never fabricate obligations to fill the gap.
    warnings.push(`Obligation extraction failed: ${extraction.error}. No controls were created.`);
    uow.addContractAudit(
      version.contractId,
      auditEntry("extract_controls_failed", actor, "contract", version.contractId, {
        version: version.version,
        error: extraction.error,
      })
    );
    return {
      contractId: version.contractId,
      version: version.version,
      controls,
      decisionRecords,
      requiresHumanReview,
      warnings,
    };
  }

  const clauseById = new Map(clauses.map((c) => [c.clauseId, c]));
  const timestamp = now();

  const clauseByIdentifier = new Map(clauses.map((c) => [c.clauseIdentifier ?? c.clauseId, c]));

  for (const cand of extraction.obligations) {
    const clause =
      (cand.sourceClauseId ? clauseById.get(cand.sourceClauseId) : undefined) ??
      (cand.clauseIdentifier ? clauseByIdentifier.get(cand.clauseIdentifier) : undefined);
    if (!cand.sourceClauseId && !cand.clauseIdentifier) {
      warnings.push(
        `Rejected an obligation with no source clause: "${(cand.requiredAction ?? "").slice(0, 60)}"`
      );
      continue;
    }

    if (!clause) {
      warnings.push(`Rejected an obligation citing an unknown clause: ${cand.sourceClauseId ?? cand.clauseIdentifier}`);
      continue;
    }

    // GRADING RULE: the source quote must appear verbatim in the clause.
    // An ungrounded proposal never becomes a control.
    const grounded = isGrounded(cand.sourceQuote, clause.originalText);
    if (!grounded) {
      warnings.push(
        `Rejected an obligation for clause ${cand.clauseIdentifier ?? cand.sourceClauseId}: its source quote does not appear in the document`
      );
      continue;
    }

    const confidence = cand.confidence ?? 1;
    const ambiguous = cand.ambiguous === true;
    const missingAcceptanceCriteria = !cand.acceptanceCriteria || cand.acceptanceCriteria.length === 0;
    const needsReview = confidence < LOW_CONFIDENCE_THRESHOLD || ambiguous || missingAcceptanceCriteria;

    const control: Control = {
      controlId: controlId(version.contractId, clause.clauseId, controls.length + 1),
      contractId: version.contractId,
      sourceVersion: version.version,
      sourceClause: clause.clauseId,
      clauseIdentifier: clause.clauseIdentifier,
      // The grounded quote itself — the excerpt that can be found verbatim in
      // the source clause. This is what the verification layer re-checks.
      sourceQuote: cand.sourceQuote!.trim(),
      obligationType: normalizeObligationType(cand.obligationType),
      responsibleParty: normalizeResponsibleParty(cand.responsibleParty),
      requiredAction: cand.requiredAction ?? "",
      triggerOrCondition: cand.triggerOrCondition,
      deadline: cand.deadline,
      requiredEvidence: cand.requiredEvidence ?? [],
      acceptanceCriteria: cand.acceptanceCriteria ?? [],
      consequenceOfNonFulfilment: cand.consequenceOfNonFulfilment,
      internalOwner: cand.recommendedOwner,
      recommendedOwner: cand.recommendedOwner,
      riskLevel: normalizeRiskLevel(cand.riskLevel),
      riskReason: cand.riskReason ?? "No risk reason supplied by the source text",
      // A newly extracted control has not been adjudicated yet. It only
      // becomes APPROVED/ACTIVE through `review_controls`.
      status: ControlStatus.REQUIRES_REVIEW,
      linkedJiraIssueIds: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      createdBy: version.uploadedBy,
    };

    if (needsReview) {
      requiresHumanReview.push(control.controlId);
      warnings.push(
        `Control ${control.controlId} requires human review (confidence=${confidence}, ambiguous=${ambiguous}, acceptanceCriteria=${missingAcceptanceCriteria ? "missing" : "present"})`
      );
    }

    await uow.upsertControl(version.contractId, control);
    controls.push(control);

    const finding: SpecialistFinding = {
      specialist: "LEGAL",
      claim: `Extracted obligation: ${control.requiredAction}`,
      sourceReference: clause.clauseId,
      concern: ambiguous ? "Ambiguous clause language — requires legal review" : undefined,
      proposedAction: needsReview ? "Human review before approval" : "Approve control",
      unresolvedQuestions: cand.unresolvedQuestions ?? [],
      confidence: confidence >= 0.8 ? "HIGH" : confidence >= LOW_CONFIDENCE_THRESHOLD ? "MEDIUM" : "LOW",
    };

    const record: DecisionRecord = {
      recordId: decisionId(control.controlId, timestamp),
      contractId: version.contractId,
      controlId: control.controlId,
      specialistFindings: [finding],
      conflicts: [],
      adjudicationResult: needsReview
        ? VerificationOutcome.REQUIRES_HUMAN_REVIEW
        : VerificationOutcome.VERIFIED,
      adjudicationReason: needsReview
        ? "Extraction flagged for human review"
        : "Source quote verified verbatim against the document; awaiting operational approval",
      humanApprovalRequired: needsReview,
      finalDecisionHistory: [
        {
          outcome: needsReview
            ? VerificationOutcome.REQUIRES_HUMAN_REVIEW
            : VerificationOutcome.VERIFIED,
          reason: "Initial extraction",
          decidedBy: "AUTO",
          decidedAt: timestamp,
        },
      ],
      createdAt: timestamp,
    };

    await uow.appendDecision(version.contractId, record);
    decisionRecords.push(record);
  }

  if (controls.length === 0 && extraction.obligations.length > 0) {
    warnings.push(
      "Every proposed obligation failed source-grounding validation. No controls were created from this document."
    );
  }

  uow.addContractAudit(
    version.contractId,
    auditEntry("extract_controls", actor, "contract", version.contractId, {
      version: version.version,
      proposed: extraction.obligations.length,
      accepted: controls.length,
      rejected: extraction.obligations.length - controls.length,
      requiresHumanReview: requiresHumanReview.length,
    })
  );

  return {
    contractId: version.contractId,
    version: version.version,
    controls,
    decisionRecords,
    requiresHumanReview,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Normalisation                                                      */
/* ------------------------------------------------------------------ */

/** Normalise an obligation type. Enum values are lower-case. */
export function normalizeObligationType(v: string | undefined): ObligationType {
  const t = (v ?? "other").trim().toLowerCase();
  const match = Object.values(ObligationType).find((x) => x === t);
  return match ?? ObligationType.OTHER;
}

/** Normalise a responsible party. Enum values are lower-case. */
export function normalizeResponsibleParty(v: string | undefined): ResponsibleParty {
  const t = (v ?? "supplier").trim().toLowerCase();
  if (t === "customer") return ResponsibleParty.CUSTOMER;
  if (t === "both") return ResponsibleParty.BOTH;
  return ResponsibleParty.SUPPLIER;
}

/**
 * Normalise a risk level.
 *
 * The comparison is case-insensitive on purpose: models write "high", "High"
 * and "HIGH" interchangeably, and a risk level that silently falls back to
 * MEDIUM would defeat the human-approval gate.
 */
export function normalizeRiskLevel(v: string | undefined): RiskLevel {
  const t = (v ?? "medium").trim().toUpperCase();
  const match = Object.values(RiskLevel).find((x) => x === t);
  return match ?? RiskLevel.MEDIUM;
}
