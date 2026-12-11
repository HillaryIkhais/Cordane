/**
 * Deterministic, auditable evidence checks. No model inference.
 *
 * Only explicitly checkable facts can produce SUPPORTED. Anything ambiguous,
 * contradictory, unsupported, malformed, or outside the implemented checks
 * fails closed. This does not claim semantic understanding of arbitrary
 * legal documents; human confirmation remains required for interpretation.
 */

import { CriterionAssessment, type Control, type CriterionVerification } from "../types";
import type { EvidenceAssessorInput } from "./evidence-actions";

export interface ScopeCheck {
  ok: boolean;
  reason: string;
  supportingExcerpt?: string;
  kind: "TIMESTAMPED" | "SERVICE_REPORT" | "ACTUAL_RECORD" | "PROCEDURE_ONLY" | "INSUFFICIENT" | "CONTRADICTORY";
}

interface DurationMatch {
  value: number;
  unit: string; // canonical singular
  matchText: string;
  index: number;
}

interface DurationRequirement {
  value: number;
  unit: string;
}

const DURATION_RE =
  /\b(\d+(?:\.\d+)?)[\s-]*((?:(?:business|calendar|working)\s+)?(minute|hour|day|week|month|year)s?)\b/gi;
const SIMPLE_DURATION_RE =
  /\b(\d+(?:\.\d+)?)[\s-]*((minute|hour|day|week|month|year)s?)\b/gi;
const RELATION_RE =
  /\b(within|no later than|not later than|no greater than|at most|less than|under|maximum(?: of)?|a maximum of|inside)\b/i;
const TIME_LIMIT_RE =
  /\b(within|no later than|not later than|deadline|time limit|sla|notification.*\b(?:hour|day|week|month|year)|notify.*\b(?:hour|day|week|month|year)|provide.*\b(?:hour|day|week|month|year)|report.*\b(?:hour|day|week|month|year)|respond.*\b(?:hour|day|week|month|year))\b/i;
const AMBIGUITY_RE =
  /\b(perhaps|possibly|probably|approximately|approx\.?|around|unclear|ambiguous|not sure|unknown|tbd|to be confirmed|may have|might have|could have|conflicting|contradicts|contradiction|inconsistent|inconsistently)\b|\?/i;
const CONTRADICTION_RE =
  /\b(contradict(?:s|ed|ion)?|conflict(?:s|ing)?|inconsistent(?:ly)?|conflicting records?|two versions|another (?:record|log|report) says|other (?:records|logs) show)\b/i;
const PROCEDURE_ONLY_RE =
  /\b(runbook|playbook|policy|procedure|process|template|draft|will notify|would notify|must notify|shall notify|intended to|planned|future|should notify|to be notified|will provide|would provide|must provide|shall provide|notification procedure|incident response procedure)\b/i;
const ACTUAL_RECORD_RE =
  /\b(incident record|incident log|notification log|notification record|event log|audit log|record type|actual|occurred|discovery|discovered|notified|notification sent|sent at|report issued|report provided|report_period|report period|audit period|coverage period|scope|service report)\b/i;

/** Return an exact verbatim substring, case-sensitive, when present. */
export function verbatimExcerpt(candidate: string, evidenceText: string): string | undefined {
  if (!candidate || !evidenceText.includes(candidate)) return undefined;
  return candidate;
}

function findLooseExcerpt(candidate: string, evidenceText: string): string | undefined {
  if (!candidate) return undefined;
  if (evidenceText.includes(candidate)) return candidate;
  const lower = evidenceText.toLowerCase();
  const at = lower.indexOf(candidate.toLowerCase());
  return at >= 0 ? evidenceText.slice(at, at + candidate.length) : undefined;
}

function findDurations(text: string): DurationMatch[] {
  const out: DurationMatch[] = [];
  DURATION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DURATION_RE.exec(text)) !== null) {
    const value = Number(match[1]);
    if (!Number.isFinite(value)) continue;
    const phrase = match[2] ?? match[3] ?? "";
    const unitMatch = phrase.match(/(minute|hour|day|week|month|year)/i);
    if (!unitMatch) continue;
    out.push({
      value,
      unit: unitMatch[1].toLowerCase(),
      matchText: match[0],
      index: match.index,
    });
  }
  return out;
}

