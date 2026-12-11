/**
 * Independent amendment guard.
 *
 * The change classifier can hallucinate `NO_MATERIAL_EFFECT`. This layer
 * cannot rely on that verdict: it independently checks for contractual fact
 * changes before accepting no-material-effect. It preserves genuine
 * punctuation / formatting changes. Uncertainty is conservative, not silently
 * no-effect.
 */

import { ChangeClassification } from "../types";

export interface MaterialChangeGuardResult {
  materialChange: boolean;
  /** Recommended classification when a factual change is found / cannot be ruled out. */
  classification?: ChangeClassification;
  /** Material facts affected. */
  facts: string[];
  /** Human-readable reason. */
  reason: string;
  /** We could not safely determine no-material-effect. */
  uncertain?: boolean;
}

export type IndependentMaterialChangeVerifier = (
  oldText: string,
  newText: string,
  proposedClassification?: ChangeClassification
) => Promise<MaterialChangeGuardResult>;

export function surfaceEquivalent(oldText: string, newText: string): boolean {
  const normalise = (text: string) =>
    text
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[.,;:!?()[\]{}'"`]/g, "")
      .trim();
  return normalise(oldText) === normalise(newText);
}

function singularUnit(unit: string): string {
  return unit.toLowerCase().replace(/s$/, "").replace("hour", "hour").replace("day", "day");
}

function extractDurations(text: string): string[] {
  const found: string[] = [];
  const re = /(\d+(?:\.\d+)?)[-\s]+(hour|hours|day|days|week|weeks|month|months|year|years|minute|minutes)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    found.push(`${match[1]}:${singularUnit(match[2])}`);
  }
  return [...new Set(found)].sort();
}

function extractRequiredActions(text: string): string[] {
  const found: string[] = [];
  const re = /\b(?:supplier|vendor|provider|customer|client)\s+(?:shall|must|will|is required to)\s+([^.;]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const action = match[1].trim().toLowerCase().replace(/\s+/g, " ");
    if (action) found.push(action);
  }
  return [...new Set(found)].sort();
}

function extractResponsibleParties(text: string): string[] {
  const found: string[] = [];
  const re = /\b(supplier|vendor|provider|customer|client|clinic|organization|organisation)\s+(?:shall|must|will|is required to|agrees to)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) found.push(match[1].toLowerCase());
  return [...new Set(found)].sort();
}

function setsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function keywordSet(text: string, keywords: string[]): string[] {
  const lower = text.toLowerCase();
  return keywords.filter((keyword) => lower.includes(keyword)).sort();
}

function extractConditions(text: string): string[] {
  const found: string[] = [];
  const re = /\b(unless|except|provided that|subject to|notwithstanding|if not)\s+([^.;\n]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    found.push(`${match[1].toLowerCase()} ${match[2].trim().toLowerCase().replace(/\s+/g, " ")}`);
  }
  // Condition keyword presence catches introduction/removal when no
  // predicate can be parsed. Broader semantic checks remain with verifier.
  if (found.length === 0) found.push(...keywordSet(text, EXCEPTION_MARKERS));
  return [...new Set(found)].sort();
}

const EXCEPTION_MARKERS = ["unless", "except", "exception", "provided that", "subject to", "waiver", "exemption", "if not", "notwithstanding"];
const TRIGGER_MARKERS = ["on discovery", "upon discovery", "immediately", "on notice", "upon notice", "after", "before", "when", "upon"];
const EVIDENCE_MARKERS = ["soc 2", "soc2", "report", "certificate", "attestation", "audit", "evidence", "record", "records", "log", "logs", "proof", "approval", "notice", "invoice", "confirmation"];
const SCOPE_MARKERS = ["patient data", "customer data", "personal data", "confidential", "security incident", "data breach", "clinic", "patient", "customer", "vendor", "supplier", "service", "system", "account", "region", "territory", "user", "employee"];

/** Independent deterministic checks. Anything not cleared as formatting is checked / fails closed. */
export function deterministicMaterialChange(oldText: string, newText: string): MaterialChangeGuardResult | undefined {
  if (surfaceEquivalent(oldText, newText)) {
    return { materialChange: false, facts: [], reason: "Only punctuation, spelling surface, spacing, or formatting changed; no obligation fact changed." };
  }

  const facts: string[] = [];

  const oldDurations = extractDurations(oldText);
  const newDurations = extractDurations(newText);
  if (!setsEqual(oldDurations, newDurations)) facts.push("deadline");

  const oldActions = extractRequiredActions(oldText);
  const newActions = extractRequiredActions(newText);
  if (!setsEqual(oldActions, newActions)) facts.push("required action");

  const oldParties = extractResponsibleParties(oldText);
  const newParties = extractResponsibleParties(newText);
  if (!setsEqual(oldParties, newParties)) facts.push("responsible party");

  const oldExceptions = extractConditions(oldText);
  const newExceptions = extractConditions(newText);
  if (!setsEqual(oldExceptions, newExceptions)) facts.push("conditions or exceptions");

  const oldTriggers = keywordSet(oldText, TRIGGER_MARKERS);
  const newTriggers = keywordSet(newText, TRIGGER_MARKERS);
  if (!setsEqual(oldTriggers, newTriggers)) facts.push("trigger");

  const oldEvidence = keywordSet(oldText, EVIDENCE_MARKERS);
  const newEvidence = keywordSet(newText, EVIDENCE_MARKERS);
  if (!setsEqual(oldEvidence, newEvidence)) facts.push("evidence standard");

  // Scope checks are conservative keyword presence checks. Missing matches are
  // not proof; LLM verifier / human review still applies.
  const oldScope = keywordSet(oldText, SCOPE_MARKERS);
  const newScope = keywordSet(newText, SCOPE_MARKERS);
  if (!setsEqual(oldScope, newScope)) facts.push("scope");

  if (facts.includes("deadline") || facts.includes("trigger")) {
    return { materialChange: true, classification: ChangeClassification.CHANGES_DEADLINE_OR_TRIGGER, facts, reason: `Independent check found changed ${facts.join(", ")}.` };
  }
  if (facts.includes("conditions or exceptions")) {
    return { materialChange: true, classification: ChangeClassification.CHANGES_EXCEPTION_OR_CONDITION, facts, reason: `Independent check found changed ${facts.join(", ")}.` };
  }
  if (facts.includes("evidence standard")) {
    return { materialChange: true, classification: ChangeClassification.CHANGES_EVIDENCE_STANDARD, facts, reason: `Independent check found changed ${facts.join(", ")}.` };
  }
  if (facts.length > 0) {
    return { materialChange: true, classification: ChangeClassification.MODIFIES_REQUIREMENT, facts, reason: `Independent check found changed ${facts.join(", ")}.` };
  }

  return undefined; // not established either way
}

