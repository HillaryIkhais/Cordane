/**
 * Cordane — Contract Control
 * Action: register_contract
 *
 * Registers a signed agreement or amendment. Stores metadata, calculates a
 * document hash so identical documents are distinguished from changed ones,
 * segments the document into source-addressable clauses, and returns warnings
 * when required metadata cannot be determined.
 *
 * The whole registration — contract, version, clauses, contract index entry
 * and audit entry — is one transaction.
 */

import crypto from "crypto";
import {
  ContractReviewState,
  ExtractionState,
  ChangeClassification,
  type Contract,
  type ContractVersion,
  type RegisterContractResult,
  type Clause,
  type ContractSummary,
  type ISODateString,
} from "../types";
import { contractId, versionId, now } from "../id";
import type { UnitOfWork } from "../kvs/store";
import { auditEntry } from "../kvs/store";

export interface RegisterContractInput {
  counterparty: string;
  title: string;
  version: string;
  originalDocumentReference: string;
  extractedText: string;
  effectiveDate?: ISODateString;
  expiryDate?: ISODateString;
  priorVersionReferences?: string[];
  createdBy: string;
  /**
   * Required for amendments: explicit authenticated-human confirmation that
   * contractual interpretation, classification and mapped obligations were
   * reviewed. Caller-supplied confirmation alone never verifies evidence;
   * server-side authenticated identity + separate human checkpoints apply.
   */
  humanConfirmedStructuredResult?: boolean;
}

export function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/**
 * Segment a contract into clauses.
 *
 * Clause segmentation is deterministic and uses no model inference: it finds
 * numbered headings and splits on them. Every clause keeps the exact source
 * text and a character anchor so a quote can be located back in the document.
 */
export function segmentClauses(text: string, versionId: string): Clause[] {
  const clauses: Clause[] = [];
  const heading = /^\s*(\d+(?:\.\d+)*)[.)]?\s+(.{3,})$/gm;
  const matches: Array<{ identifier: string; title: string; index: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = heading.exec(text)) !== null) {
    matches.push({ identifier: match[1], title: match[2].trim(), index: match.index });
  }

  if (matches.length === 0) {
    // No numbered headings: treat the whole document as one clause so that
    // extraction can still ground every obligation in the source text.
    const trimmed = text.trim();
    if (trimmed.length > 0) {
      clauses.push({
        clauseId: `CLAUSE-${versionId}-000`,
        versionId,
        clauseIdentifier: undefined,
        originalText: trimmed,
        textAnchor: `0:${trimmed.length}`,
        changeStatus: ChangeClassification.NO_MATERIAL_EFFECT,
      });
    }
    return clauses;
  }

  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const body = text.slice(start, end).trim();
    clauses.push({
      clauseId: `CLAUSE-${versionId}-${matches[i].identifier.replace(/\./g, "_")}`,
      versionId,
      clauseIdentifier: matches[i].identifier,
      originalText: body,
      textAnchor: `${start}:${end - start}`,
      changeStatus: ChangeClassification.NO_MATERIAL_EFFECT,
    });
  }

  return clauses;
}

/**
 * Register a contract and a version of it.
 *
 * Idempotent with respect to (contract, version, documentHash): re-registering
 * an identical document returns the existing record without creating a
 * duplicate. Registering a NEW version of an existing contract updates the
 * contract's current version and links the previous one.
 */
export async function registerContract(
  input: RegisterContractInput,
  uow: UnitOfWork,
  actor: string
): Promise<RegisterContractResult> {
  const warnings: string[] = [];

  if (!input.extractedText || input.extractedText.trim().length === 0) {
    throw new Error(
      "Text extraction produced no readable content. Scanned documents are not supported — provide a text-based PDF or paste the contract text."
    );
  }

  const documentHash = sha256Hex(input.extractedText);
  const id = contractId(input.counterparty, input.title);
  const timestamp = now();

  const existing = await uow.getContract(id);

  // No shared-action caller can bypass amendment confirmation merely by
  // registering a new version directly instead of calling registerAmendment.
  if (existing?.currentVersionId && existing.currentVersion !== input.version && input.humanConfirmedStructuredResult !== true) {
    throw new Error(
      "humanConfirmedStructuredResult=true is required before committing an amendment; no change was committed"
    );
  }

  // Idempotency: same contract, same version label, same document.
  if (existing && existing.currentVersion === input.version && existing.documentHash === documentHash) {
    const version = await uow.getVersion(existing.currentVersionId ?? "");
    return {
      contract: existing,
      version: version ?? ({} as ContractVersion),
      warnings: ["Document already registered; no duplicate created"],
    };
  }

  const version: ContractVersion = {
    versionId: versionId(id, input.version, timestamp),
    contractId: id,
    version: input.version,
    originalDocumentReference: input.originalDocumentReference,
    documentHash,
    uploadedAt: timestamp,
    uploadedBy: input.createdBy,
    previousVersion: existing?.currentVersionId,
    extractionState: ExtractionState.COMPLETED,
    extractedText: input.extractedText,
  };

  const clauses = segmentClauses(input.extractedText, version.versionId);
  version.clauseIdentifiers = clauses.map((c) => c.clauseIdentifier).filter(Boolean) as string[];

  if (clauses.length === 0) {
    version.extractionState = ExtractionState.REQUIRES_HUMAN_REVIEW;
    warnings.push("No clause structure detected — human review required before controls can be compiled");
  }

  const priorVersionReferences = existing
    ? [...new Set([...(existing.priorVersionReferences ?? []), ...(existing.currentVersionId ? [existing.currentVersionId] : []), ...(input.priorVersionReferences ?? [])])]
    : input.priorVersionReferences ?? [];

  const contract: Contract = {
    contractId: id,
    counterparty: input.counterparty,
    title: input.title,
    effectiveDate: input.effectiveDate ?? existing?.effectiveDate,
    expiryDate: input.expiryDate ?? existing?.expiryDate,
    currentVersion: input.version,
    currentVersionId: version.versionId,
    priorVersionReferences,
    originalDocumentReference: input.originalDocumentReference,
    documentHash,
    reviewState: ContractReviewState.PENDING_APPROVAL,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
    createdBy: existing?.createdBy ?? input.createdBy,
    updatedBy: input.createdBy,
  };

  if (!contract.effectiveDate) warnings.push("Effective date not provided");
  if (!contract.expiryDate) warnings.push("Expiry date not provided");
  if (!input.counterparty || input.counterparty.trim().length === 0) {
    warnings.push("Counterparty not identifiable — requires human review");
  }
  if (existing) {
    warnings.push(`Registered ${input.version} as a new version of ${id} (previous: ${existing.currentVersion})`);
  }

  uow.setContract(contract);
  uow.setVersion(version);
  await uow.setClauses(version.versionId, clauses);

  const summary: ContractSummary = {
    contractId: id,
    counterparty: contract.counterparty,
    title: contract.title,
    currentVersion: contract.currentVersion,
    currentVersionId: contract.currentVersionId,
    reviewState: contract.reviewState,
    updatedAt: contract.updatedAt,
  };
  await uow.upsertContractSummary(summary);

  uow.addContractAudit(
    id,
    auditEntry("register_contract", actor, "contract", id, {
      version: input.version,
      documentHash,
      clauseCount: clauses.length,
      isAmendment: Boolean(existing),
    }, timestamp)
  );

  return { contract, version, warnings };
}