function hoursPerUnit(unit: string): number | undefined {
  switch (unit.toLowerCase().replace(/s$/, "")) {
    case "minute": return 1 / 60;
    case "hour": return 1;
    case "day": return 24;
    case "week": return 24 * 7;
    case "month": return 24 * 30; // explicit approximation only for comparison; never invents evidence
    case "year": return 24 * 365;
    default: return undefined;
  }
}

function valueInUnit(value: number, fromUnit: string, toUnit: string): number | undefined {
  const canonicalFrom = fromUnit.toLowerCase().replace(/s$/, "");
  const canonicalTo = toUnit.toLowerCase().replace(/s$/, "");
  if (canonicalFrom === canonicalTo) return value;
  // Calendar months/years have no safe fixed-hour conversion. Equal units
  // were handled above; otherwise fail closed rather than invent precision.
  if (["month", "year"].includes(canonicalFrom) || ["month", "year"].includes(canonicalTo)) return undefined;
  const from = hoursPerUnit(canonicalFrom);
  const to = hoursPerUnit(canonicalTo);
  if (from === undefined || to === undefined || to === 0) return undefined;
  return (value * from) / to;
}

function findRequiredDuration(criterion: string, control: Control): DurationRequirement | undefined {
  SIMPLE_DURATION_RE.lastIndex = 0;
  const match = SIMPLE_DURATION_RE.exec(criterion);
  SIMPLE_DURATION_RE.lastIndex = 0;
  if (match) {
    const value = Number(match[1]);
    const unitPhrase = match[2] ?? match[3] ?? "";
    const unitMatch = unitPhrase.match(/(minute|hour|day|week|month|year)/i);
    if (Number.isFinite(value) && unitMatch) return { value, unit: unitMatch[1].toLowerCase() };
  }

  if (!control.deadline) return undefined;
  if (!isTimeLimitCriterion(criterion)) return undefined;
  return { value: control.deadline.value, unit: control.deadline.unit };
}

function isTimeLimitCriterion(criterion: string): boolean {
  const hasDuration = findDurations(criterion).length > 0;
  if (hasDuration) return true;
  return TIME_LIMIT_RE.test(criterion) || RELATION_RE.test(criterion);
}