async function verifyNoMaterialEffectWithLLM(oldText: string, newText: string): Promise<MaterialChangeGuardResult> {
  const { llm } = await import("../llm");
  const result = await llm.completeJson<Partial<MaterialChangeGuardResult>>(
    [
      {
        role: "system",
        content:
          "You are an independent contractual obligation-delta checker. Another model said NO_MATERIAL_EFFECT. " +
          "Do not trust it. Check for any material change. Return ONLY JSON.",
      },
      {
        role: "user",
        content: [
          "Compare OLD and NEW clause text. Check independently:",
          "- required action", "- deadline", "- trigger", "- responsible party", "- conditions/exceptions", "- evidence standard", "- scope", "",
          "Return: { \"materialChange\": boolean, \"classification\": one of CHANGES_DEADLINE_OR_TRIGGER, CHANGES_EXCEPTION_OR_CONDITION, CHANGES_EVIDENCE_STANDARD, MODIFIES_REQUIREMENT, REMOVES_REQUIREMENT, INTRODUCES_REQUIREMENT, or null, \"facts\": string[], \"reason\": string, \"uncertain\": boolean }",
          "materialChange=true when any material contractual fact changed. materialChange=false ONLY when no material fact changed (e.g. punctuation/formatting only). If you cannot safely tell, materialChange=true, uncertain=true, classification=MODIFIES_REQUIREMENT.",
          "Do not invent changes.",
          `OLD:\n${oldText}`,
          `NEW:\n${newText}`,
        ].join("\n"),
      },
    ],
    { temperature: 0, maxTokens: 1500 }
  );

  if (!result.ok) {
    return { materialChange: true, uncertain: true, classification: ChangeClassification.MODIFIES_REQUIREMENT, facts: ["unable to verify"], reason: `Independent verifier failed; cannot accept NO_MATERIAL_EFFECT. ${result.error}` };
  }

  const data = result.data ?? {};
  const validClassifications = new Set<string>(Object.values(ChangeClassification));
  const classification = typeof data.classification === "string" && validClassifications.has(data.classification)
    ? (data.classification as ChangeClassification)
    : data.materialChange
      ? ChangeClassification.MODIFIES_REQUIREMENT
      : undefined;
  return {
    materialChange: data.materialChange === true || data.uncertain === true,
    classification,
    facts: Array.isArray(data.facts) ? data.facts.map((f) => String(f)) : [],
    reason: typeof data.reason === "string" && data.reason.trim() ? data.reason : "Independent verifier returned no reason.",
    uncertain: data.uncertain === true,
  };
}

export async function independentAmendmentGuard(
  oldText: string,
  newText: string,
  proposedClassification?: ChangeClassification,
  verifier?: IndependentMaterialChangeVerifier
): Promise<MaterialChangeGuardResult> {
  if (surfaceEquivalent(oldText, newText)) {
    return { materialChange: false, facts: [], reason: "Only punctuation / formatting changed." };
  }
  const deterministic = deterministicMaterialChange(oldText, newText);
  if (deterministic?.materialChange) return deterministic;

  if (verifier) {
    try {
      const verdict = await verifier(oldText, newText, proposedClassification);
      if (verdict.materialChange) return verdict;
      if (verdict.uncertain) return { ...verdict, materialChange: true, classification: verdict.classification ?? ChangeClassification.MODIFIES_REQUIREMENT };
      if (verdict.materialChange === false && !verdict.uncertain) {
        // Deterministic checks found nothing; explicit independent check
        // confirms no material change.
        return verdict;
      }
      return { materialChange: true, uncertain: true, classification: ChangeClassification.MODIFIES_REQUIREMENT, facts: ["uncertain"], reason: verdict.reason || "Could not verify no material change." };
    } catch (err: any) {
      return { materialChange: true, uncertain: true, classification: ChangeClassification.MODIFIES_REQUIREMENT, facts: ["uncertain"], reason: `Independent verifier error; cannot accept NO_MATERIAL_EFFECT. ${err?.message ?? String(err)}` };
    }
  }

  // No injected verifier. In production, call a separate LLM check. If it
  // cannot run, fail closed; only punctuation-only formatting was returned
  // above, which can safely remain NO_MATERIAL_EFFECT.
  try {
    return await verifyNoMaterialEffectWithLLM(oldText, newText);
  } catch (err: any) {
    return { materialChange: true, uncertain: true, classification: ChangeClassification.MODIFIES_REQUIREMENT, facts: ["uncertain"], reason: `Independent verifier error; cannot accept NO_MATERIAL_EFFECT. ${err?.message ?? String(err)}` };
  }
}