function findRequiredFields(criterion: string): string[] {
  const fields = new Set<string>();
  const patterns = [
    /\bREQUIRED_FIELD\s*:\s*([A-Za-z][A-Za-z0-9_.-]*)\b/i,
    /\bREQUIRED\s+FIELD\s*:\s*([A-Za-z][A-Za-z0-9_.-]*)\b/i,
    /\bmust\s+(?:include|contain|provide|record)\s+(?:field\s+)?["'`]?([A-Za-z][A-Za-z0-9_.-]*)["'`]?\b/i,
    /\bmust\s+(?:include|contain|provide|record)\s+field\s+["'`]?([A-Za-z][A-Za-z0-9_.-]*)["'`]?\b/i,
    /\b(?:field|property|attribute)\s+["'`]?([A-Za-z][A-Za-z0-9_.-]*)["'`]?\s+is\s+required\b/i,
    /\b["'`]?([A-Za-z][A-Za-z0-9_.-]*)["'`]?\s+is\s+a\s+required\s+field\b/i,
  ];
  for (const re of patterns) {
    const match = re.exec(criterion);
    if (match?.[1]) fields.add(match[1]);
  }
  return [...fields];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findFieldValue(evidenceText: string, field: string): { value: string; line: string } | undefined {
  const escaped = escapeRegex(field);
  // JSON / key-value / YAML-style fields. Value may be quoted; presence checks
  // accept any non-empty value, explicit numeric/date checks inspect it.
  const re = new RegExp(
    `^\\s*["']?${escaped}["']?\\s*[:=]\\s*["']?([^"'\n,}]+)["']?\\s*,?\\s*$`,
    "im"
  );
  const match = re.exec(evidenceText);
  if (!match?.[1]) return undefined;
  const value = match[1].trim();
  if (!value || value.toLowerCase() === "null" || value.toLowerCase() === "n/a") return undefined;
  return { value, line: match[0].trim() };
}

function findFieldAnywhere(evidenceText: string, field: string): { value: string; line: string } | undefined {
  const keyValue = findFieldValue(evidenceText, field);
  if (keyValue) return keyValue;
  const escaped = escapeRegex(field);
  const inline = new RegExp(`["']?${escaped}["']?\\s*[:=]\\s*["']?([^"'\n,}]+)["']?`, "i");
  const match = inline.exec(evidenceText);
  if (!match?.[1]) return undefined;
  const value = match[1].trim();
  if (!value || value.toLowerCase() === "null") return undefined;
  return { value, line: match[0].trim() };
}

interface NumericThreshold {
  field: string;
  op: ">=" | "<=" | ">" | "<" | "=";
  threshold: number;
}

function findNumericThreshold(criterion: string): NumericThreshold | undefined {
  const explicit = /\bNUMERIC_THRESHOLD\s*:\s*([A-Za-z][A-Za-z0-9_.-]*)\s*(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)\b/i.exec(criterion);
  if (explicit) return { field: explicit[1], op: explicit[2] as NumericThreshold["op"], threshold: Number(explicit[3]) };

  const field = String.raw`([A-Za-z][A-Za-z0-9_.-]*)`;
  const number = String.raw`(-?\d+(?:\.\d+)?)`;
  const patterns: Array<{ re: RegExp; op: NumericThreshold["op"]; swap?: boolean }> = [
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+|should\\s+be\\s+|is\\s+)?(?:at least|no less than|greater than or equal to)\\s+${number}\\b`, "i"), op: ">=" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+|should\\s+be\\s+|is\\s+)?(?:at most|no more than|less than or equal to)\\s+${number}\\b`, "i"), op: "<=" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+|should\\s+be\\s+|is\\s+)?(?:greater than|more than|exceeds|above)\\s+${number}\\b`, "i"), op: ">" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+|should\\s+be\\s+|is\\s+)?(?:less than|below|under)\\s+${number}\\b`, "i"), op: "<" },
    { re: new RegExp(`\\b${field}\\s*(>=|<=|>|<|=)\\s*${number}\\b`, "i"), op: "=" }, // placeholder; replaced below
  ];

  for (const pattern of patterns.slice(0, 4)) {
    const match = pattern.re.exec(criterion);
    if (match && Number.isFinite(Number(match[2]))) return { field: match[1], op: pattern.op, threshold: Number(match[2]) };
  }

  const symbolic = new RegExp(`\\b${field}\\s*(>=|<=|>|<|=)\\s*${number}\\b`, "i").exec(criterion);
  if (symbolic && Number.isFinite(Number(symbolic[3]))) {
    return { field: symbolic[1], op: symbolic[2] as NumericThreshold["op"], threshold: Number(symbolic[3]) };
  }

  const reversed = new RegExp(`${number}\\s*(?:or\\s+(?:greater|higher)|minimum)\\s+${field}\\b`, "i").exec(criterion);
  if (reversed) return { field: reversed[2], op: ">=", threshold: Number(reversed[1]) };
  return undefined;
}

function compare(actual: number, op: NumericThreshold["op"], threshold: number): boolean {
  switch (op) {
    case ">=": return actual >= threshold;
    case "<=": return actual <= threshold;
    case ">": return actual > threshold;
    case "<": return actual < threshold;
    case "=": return actual === threshold;
  }
}

interface DateCheck {
  field: string;
  op: "=" | "<=" | ">=" | "<" | ">";
  date: string;
}

function findDateCheck(criterion: string): DateCheck | undefined {
  const explicit = /\bDATE\s*:\s*([A-Za-z][A-Za-z0-9_.-]*)\s*(<=|>=|<|>|=)\s*(\d{4}-\d{2}-\d{2})\b/i.exec(criterion);
  if (explicit) return { field: explicit[1], op: explicit[2] as DateCheck["op"], date: explicit[3] };

  const field = String.raw`([A-Za-z][A-Za-z0-9_.-]*)`;
  const date = String.raw`(\d{4}-\d{2}-\d{2})`;
  const patterns: Array<{ re: RegExp; op: DateCheck["op"] }> = [
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+)?(?:on\\s+or\\s+before|no\\s+later\\s+than|by)\\s+${date}\\b`, "i"), op: "<=" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+)?(?:on\\s+or\\s+after|no\\s+earlier\\s+than|from)\\s+${date}\\b`, "i"), op: ">=" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+)?(?:before)\\s+${date}\\b`, "i"), op: "<" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+)?(?:after)\\s+${date}\\b`, "i"), op: ">" },
    { re: new RegExp(`\\b${field}\\s+(?:must\\s+be\\s+)?(?:on|equals?)\\s+${date}\\b`, "i"), op: "=" },
  ];
  for (const pattern of patterns) {
    const match = pattern.re.exec(criterion);
    if (match) return { field: match[1], op: pattern.op, date: match[2] };
  }
  return undefined;
}

function isoDayTime(value: string): number | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (!match) return undefined;
  const parsed = Date.parse(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function findTimestampForKeys(text: string, keys: string[]): { timestamp: number; matchText: string; value: string } | undefined {
  for (const key of keys) {
    const escaped = escapeRegex(key);
    const re = new RegExp(`["']?${escaped}["']?\\s*[:=]\\s*["']?([^\\s,"'}]+)`, "i");
    const match = re.exec(text);
    if (!match?.[1]) continue;
    const value = match[1].replace(/["']$/, "");
    const normalised = value.endsWith("Z") ? value : value.replace(" ", "T");
    const timestamp = Date.parse(normalised);
    if (Number.isFinite(timestamp)) return { timestamp, matchText: match[0], value };
  }
  return undefined;
}

const DISCOVERY_KEYS = [
  "discovery_at", "discovered_at", "discovery_time", "discovered_time", "discovery",
  "incident_discovery_at", "incident_discovered_at", "event_discovery_at", "event_discovered_at",
  "occurred_at", "occurrence_at", "event_time", "incident_time",
];
const NOTIFICATION_KEYS = [
  "notification_at", "notified_at", "notification_time", "notified_time", "notification_sent_at",
  "notification_sent", "notification_sent_time", "sent_at", "customer_notified_at", "clinic_notified_at",
  "vendor_notified_at", "notification_received_at", "notified_customer_at",
];

export interface TimestampedDeadlineResult {
  present: boolean;
  ok: boolean;
  actualDuration?: number; // required-unit value, when evaluable
  required?: DurationRequirement;
  reason: string;
  supportingExcerpt?: string;
  kind: ScopeCheck["kind"];
}

export function evaluateTimestampedDeadline(
  evidenceText: string,
  criterion: string,
  control: Control
): TimestampedDeadlineResult {
  const required = findRequiredDuration(criterion, control);
  if (!required) return { present: false, ok: false, reason: "No explicit time limit was found.", kind: "INSUFFICIENT" };
  const discovered = findTimestampForKeys(evidenceText, DISCOVERY_KEYS);
  const notified = findTimestampForKeys(evidenceText, NOTIFICATION_KEYS);
  if (!discovered || !notified) {
    return {
      present: false,
      ok: false,
      required,
      reason: "No timestamped event + notification/service record proves actual elapsed time.",
      kind: "PROCEDURE_ONLY",
    };
  }
  const requiredUnit = required.unit.replace(/s$/, "");
  const actualDurationMs = notified.timestamp - discovered.timestamp;
  const actual = valueInUnit(actualDurationMs / 60000, "minute", requiredUnit);
  if (actual === undefined) {
    return { present: true, ok: false, required, reason: "Timestamped records could not be converted to the required unit.", kind: "CONTRADICTORY" };
  }
  if (actualDurationMs < 0) {
    return {
      present: true,
      ok: false,
      required,
      actualDuration: actual,
      reason: "Notification timestamp precedes discovery/event timestamp; records are contradictory.",
      kind: "CONTRADICTORY",
      supportingExcerpt: notified.matchText,
    };
  }
  const ok = actual <= required.value + 1e-9;
  return {
    present: true,
    ok,
    actualDuration: actual,
    required,
    reason: ok
      ? `Timestamped record shows ${actual.toFixed(4).replace(/\.?0+$/, "")} ${requiredUnit}(s); required maximum ${required.value} ${requiredUnit}(s).`
      : `Timestamped record shows ${actual.toFixed(4).replace(/\.?0+$/, "")} ${requiredUnit}(s); required maximum ${required.value} ${requiredUnit}(s), so the deadline was not met.`,
    supportingExcerpt: notified.matchText,
    kind: "TIMESTAMPED",
  };
}

function sentenceAround(text: string, index: number): string {
  const before = Math.max(text.lastIndexOf(".", index), text.lastIndexOf("\n", index), text.lastIndexOf(";", index));
  const afterDot = text.indexOf(".", index);
  const afterNewline = text.indexOf("\n", index);
  const afterSemi = text.indexOf(";", index);
  const afterCandidates = [afterDot, afterNewline, afterSemi].filter((n) => n >= 0);
  const after = afterCandidates.length ? Math.min(...afterCandidates) : text.length;
  return text.slice(before + 1, after);
}

function checkTimeLimit(criterion: string, control: Control, evidenceText: string): CriterionVerification {
  const required = findRequiredDuration(criterion, control)!;
  const timestamped = evaluateTimestampedDeadline(evidenceText, criterion, control);
  if (timestamped.present) {
    if (timestamped.kind === "CONTRADICTORY") {
      return { criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: timestamped.reason };
    }
    if (timestamped.ok) {
      return {
        criterion,
        assessment: CriterionAssessment.SUPPORTED,
        supportingExcerpt: timestamped.supportingExcerpt,
        explanation: timestamped.reason,
      };
    }
    return { criterion, assessment: CriterionAssessment.NOT_SUPPORTED, explanation: timestamped.reason };
  }

  const observed = findDurations(evidenceText).filter((d) => d.unit.replace(/s$/, "") === required.unit.replace(/s$/, ""));
  const comparable = observed
    .map((d) => ({ match: d, value: valueInUnit(d.value, d.unit, required.unit.replace(/s$/, "")) }))
    .filter((d): d is { match: DurationMatch; value: number } => d.value !== undefined && Number.isFinite(d.value));

  if (comparable.length > 0) {
    // A conditional/procedural statement can establish CONTROL_DESIGN, not an
    // actual event, but within this per-criterion check a numeric `within X`
    // statement supports a time-limit criterion. OPERATING_EFFECTIVENESS has
    // a separate actual-record check.
    const satisfying = comparable.filter((d) => d.value <= required.value + 1e-9);
    const failing = comparable.filter((d) => d.value > required.value + 1e-9);
    const sentenceConflict = satisfying.length > 0 && failing.length > 0;
    if (sentenceConflict) {
      return { criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: "Conflicting durations in evidence; human review required." };
    }
    if (satisfying.length > 0) {
      const hit = satisfying[0];
      // Require an explicit relation (within / at most / no later than ...).
      const sentence = sentenceAround(evidenceText, hit.match.index);
      if (RELATION_RE.test(sentence)) {
        return {
          criterion,
          assessment: CriterionAssessment.SUPPORTED,
          supportingExcerpt: hit.match.matchText,
          explanation: `Explicit numeric time limit ${hit.match.matchText}; required maximum ${required.value} ${required.unit}.`,
        };
      }
    }
    if (failing.length > 0) {
      const hit = failing[0];
      const sentence = sentenceAround(evidenceText, hit.match.index);
      if (RELATION_RE.test(sentence) || /\b(after|before|took|takes|elapsed)\b/i.test(sentence)) {
        return {
          criterion,
          assessment: CriterionAssessment.NOT_SUPPORTED,
          explanation: `Explicit duration ${hit.match.matchText} exceeds required maximum ${required.value} ${required.unit}.`,
        };
      }
    }
  }

  return {
    criterion,
    assessment: comparable.some((d) => d.value > required.value) ? CriterionAssessment.NOT_SUPPORTED : CriterionAssessment.NOT_ASSESSED,
    explanation: `No explicit evidence establishes a numeric time limit no greater than ${required.value} ${required.unit}; timestamped actual records would be required for operating effectiveness.`,
  };
}

function checkRequiredField(criterion: string, evidenceText: string, field: string): CriterionVerification {
  const found = findFieldAnywhere(evidenceText, field);
  if (!found) return { criterion, assessment: CriterionAssessment.NOT_ASSESSED, explanation: `Required field "${field}" is missing or empty.` };
  return { criterion, assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: found.line, explanation: `Required field "${field}" is present with a non-empty value.` };
}

function checkNumericThreshold(criterion: string, evidenceText: string, check: NumericThreshold): CriterionVerification {
  const found = findFieldAnywhere(evidenceText, check.field);
  if (!found) return { criterion, assessment: CriterionAssessment.NOT_ASSESSED, explanation: `No numeric value for field "${check.field}" was found.` };
  const actual = Number(found.value.replace(/[,$%\s]/g, ""));
  if (!Number.isFinite(actual)) return { criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: `Field "${check.field}" value is not numeric.` };
  const ok = compare(actual, check.op, check.threshold);
  return ok
    ? { criterion, assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: found.line, explanation: `Field "${check.field}" value ${actual} satisfies ${check.op} ${check.threshold}.` }
    : { criterion, assessment: CriterionAssessment.NOT_SUPPORTED, explanation: `Field "${check.field}" value ${actual} does not satisfy ${check.op} ${check.threshold}.` };
}

function checkDate(criterion: string, evidenceText: string, check: DateCheck): CriterionVerification {
  const found = findFieldAnywhere(evidenceText, check.field);
  if (!found) return { criterion, assessment: CriterionAssessment.NOT_ASSESSED, explanation: `No date value for field "${check.field}" was found.` };
  const actualTime = isoDayTime(found.value);
  const requiredTime = isoDayTime(check.date);
  if (actualTime === undefined || requiredTime === undefined) return { criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: `Field "${check.field}" is not a valid ISO date.` };
  const ok = compare(actualTime, check.op, requiredTime);
  return ok
    ? { criterion, assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: found.line, explanation: `Date field "${check.field}" satisfies ${check.op} ${check.date}.` }
    : { criterion, assessment: CriterionAssessment.NOT_SUPPORTED, explanation: `Date field "${check.field}" does not satisfy ${check.op} ${check.date}.` };
}

function assessSingleCriterion(criterion: string, control: Control, evidenceText: string): CriterionVerification {
  // Contradictions and explicit uncertainty always win over apparent support.
  if (CONTRADICTION_RE.test(evidenceText) || AMBIGUITY_RE.test(evidenceText)) {
    return { criterion, assessment: CriterionAssessment.AMBIGUOUS, explanation: "Evidence contains contradictory, conflicting, or ambiguous language; human review required." };
  }

  // Exact inclusion is strongest supporting evidence.
  if (evidenceText.includes(criterion)) {
    return { criterion, assessment: CriterionAssessment.SUPPORTED, supportingExcerpt: criterion, explanation: "Criterion text appears verbatim in evidence; no extra interpretation inferred." };
  }

  const timeRequired = findRequiredDuration(criterion, control);
  if (timeRequired && isTimeLimitCriterion(criterion)) return checkTimeLimit(criterion, control, evidenceText);

  const numeric = findNumericThreshold(criterion);
  if (numeric) return checkNumericThreshold(criterion, evidenceText, numeric);

  const date = findDateCheck(criterion);
  if (date) return checkDate(criterion, evidenceText, date);

  for (const field of findRequiredFields(criterion)) return checkRequiredField(criterion, evidenceText, field);

  const loose = findLooseExcerpt(criterion, evidenceText); // never used for SUPPORTED; retained only for diagnostics
  void loose;
  return { criterion, assessment: CriterionAssessment.NOT_ASSESSED, explanation: "No explicitly checkable evidence in this verifier establishes the criterion; human review or further evidence is required." };
}

export async function assessCriteriaDeterministic(input: EvidenceAssessorInput): Promise<CriterionVerification[]> {
  const criteria = input.criteria;
  const evidenceText = input.evidenceText;
  return criteria.map((criterion) => assessSingleCriterion(criterion, input.control, evidenceText));
}

function currentServiceReportCheck(control: Control, evidenceText: string, criteria: string[]): ScopeCheck {
  const soc2 = /\bSOC\s*2\b/i.test(`${control.requiredAction}\n${control.sourceQuote}\n${criteria.join("\n")}`);
  const currentReport = /\bcurrent\b/i.test(evidenceText) && /\b(report|attestation|service auditor report)\b/i.test(evidenceText);
  if (!soc2 && !currentReport) return { ok: false, kind: "INSUFFICIENT", reason: "No appropriate actual service report was identified." };
  // Never accept "current report attached" as proof that a report exists.
  const reportDetail =
    findFieldAnywhere(evidenceText, "report_period_end") ||
    findFieldAnywhere(evidenceText, "report_period") ||
    findFieldAnywhere(evidenceText, "audit_period") ||
    findFieldAnywhere(evidenceText, "coverage_period") ||
    findFieldAnywhere(evidenceText, "scope") ||
    findFieldAnywhere(evidenceText, "report_type");
  const actualReportMarker = /\b(service auditor|independent auditor|audit period|report period|reporting period|coverage period|criteria|scope|no exceptions|unqualified opinion|qualified opinion|internal control over financial reporting|trust services criteria)\b/i.test(evidenceText);
  if (reportDetail || actualReportMarker) return { ok: true, kind: "SERVICE_REPORT", reason: "Appropriate service-report details and provenance are present; obligation-specific requirements still must all be supported." };
  return { ok: false, kind: "PROCEDURE_ONLY", reason: "A claim that a current report is attached is not itself an actual appropriate service report." };
}

/** Conservative scope check; verificationOutcome + criterion checks are insufficient. */
export function checkOperatingEffectiveness(control: Control, evidenceText: string, criteria: string[]): ScopeCheck {
  if (CONTRADICTION_RE.test(evidenceText) || AMBIGUITY_RE.test(evidenceText)) {
    return { ok: false, kind: "CONTRADICTORY", reason: "Contradictory or ambiguous operating evidence requires human review." };
  }

  // Nothing in a procedure can itself prove actual operation. A separate
  // actual record with any required operating checks can still satisfy them.
  const procedureOnly = PROCEDURE_ONLY_RE.test(evidenceText) && !ACTUAL_RECORD_RE.test(evidenceText);
  if (procedureOnly) return { ok: false, kind: "PROCEDURE_ONLY", reason: "Policy/runbook/procedure evidence supports design, not operating effectiveness." };

  if (criteria.some((c) => findRequiredDuration(c, control) && isTimeLimitCriterion(c))) {
    const time = evaluateTimestampedDeadline(evidenceText, criteria.find((c) => findRequiredDuration(c, control) && isTimeLimitCriterion(c))!, control);
    if (time.present) {
      return time.kind === "CONTRADICTORY"
        ? { ok: false, kind: "CONTRADICTORY", reason: time.reason }
        : { ok: time.ok, kind: time.ok ? "TIMESTAMPED" : "INSUFFICIENT", reason: time.reason, supportingExcerpt: time.supportingExcerpt };
    }
    // If another explicit acceptance check already established an actual
    // operating fact, the separate timestamp requirement still cannot be
    // skipped for an obligation that states a time limit.
    return { ok: false, kind: "PROCEDURE_ONLY", reason: time.reason };
  }

  const serviceReport = currentServiceReportCheck(control, evidenceText, criteria);
  if (serviceReport.ok) return serviceReport;
  if (ACTUAL_RECORD_RE.test(evidenceText) || /\b(report period|audit period|timestamped|timestamp)\b/i.test(evidenceText)) {
    return { ok: true, kind: "ACTUAL_RECORD", reason: "Actual records/provenance are present and all mapped acceptance checks passed; untested obligation requirements are not inferred." };
  }
  return { ok: false, kind: "PROCEDURE_ONLY", reason: "Operating effectiveness requires actual performed-event, notification, service, or report records, not merely aligned procedure." };
}
