import { useMemo, useState } from "react";
import { invokeFn, ACTIONS } from "../api";
import { isFailure } from "../types";
import { AmendmentImpactView } from "./AmendmentImpactView";
import type { AmendmentImpact, Control, CriterionVerification } from "../types";

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function run<T = any>(name: string, payload: Record<string, unknown>): Promise<T> {
  const result = await invokeFn(name, payload);
  if (isFailure(result)) throw new Error(`${result.code}: ${result.error}`);
  return result as T;
}

const SAMPLE_V1 = `8.2 The Supplier shall notify the Customer of any security incident affecting Customer Data within 48 hours of discovery.

9.1 The Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of written request.`;

const SAMPLE_V2 = `8.2 The Supplier shall notify the Customer of any security incident affecting Customer Data within 24 hours of discovery.

9.1 The Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of written request.`;

/**
 * Explicitly human-confirmed structured interpretation for THIS fixed sample.
 * These are not claims about an uploaded contract and are never used for
 * arbitrary legal-document extraction. Source quotations are checked verbatim.
 */
function sampleConfirmedProposals(versionId: string) {
  return [
    {
      sourceClauseId: `CLAUSE-${versionId}-8_2`,
      clauseIdentifier: "8.2",
      obligationType: "incident_notification",
      responsibleParty: "supplier",
      requiredAction: "Notify Customer of a security incident",
      triggerOrCondition: "A security incident affecting Customer Data occurs",
      deadline: { value: 48, unit: "hours" },
      requiredEvidence: ["incident timestamps", "notification log"],
      acceptanceCriteria: ["Notification occurs within 48 hours of discovery."],
      riskLevel: "HIGH",
      riskReason: "Security incident notification timing",
      recommendedOwner: "sec-ops",
      confidence: 1,
      sourceQuote: "The Supplier shall notify the Customer of any security incident affecting Customer Data within 48 hours of discovery.",
    },
    {
      sourceClauseId: `CLAUSE-${versionId}-9_1`,
      clauseIdentifier: "9.1",
      obligationType: "audit",
      responsibleParty: "supplier",
      requiredAction: "Provide Customer with current SOC 2 Type II report",
      triggerOrCondition: "Customer requests a report",
      deadline: { value: 30, unit: "days" },
      requiredEvidence: ["appropriate SOC 2 Type II service report"],
      acceptanceCriteria: ["Current SOC 2 Type II report attached"],
      riskLevel: "LOW",
      riskReason: "Unaffected control",
      recommendedOwner: "compliance",
      confidence: 1,
      sourceQuote: "The Supplier shall provide Customer with its current SOC 2 Type II report within 30 days of written request.",
    },
  ];
}

interface SampleCheckpoint {
  runId: string;
  title: string;
  contractId?: string;
  v1id?: string;
  incidentControlId?: string;
  unaffectedControlId?: string;
  incidentEvidenceId?: string;
  unaffectedEvidenceId?: string;
  incidentVerified: boolean;
  unaffectedVerified: boolean;
  amendmentRegistered: boolean;
  v2id?: string;
  priorVersionId?: string;
  impact?: AmendmentImpact;
  amendmentDecisionRecorded: boolean;
  jiraRemediationCompleted: boolean;
  jiraIssueKey?: string;
  jiraRemediationControlId?: string;
  postEvidenceId?: string;
  postEvidenceVerified: boolean;
  receipt?: Record<string, unknown>;
}

const SAMPLE_CHECKPOINT_STORAGE_KEY = "cordane:guided-sample-checkpoint";

function readSampleCheckpoint(): SampleCheckpoint | null {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(SAMPLE_CHECKPOINT_STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SampleCheckpoint;
    if (!parsed || typeof parsed !== "object" || typeof parsed.runId !== "string" || typeof parsed.title !== "string") return null;
    return {
      ...parsed,
      incidentVerified: parsed.incidentVerified === true,
      unaffectedVerified: parsed.unaffectedVerified === true,
      amendmentRegistered: parsed.amendmentRegistered === true,
      amendmentDecisionRecorded: parsed.amendmentDecisionRecorded === true,
      jiraRemediationCompleted: parsed.jiraRemediationCompleted === true,
      postEvidenceVerified: parsed.postEvidenceVerified === true,
    };
  } catch {
    return null;
  }
}

/** Start fresh ONLY when there is no checkpoint or the prior run fully completed. */
export function shouldStartNewSampleRun(checkpoint: SampleCheckpoint | null): boolean {
  return checkpoint === null || checkpoint.receipt !== undefined;
}

function writeSampleCheckpoint(checkpoint: SampleCheckpoint | null): void {
  try {
    if (typeof window === "undefined") return;
    if (checkpoint === null) window.localStorage.removeItem(SAMPLE_CHECKPOINT_STORAGE_KEY);
    else window.localStorage.setItem(SAMPLE_CHECKPOINT_STORAGE_KEY, JSON.stringify(checkpoint));
  } catch { /* persistent storage unavailable; in-session checkpoint still holds */ }
}

export function ContractWorkflow({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [sampleCheckpoint, setSampleCheckpoint] = useState<SampleCheckpoint | null>(readSampleCheckpoint);
  const [counterparty, setCounterparty] = useState("");
  const [title, setTitle] = useState("");
  const [version, setVersion] = useState("v1");
  const [originalDocumentReference, setOriginalDocumentReference] = useState("");
  const [extractedText, setExtractedText] = useState("");
  const [confirmedProposalsJson, setConfirmedProposalsJson] = useState("");
  const [humanConfirmedStructuredResult, setHumanConfirmedStructuredResult] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");

  const [contractId, setContractId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [registeredVersion, setRegisteredVersion] = useState<string | null>(null);
  const [documentHash, setDocumentHash] = useState<string | null>(null);
  const [clauseCount, setClauseCount] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);

  const [controls, setControls] = useState<Control[]>([]);
  const [extractionWarnings, setExtractionWarnings] = useState<string[]>([]);
  const [controlId, setControlId] = useState<string | null>(null);

  const [impact, setImpact] = useState<AmendmentImpact | null>(null);
  const [priorVersionId, setPriorVersionId] = useState<string | null>(null);

  const [evidenceReference, setEvidenceReference] = useState("");
  const [evidenceType, setEvidenceType] = useState("document");
  const [evidenceScope, setEvidenceScope] = useState<"CONTROL_DESIGN" | "OPERATING_EFFECTIVENESS" | "UNSPECIFIED">("UNSPECIFIED");
  const [evidenceContent, setEvidenceContent] = useState("");
  const [contentType, setContentType] = useState("text/plain");
  const [contractVersion, setContractVersion] = useState("v1");
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<string | null>(null);
  const [criterionAssessments, setCriterionAssessments] = useState<CriterionVerification[]>([]);


  const [decisionReason, setDecisionReason] = useState("");
  const [remapSourceQuote, setRemapSourceQuote] = useState("");
  const [remapRequiredAction, setRemapRequiredAction] = useState("");
  const [remapAcceptanceCriteria, setRemapAcceptanceCriteria] = useState("");
  const [remapDeadlineValue, setRemapDeadlineValue] = useState("");
  const [remapDeadlineUnit, setRemapDeadlineUnit] = useState("hours");

  const [jiraProjectKey, setJiraProjectKey] = useState("");
  const [issueType, setIssueType] = useState("Task");
  const [jiraSummary, setJiraSummary] = useState("");
  const [jiraIssueKey, setJiraIssueKey] = useState<string | null>(null);
  const [jiraIssueStatus, setJiraIssueStatus] = useState<string | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedControl = useMemo(
    () => controls.find((c) => c.controlId === controlId) ?? null,
    [controls, controlId]
  );

  const clearErrors = () => { setError(null); setNotice(null); };

  async function guard(label: string, fn: () => Promise<void>) {
    clearErrors();
    setBusy(label);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError(`${label} failed: ${errMessage(e)}. Nothing is reported as complete; inspect the message.`);
    } finally {
      setBusy(null);
    }
  }

  async function register(versionLabel: string, sourceText: string, sourceReference: string, isAmendment: boolean) {
    const prior = versionId;
    const result = await run<{ contract: { contractId: string }; version: { versionId: string; version: string; documentHash: string; clauseIdentifiers?: string[] }; warnings: string[] }>(
      ACTIONS.REGISTER_CONTRACT,
      {
        counterparty,
        title,
        version: versionLabel,
        originalDocumentReference: sourceReference,
        extractedText: sourceText,
        ...(effectiveDate ? { effectiveDate } : {}),
        ...(expiryDate ? { expiryDate } : {}),
        ...(isAmendment ? { humanConfirmedStructuredResult } : {}),
      }
    );

    if (isAmendment && contractId && prior) setPriorVersionId(prior);
    setContractId(result.contract.contractId);
    setVersionId(result.version.versionId);
    setRegisteredVersion(result.version.version);
    setDocumentHash(result.version.documentHash);
    setClauseCount(result.version.clauseIdentifiers?.length ?? 0);
    setWarnings(result.warnings ?? []);
    setContractVersion(versionLabel);
    setNotice(`Registered ${versionLabel}. Document SHA-256: ${result.version.documentHash.slice(0, 12)}…`);
    return result;
  }

  function validateRequired(textVersion = version) {
    if (!counterparty.trim()) throw new Error("Counterparty is required");
    if (!title.trim()) throw new Error("Contract title is required");
    if (!textVersion.trim()) throw new Error("Version is required");
    if (!originalDocumentReference.trim()) throw new Error("Source document reference is required");
    if (!extractedText.trim()) throw new Error("Contract text is required and must not be empty");
  }

  async function extract(versionToExtract = versionId, contract = contractId) {
    if (!contract || !versionToExtract) throw new Error("Register a contract version first");
    if (!humanConfirmedStructuredResult) {
      throw new Error("Confirm that you reviewed and corrected the structured obligations; no obligations are invented automatically");
    }
    if (!confirmedProposalsJson.trim()) {
      throw new Error("Supply human-confirmed structured obligations as JSON; no paid model or heuristic inference is used");
    }
    let confirmedProposals: unknown;
    try { confirmedProposals = JSON.parse(confirmedProposalsJson); }
    catch (err) { throw new Error(`Confirmed obligations are not valid JSON: ${errMessage(err)}`); }
    if (!Array.isArray(confirmedProposals)) throw new Error("Confirmed obligations JSON must be an array");
    const extraction = await run<{ controls: Control[]; warnings: string[] }>(ACTIONS.EXTRACT_CONTROLS, {
      contractId: contract,
      versionId: versionToExtract,
      humanConfirmedStructuredResult: true,
      confirmedProposals,
    });
    setControls(extraction.controls ?? []);
    setExtractionWarnings(extraction.warnings ?? []);
    setControlId(extraction.controls?.[0]?.controlId ?? null);
    setNotice(`Extracted ${extraction.controls?.length ?? 0} clause-grounded control(s). Rejected proposals are shown, never invented.`);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    clearErrors();
    const lower = file.name.toLowerCase();
    if (!(file.type.startsWith("text/") || lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".markdown"))) {
      setError("Only .txt / .md / text documents are supported here. PDFs are not claimed to work unless reliably extracted.");
      e.target.value = "";
      return;
    }
    try {
      const text = await file.text();
      setExtractedText(text); // full content; backend rejects oversized input rather than truncating
      if (!originalDocumentReference) setOriginalDocumentReference(file.name);
      setContentType(lower.endsWith(".md") || lower.endsWith(".markdown") ? "text/markdown" : "text/plain");
      setNotice(`Loaded ${file.name} (${text.length} characters). Nothing has been registered or verified yet.`);
    } catch (err) {
      setError(`Could not read file: ${errMessage(err)}`);
    }
  }

  async function onEvidenceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    clearErrors();
    const lower = file.name.toLowerCase();
    if (!(file.type.startsWith("text/") || lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".markdown"))) {
      setError("Only readable .txt / .md evidence is accepted here. No unreadable document can verify.");
      e.target.value = "";
      return;
    }
    try {
      setEvidenceContent(await file.text());
      if (!evidenceReference) setEvidenceReference(file.name);
      setContentType(lower.endsWith(".md") || lower.endsWith(".markdown") ? "text/markdown" : "text/plain");
    } catch (err) {
      setError(`Could not read evidence: ${errMessage(err)}`);
    }
  }

  async function runGuidedSample() {
    await guard("Guided sample", async () => {
      // Explicitly user-triggered illustrative case. Real backend actions,
      // real persistent records, real verification. No pre-rendered output.
      const sampleCounterparty = "Northstar Data Services";

      // Resume a checkpoint when possible. A pause for authenticated human
      // approval must NOT create a new contract, new baseline or new evidence.
      let checkpoint: SampleCheckpoint;
      // INCOMPLETE checkpoints always resume. Only an actually completed run
      // (final receipt checkpoint saved) can start a separate sample run.
      // `amendmentRegistered`, `jiraRemediationCompleted`, human pauses, and
      // verification pauses must not reset the contract.
      if (shouldStartNewSampleRun(sampleCheckpoint)) {
        const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        checkpoint = {
          runId,
          title: `Clinic Data Services Agreement — Sample ${runId}`,
          incidentVerified: false,
          unaffectedVerified: false,
          amendmentRegistered: false,
          amendmentDecisionRecorded: false,
          jiraRemediationCompleted: false,
          postEvidenceVerified: false,
        };
        setSampleCheckpoint(checkpoint);
        writeSampleCheckpoint(checkpoint);
      } else {
        checkpoint = sampleCheckpoint!; // incomplete runs always resume, never reset
      }

      const saveCheckpoint = (patch: Partial<SampleCheckpoint>) => {
        checkpoint = { ...checkpoint, ...patch };
        setSampleCheckpoint(checkpoint);
        writeSampleCheckpoint(checkpoint); // persistent resume, not only React state
      };

      const sampleTitle = checkpoint.title;

      // Register v1 once.
      if (!checkpoint.contractId || !checkpoint.v1id) {
        setCounterparty(sampleCounterparty); setTitle(sampleTitle); setVersion("v1"); setContractVersion("v1"); setOriginalDocumentReference("sample:northstar-v1"); setExtractedText(SAMPLE_V1);

        const registerV1 = await run<{ contract: { contractId: string }; version: { versionId: string; documentHash: string; clauseIdentifiers?: string[] }; warnings: string[] }>(
          ACTIONS.REGISTER_CONTRACT,
          { counterparty: sampleCounterparty, title: sampleTitle, version: "v1", originalDocumentReference: "sample:northstar-v1", extractedText: SAMPLE_V1 }
        );
        const cid = registerV1.contract.contractId;
        const v1id = registerV1.version.versionId;
        saveCheckpoint({ contractId: cid, v1id });
        setContractId(cid); setVersionId(v1id); setRegisteredVersion("v1"); setDocumentHash(registerV1.version.documentHash);
      }

      const cid = checkpoint.contractId!;
      const v1id = checkpoint.v1id!;
      setContractId(cid); setVersionId(v1id); setContractVersion("v1");
      setCounterparty(sampleCounterparty); setTitle(sampleTitle);

      // Extract + find incident control once.
      if (!checkpoint.incidentControlId || !checkpoint.unaffectedControlId) {
        const extractedV1 = await run<{ controls: Control[]; warnings: string[] }>(ACTIONS.EXTRACT_CONTROLS, {
          contractId: cid,
          versionId: v1id,
          humanConfirmedStructuredResult: true, // explicitly confirmed fixed sample; not arbitrary inference
          confirmedProposals: sampleConfirmedProposals(v1id),
        });
        setControls(extractedV1.controls ?? []); setExtractionWarnings(extractedV1.warnings ?? []);
        const incident = (extractedV1.controls ?? []).find((c) => c.clauseIdentifier === "8.2");
        const unaffected = (extractedV1.controls ?? []).find((c) => c.clauseIdentifier === "9.1");
        if (!incident) throw new Error("The sample incident control was not extracted from the real contract; nothing is faked.");
        if (!unaffected) throw new Error("The unaffected SOC 2 control was not extracted; cannot prove unaffected preservation.");
        saveCheckpoint({ incidentControlId: incident.controlId, unaffectedControlId: unaffected.controlId });
      }

      const incidentControlId = checkpoint.incidentControlId!;
      const unaffectedControlId = checkpoint.unaffectedControlId!;
      setControlId(incidentControlId);

      /* -------------------- baseline incident -------------------- */
      if (!checkpoint.incidentVerified) {
        let incidentEvidenceId = checkpoint.incidentEvidenceId;
        if (!incidentEvidenceId) {
          const v1Evidence = await run<{ evidenceId: string }>(ACTIONS.SUBMIT_EVIDENCE, {
            contractId: cid, controlId: incidentControlId, evidenceReference: "sample-runbook", evidenceType: "document",
            contractVersion: "v1", evidenceScope: "CONTROL_DESIGN", evidenceContent: "Incident response runbook. The vendor will notify the clinic within 48 hours of discovery.", contentType: "text/plain",
          });
          incidentEvidenceId = v1Evidence.evidenceId;
          saveCheckpoint({ incidentEvidenceId });
        }
        setEvidenceId(incidentEvidenceId); setControlId(incidentControlId); setContractVersion("v1");

        const incidentV1Result = await run<{ outcome: string; reason: string }>(ACTIONS.VERIFY_EVIDENCE, { contractId: cid, evidenceId: incidentEvidenceId });

        const incidentControlRoom = await run<{ controls: Control[] }>(ACTIONS.GET_CONTROL_STATUS, { controlId: incidentControlId });
        const incidentRisk = incidentControlRoom.controls?.find((c) => c.controlId === incidentControlId)?.riskLevel;
        const incidentNeedsHuman =
          incidentV1Result.outcome === "REQUIRES_HUMAN_REVIEW" &&
          (incidentRisk === "HIGH" || incidentRisk === "CRITICAL");

        if (incidentNeedsHuman) {
          setVerifyResult(`${incidentV1Result.outcome}: ${incidentV1Result.reason}`);
          setNotice(
            `Baseline paused. The incident control is ${incidentRisk}; human approval is required for THIS evidence. ` +
            `Choose “Record my human approval (if required)” for ${incidentEvidenceId}, re-run verification, then re-run the guided sample. ` +
            `The same contract, control and evidence will resume; no new baseline will be created.`
          );
          // Explicitly require the human gate; no auto-approve, no V2, no
          // repeated baseline, no new contract.
          throw new Error(`Baseline verification requires human approval on existing evidence ${incidentEvidenceId}: ${incidentV1Result.reason}`);
        }
        if (incidentV1Result.outcome !== "VERIFIED") {
          throw new Error(`Baseline incident evidence was not VERIFIED: ${incidentV1Result.outcome} — ${incidentV1Result.reason}`);
        }
        saveCheckpoint({ incidentVerified: true });
      }

      /* -------------------- baseline unaffected -------------------- */
      if (!checkpoint.unaffectedVerified) {
        let unaffectedEvidenceId = checkpoint.unaffectedEvidenceId;
        if (!unaffectedEvidenceId) {
          const u1 = await run<{ evidenceId: string }>(ACTIONS.SUBMIT_EVIDENCE, {
            contractId: cid, controlId: unaffectedControlId, evidenceReference: "sample-soc2", evidenceType: "document",
            contractVersion: "v1", evidenceScope: "CONTROL_DESIGN", evidenceContent: "Current SOC 2 Type II report attached; will be provided within 30 days of written request.", contentType: "text/markdown",
          });
          unaffectedEvidenceId = u1.evidenceId;
          saveCheckpoint({ unaffectedEvidenceId });
        }
        const unaffectedV1Result = await run<{ outcome: string; reason: string }>(ACTIONS.VERIFY_EVIDENCE, { contractId: cid, evidenceId: unaffectedEvidenceId });
        if (unaffectedV1Result.outcome !== "VERIFIED") {
          throw new Error(`Baseline unaffected evidence was not VERIFIED: ${unaffectedV1Result.outcome} — ${unaffectedV1Result.reason}`);
        }
        saveCheckpoint({ unaffectedVerified: true });
      }

      /* -------------------- atomic amendment -------------------- */
      let impactResult: AmendmentImpact;
      if (checkpoint.amendmentRegistered && checkpoint.impact) {
        impactResult = checkpoint.impact;
      } else {
        // Register amendment v2. Because registering a new version routes
        // through `registerAmendment`, registration + recompilation +
        // invalidation + impact + audit are ONE atomic transaction. No
        // separate compare call. We only reach here after baseline checks.
        const registerV2 = await run<{ version: { versionId: string }; impact?: AmendmentImpact; priorVersionId?: string; warnings?: string[] }>(ACTIONS.REGISTER_CONTRACT, {
          counterparty: sampleCounterparty, title: sampleTitle, version: "v2", originalDocumentReference: "sample:northstar-v2", extractedText: SAMPLE_V2,
          // Same explicitly human-triggered fixed sample as V1 extraction above.
          humanConfirmedStructuredResult: true,
        });

        let v2id: string;
        if (registerV2.impact) {
          impactResult = registerV2.impact;
          v2id = registerV2.version.versionId;
        } else {
          const comparison = await run<{ impact: AmendmentImpact } | AmendmentImpact>(ACTIONS.COMPARE_VERSIONS, { contractId: cid, priorVersionId: v1id, newVersionId: registerV2.version.versionId });
          impactResult = (comparison as any).impact ?? comparison;
          v2id = registerV2.version.versionId;
        }

        setPriorVersionId(registerV2.priorVersionId ?? v1id); setVersionId(v2id); setRegisteredVersion("v2"); setContractVersion("v2");
        setImpact(impactResult); setVersion("v2"); setExtractedText(SAMPLE_V2); setOriginalDocumentReference("sample:northstar-v2");
        setContractId(cid); setControlId(incidentControlId);
        saveCheckpoint({ amendmentRegistered: true, v2id, priorVersionId: registerV2.priorVersionId ?? v1id, impact: impactResult });
      }

      /* Refresh actual persisted amendment state. */
      if (checkpoint.amendmentRegistered && checkpoint.impact?.impactId) {
        try {
          const fresh = await run<{ impact: AmendmentImpact }>(ACTIONS.GET_AMENDMENT_IMPACT, { impactId: checkpoint.impact.impactId });
          impactResult = fresh.impact ?? fresh;
          setImpact(impactResult);
          saveCheckpoint({ impact: impactResult });
        } catch { /* retain saved checkpoint; do not pretend fresh read succeeded */ }
      }

      /* -------- consequential amendment decision checkpoint -------- */
      if (impactResult.humanDecisionRequired && impactResult.humanDecision !== "APPROVED") {
        setNotice(
          `Amendment registered. Human decision required for ${impactResult.impactId}. ` +
          `Review affected + unaffected clauses, approve mapped interpretation or reject with reason, then re-run. ` +
          `No evidence verification or receipt is attempted while amendment decision is ${impactResult.humanDecision ?? "PENDING"}.`
        );
        throw new Error(`Consequential amendment awaits authenticated human decision on existing impact ${impactResult.impactId}; verification is blocked.`);
      }
      if (impactResult.humanDecisionRequired && impactResult.humanDecision === "APPROVED" && !checkpoint.amendmentDecisionRecorded) {
        saveCheckpoint({ amendmentDecisionRecorded: true });
      }

      /* -------------------- Jira remediation checkpoint -------------------- */
      if (jiraProjectKey.trim() && !checkpoint.jiraRemediationCompleted) {
        // Separate checkpoint. Retrying Jira does not repeat amendment
        // registration. Retrying after no project key later can still create.
        const remediationControlId = impactResult.affectedControls[0] ?? incidentControlId;
        const rem = await run<{ issueKey: string; controlId?: string }>(ACTIONS.CREATE_REMEDIATION, {
          contractId: cid, controlId: remediationControlId, projectKey: jiraProjectKey.trim(), issueType, summary: "Update vendor incident notification procedure to 24 hours",
        });
        setJiraIssueKey(rem.issueKey); setJiraIssueStatus("UNKNOWN");
        saveCheckpoint({ jiraRemediationCompleted: true, jiraIssueKey: rem.issueKey, jiraRemediationControlId: rem.controlId ?? remediationControlId });
      } else if (checkpoint.jiraIssueKey) {
        setJiraIssueKey(checkpoint.jiraIssueKey); setJiraIssueStatus("UNKNOWN");
      }

      /* -------------------- post-amendment evidence checkpoint -------------------- */
      if (!checkpoint.postEvidenceVerified) {
        let postEvidenceId = checkpoint!.postEvidenceId;
        if (!postEvidenceId) {
          const post = await run<{ evidenceId: string }>(ACTIONS.SUBMIT_EVIDENCE, {
            contractId: cid, controlId: incidentControlId, evidenceReference: "sample-updated-24h-runbook", evidenceType: "document",
            contractVersion: "v2", evidenceScope: "CONTROL_DESIGN", evidenceContent: "Incident response runbook. The vendor will notify the clinic within 24 hours of discovery.", contentType: "text/plain",
          });
          postEvidenceId = post.evidenceId;
          saveCheckpoint({ postEvidenceId });
        }
        setEvidenceId(postEvidenceId); setControlId(incidentControlId); setContractVersion("v2");

        const postResult = await run<{ outcome: string; reason: string }>(ACTIONS.VERIFY_EVIDENCE, { contractId: cid, evidenceId: postEvidenceId });
        if (postResult.outcome === "REQUIRES_HUMAN_REVIEW") {
          setVerifyResult(`${postResult.outcome}: ${postResult.reason}`);
          setNotice(
            `Post-amendment evidence checkpoint. Approve or review THIS new V2 evidence ${postEvidenceId}; ` +
            `re-run resumes. No old V1 evidence is reused. Reason: ${postResult.reason}`
          );
          throw new Error(`Post-amendment evidence requires authenticated human action on existing V2 evidence ${postEvidenceId}: ${postResult.reason}`);
        }
        if (postResult.outcome !== "VERIFIED") {
          throw new Error(`Post-amendment evidence was not VERIFIED: ${postResult.outcome} — ${postResult.reason}`);
        }
        saveCheckpoint({ postEvidenceVerified: true });
      }

      /* -------------------- audit receipt checkpoint -------------------- */
      let receipt: Record<string, unknown> | undefined = checkpoint!.receipt;
      if (!receipt) {
        const receiptEvidenceId = checkpoint!.postEvidenceId;
        if (!receiptEvidenceId) throw new Error("Receipt checkpoint reached without verified post-amendment evidence id");
        receipt = await run<Record<string, unknown>>(ACTIONS.GENERATE_AUDIT_RECEIPT, { controlId: incidentControlId, evidenceId: receiptEvidenceId });
        saveCheckpoint({ receipt });
      }

      const impactSummary = impactResult;
      setNotice(
        `Sample amendment + remediation + fresh V2 evidence + audit receipt processed. ` +
        `Changed clauses: ${impactSummary.changedClauses?.length ?? 0}; ` +
        `affected: ${impactSummary.affectedControls?.length ?? 0}; stale evidence: ${impactSummary.staleEvidence?.length ?? 0}; ` +
        `unaffected preserved: ${impactSummary.evaluatedControls?.length ?? 0}; ` +
        `receiptMode: ${receipt?.receiptMode ?? "see receipt"}; currentCompliance: ${receipt?.currentCompliance === true ? "true" : "false"}. ` +
        `Values are read from backend records.`
      );
      setImpact(impactSummary);
    });
  }

  return (
    <section className="section contract-workflow" style={{ marginBottom: 24 }}>
      <div className="section-title">Vendor obligation change</div>

      {/* Product promise + exactly what evidence verification does/does not establish */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-title">What has changed in our vendor obligations, and what needs attention?</div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 8 }}>
          Contract changes have consequences. Cordane maps amendments to affected controls,
          separates stale evidence from preserved proof, creates targeted Jira remediation,
          and makes accountable human + evidence checkpoints explicit.
        </div>
      </div>

      {/* Actual amendment-impact output. Nothing illustrative is inserted. */}
      <div style={{ marginBottom: 20 }}>
        <AmendmentImpactView impacts={impact ? [impact] : []} controls={controls} />
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-title">1. Register contract or vendor amendment</div>
        <div className="form-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, marginTop: 12 }}>
          <label>Counterparty<br /><input className="input" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} /></label>
          <label>Contract title<br /><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Version<br /><input className="input" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="v1, v2, amendment-3" /></label>
          <label>Source document reference<br /><input className="input" value={originalDocumentReference} onChange={(e) => setOriginalDocumentReference(e.target.value)} /></label>
          <label>Effective date<br /><input className="input" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></label>
          <label>Expiry date<br /><input className="input" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} /></label>
        </div>

        <div style={{ marginTop: 10 }}>
          <label>Contract text (actual source; nothing is invented)<br />
            <textarea className="input" rows={12} value={extractedText} onChange={(e) => setExtractedText(e.target.value)} style={{ width: "100%", fontFamily: "monospace" }} />
          </label>
        </div>
        <div style={{ marginTop: 8 }}>
          <input type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={onFile} />
          <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 8 }}>.txt / .md only; readable PDFs not claimed here.</span>
        </div>

        <details style={{ marginTop: 12 }}>
          <summary>Human-confirmed structured obligations (required; no paid model inference)</summary>
          <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Supply a JSON array. Each item needs <code>sourceClauseId</code> or <code>clauseIdentifier</code>, a verbatim
            <code>sourceQuote</code>, <code>requiredAction</code>, explicit <code>acceptanceCriteria</code>, and any known fields.
            Review and correct every interpretation before confirming. Ambiguous or unproven items must remain out or require human remapping.
          </p>
          <textarea
            className="input"
            rows={10}
            value={confirmedProposalsJson}
            onChange={(e) => setConfirmedProposalsJson(e.target.value)}
            placeholder={'[{"clauseIdentifier":"8.2","sourceQuote":"...","requiredAction":"...","acceptanceCriteria":["..."]}]'}
            style={{ width: "100%", fontFamily: "monospace" }}
          />
          <label style={{ display: "block", marginTop: 8 }}>
            <input type="checkbox" checked={humanConfirmedStructuredResult} onChange={(e) => setHumanConfirmedStructuredResult(e.target.checked)} />{' '}
            I reviewed and confirmed the structured result; I am not asking Cordane to invent contractual meaning.
          </label>
        </details>

        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <button className="btn" disabled={!!busy} onClick={() => guard("Register contract", async () => { validateRequired(); await register(version, extractedText, originalDocumentReference, !!contractId); })}>
            {contractId ? "Register new version / amendment" : "Register contract"}
          </button>
          <button className="btn" disabled={!!busy || !versionId || !contractId} onClick={() => guard("Extract controls", async () => extract())}>Compile contractual controls</button>
          <button className="btn small" disabled={!!busy} onClick={runGuidedSample}>Run guided sample (Clinic 48h → 24h)</button>
        </div>

        {warnings.length > 0 && <ul className="warnings">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        {documentHash && (
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>
            Version {registeredVersion}; source SHA-256 <span className="mono">{documentHash}</span>; {clauseCount} clause heading(s); contract <span className="mono">{contractId}</span>
          </div>
        )}
      </div>

      {controls.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-title">2. Compiled contractual controls</div>
          <label>Control<br />
            <select className="input" value={controlId ?? ""} onChange={(e) => setControlId(e.target.value)}>
              {controls.map((c) => <option key={c.controlId} value={c.controlId}>{c.clauseIdentifier ?? c.sourceClause}: {c.requiredAction}</option>)}
            </select>
          </label>
          {selectedControl && (
            <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
              <div><strong>Obligation:</strong> {selectedControl.requiredAction}</div>
              <div><strong>Responsible party:</strong> {selectedControl.responsibleParty}; <strong>Owner:</strong> {selectedControl.internalOwner ?? "—"}</div>
              <div><strong>Source clause:</strong> {selectedControl.clauseIdentifier ?? selectedControl.sourceClause}</div>
              <blockquote style={{ borderLeft: "3px solid var(--border)", paddingLeft: 10, margin: 0 }}>{selectedControl.sourceQuote}</blockquote>
              <div><strong>Trigger:</strong> {selectedControl.triggerOrCondition ?? "—"}; <strong>Deadline:</strong> {selectedControl.deadline ? `${selectedControl.deadline.value} ${selectedControl.deadline.unit}` : "—"}</div>
              <div><strong>Risk:</strong> {selectedControl.riskLevel} — {selectedControl.riskReason}</div>
              <div><strong>Required evidence:</strong> {selectedControl.requiredEvidence.join(", ") || "—"}</div>
              <div><strong>Human review:</strong> {selectedControl.status}</div>
              <div><strong>Acceptance criteria:</strong><ul>{selectedControl.acceptanceCriteria.map((c, i) => <li key={i}>{c}</li>)}</ul></div>
            </div>
          )}
          {extractionWarnings.length > 0 && <ul className="warnings">{extractionWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        </div>
      )}

      {selectedControl && (selectedControl.recompilationState === "REQUIRES_MAPPING_REVIEW" || selectedControl.recompilationState === "RECOMPILATION_FAILED") && contractId && (
        <div className="card app-error" style={{ marginBottom: 16 }}>
          <div className="card-title">Amendment recompilation needs explicit human mapping</div>
          <div style={{ fontSize: 12, marginTop: 8 }}>
            Verification is blocked. Failed re-extraction did not replace the old obligation. Supply a verbatim quote from the amended clause, the new obligation, any new deadline, and explicitly remapped acceptance criteria.
          </div>
          {selectedControl.recompilationError && <div style={{ marginTop: 6 }}>{selectedControl.recompilationError}</div>}
          <input className="input" value={remapSourceQuote} onChange={(e) => setRemapSourceQuote(e.target.value)} placeholder="Verbatim quote from amended clause" style={{ marginTop: 10, width: "100%" }} />
          <input className="input" value={remapRequiredAction} onChange={(e) => setRemapRequiredAction(e.target.value)} placeholder="New required action" style={{ marginTop: 8, width: "100%" }} />
          <textarea className="input" rows={4} value={remapAcceptanceCriteria} onChange={(e) => setRemapAcceptanceCriteria(e.target.value)} placeholder="One acceptance criterion per line" style={{ marginTop: 8, width: "100%" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input className="input" type="number" value={remapDeadlineValue} onChange={(e) => setRemapDeadlineValue(e.target.value)} placeholder="Deadline value (blank = none)" />
            <select className="input" value={remapDeadlineUnit} onChange={(e) => setRemapDeadlineUnit(e.target.value)}>
              <option value="hours">hours</option><option value="days">days</option><option value="months">months</option><option value="years">years</option>
            </select>
          </div>
          <button className="btn" disabled={!!busy} style={{ marginTop: 10 }} onClick={() => guard("Remap amendment", async () => {
            const criteria = remapAcceptanceCriteria.split(/\n+/).map((c) => c.trim()).filter(Boolean);
            await run(ACTIONS.REMAP_CONTROL, {
              contractId,
              controlId: selectedControl.controlId,
              sourceQuote: remapSourceQuote,
              requiredAction: remapRequiredAction,
              acceptanceCriteria: criteria,
              deadline: remapDeadlineValue.trim() ? { value: Number(remapDeadlineValue), unit: remapDeadlineUnit } : null,
            });
            setRemapSourceQuote(""); setRemapRequiredAction(""); setRemapAcceptanceCriteria(""); setRemapDeadlineValue("");
          })}>Record my explicit remapping + human review</button>
        </div>
      )}

      {controlId && contractId && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-title">3. Submit & verify actual evidence</div>
          <div className="form-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, marginTop: 12 }}>
            <label>Evidence reference<br /><input className="input" value={evidenceReference} onChange={(e) => setEvidenceReference(e.target.value)} /></label>
            <label>Evidence type<br />
              <select className="input" value={evidenceType} onChange={(e) => setEvidenceType(e.target.value)}>
                <option value="document">document</option><option value="issue_attachment">issue_attachment</option><option value="confluence_page">confluence_page</option><option value="linked_work_item">linked_work_item</option>
              </select>
            </label>
            <label>Contract version<br /><input className="input" value={contractVersion} onChange={(e) => setContractVersion(e.target.value)} /></label>
            <label>Content type<br /><input className="input" value={contentType} onChange={(e) => setContentType(e.target.value)} /></label>
          <label>Evidence scope<br />
              <select className="input" value={evidenceScope} onChange={(e) => setEvidenceScope(e.target.value as typeof evidenceScope)}>
                <option value="UNSPECIFIED">Unspecified</option><option value="CONTROL_DESIGN">Control design aligned</option><option value="OPERATING_EFFECTIVENESS">Operating effectiveness evidence</option>
              </select>
            </label>
          </div>
          <label style={{ display: "block", marginTop: 10 }}>Evidence content<br /><textarea className="input" rows={10} value={evidenceContent} onChange={(e) => setEvidenceContent(e.target.value)} style={{ width: "100%" }} /></label>
          <input type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={onEvidenceFile} style={{ marginTop: 8 }} />
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn" disabled={!!busy || !evidenceReference.trim()} onClick={() => guard("Submit evidence", async () => {
              const r = await run<{ evidenceId: string }>(ACTIONS.SUBMIT_EVIDENCE, { contractId, controlId, evidenceReference, evidenceType, contractVersion, evidenceScope, ...(evidenceContent ? { evidenceContent, contentType } : {}) });
              setEvidenceId(r.evidenceId); setVerifyResult("Evidence submitted; not yet verified."); setNotice(`Evidence submitted: ${r.evidenceId}`);
            })}>Submit evidence</button>
            <button className="btn" disabled={!!busy || !evidenceId} onClick={() => guard("Verify evidence", async () => {
              const r = await run<{ outcome: string; reason: string }>(ACTIONS.VERIFY_EVIDENCE, { contractId, evidenceId });
              // Pull persisted criterion-level results + supporting excerpts.
              let assessments: CriterionVerification[] = [];
              try {
                const s = await run<{ evidence: import("../types").Evidence[] }>(ACTIONS.GET_CONTROL_STATUS, { controlId });
                const e = (s.evidence ?? []).find((x) => x.evidenceId === evidenceId);
                assessments = e?.criterionAssessments ?? [];
              } catch { /* verification itself returned; detailed pull failed */ }
              setCriterionAssessments(assessments);
              setVerifyResult(`${r.outcome}: ${r.reason}`); setNotice(r.outcome === "VERIFIED" ? "Verified against actual content." : r.reason);
            })}>Verify criterion by criterion</button>
            <button className="btn" disabled={!!busy || !evidenceId} onClick={() => guard("Human approval", async () => {
              await run(ACTIONS.APPROVE_VERIFICATION, { contractId, evidenceId, approvalScope: "criterion-level review of actual evidence" });
              setNotice("Recorded authenticated human approval. Re-run verification; Jira DONE is not required.");
            })}>Record my human approval (if required)</button>
          </div>
          {evidenceContent.trim().length === 0 && <div className="app-error" style={{ marginTop: 8 }}>Reference-only evidence cannot be verified. Supply readable evidence content.</div>}
          {verifyResult && <div className={verifyResult.startsWith("VERIFIED") ? "app-success" : "app-error"} style={{ marginTop: 10 }}>{verifyResult}</div>}

          <div className="app-error" style={{ marginTop: 10, background: "var(--surface)", color: "var(--text)", borderLeft: "3px solid var(--amber)" }}>
            <strong>Scope of verification.</strong> `VERIFIED` means actual evidence supports each currently
            applicable acceptance criterion for the current contract version. A written procedure can
            establish <em>control-design alignment</em> (e.g. “notify within 24 hours”); it does not establish
            <em> operating effectiveness</em>. SLA performance requires operational records such as incident
            timestamps, notification logs, service reports, or provider attestations appropriate to the claim.
            A report announcement is not the report itself. Jira `DONE` is not contractual verification.
          </div>

          {criterionAssessments.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <strong>Criterion-level assessment</strong>
              {criterionAssessments.map((c, i) => (
                <div key={i} className="card" style={{ padding: 10, marginTop: 8 }}>
                  <div><strong>{c.criterion}</strong></div>
                  <div style={{ fontSize: 12 }}>Assessment: <span className={c.assessment === "SUPPORTED" ? "badge badge-verified" : c.assessment === "AMBIGUOUS" ? "badge badge-change" : "badge badge-stale"}>{c.assessment}</span></div>
                  <div style={{ fontSize: 12, marginTop: 4 }}>{c.explanation}</div>
                  {c.supportingExcerpt && <blockquote style={{ borderLeft: "3px solid var(--border)", paddingLeft: 8, margin: "6px 0 0", fontSize: 12 }}>{c.supportingExcerpt}</blockquote>}
                  {c.excerptRejected && <div className="app-error" style={{ marginTop: 4 }}>A model-proposed excerpt was rejected because it is not in the evidence.</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Amendment section */}
      {contractId && versionId && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-title">4. Amendment impact</div>
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn" disabled={!!busy} onClick={() => guard("Register amendment", async () => { validateRequired(version); await register(version, extractedText, originalDocumentReference, true); })}>Register this version as amendment</button>
            <button className="btn" disabled={!!busy || !priorVersionId || !versionId} onClick={() => guard("Compare versions", async () => {
              const r = await run<{ impact: AmendmentImpact } | AmendmentImpact>(ACTIONS.COMPARE_VERSIONS, { contractId, priorVersionId, newVersionId: versionId });
              setImpact((r as any).impact ?? r);
            })}>Compare prior → amendment</button>
          </div>
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>
            Register a new version label (e.g. v2) with changed clause text, then compare. `priorVersionId` is the previously registered version.
          </div>
        </div>
      )}

      {impact && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-title">Amendment impact — actual records</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginTop: 12 }}>
            <div><strong>Changed clauses</strong><br />{impact.changedClauses.length}</div>
            <div><strong>Affected controls</strong><br />{impact.affectedControls.length}</div>
            <div><strong>Stale evidence</strong><br />{impact.staleEvidence.length}</div>
            <div><strong>Unaffected preserved</strong><br />{impact.evaluatedControls.length}</div>
            <div><strong>Remediation</strong><br />{impact.requiredRemediation.length}</div>
            <div><strong>Human decision required</strong><br />{impact.humanDecisionRequired ? "YES" : "NO"}</div>
          </div>
          <div style={{ marginTop: 12 }}>
            <strong>What changed</strong>
            {impact.changedClauses.map((c, i) => (
              <div key={i} style={{ marginTop: 8, fontSize: 12 }}>
                <div className="mono">{c.clauseIdentifier ?? c.clauseId}</div>
                <div><del>{c.oldText}</del></div>
                <div><ins>{c.newText}</ins></div>
                <div>Classification: {c.classification}; {c.semanticImpact}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12 }}><strong>Evaluated and left intact</strong>
            {impact.evaluatedControls.map((c) => <div key={c.controlId} style={{ fontSize: 12 }}>{c.controlId}: {c.reason}</div>)}
          </div>

          {/* Human amendment decision */}
          <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
            <strong>Human decision</strong>
            <div style={{ fontSize: 12 }}>
              Current: {impact.humanDecision ?? "PENDING"}
              {impact.humanDecisionBy ? ` by ${impact.humanDecisionBy}` : ""}
              {impact.humanDecisionReason ? ` — ${impact.humanDecisionReason}` : ""}
            </div>
            <input className="input" value={decisionReason} onChange={(e) => setDecisionReason(e.target.value)} placeholder="Reason (required to reject)" style={{ marginTop: 8, width: "100%" }} />
            <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <button className="btn small" disabled={!!busy} onClick={() => guard("Amendment approval", async () => {
                await run(ACTIONS.AMENDMENT_DECISION, { contractId, impactId: impact.impactId, decision: "APPROVED", reason: decisionReason });
                setImpact({ ...impact, humanDecision: "APPROVED" });
              })}>Approve mapped interpretation</button>
              <button className="btn small" disabled={!!busy} onClick={() => guard("Amendment rejection", async () => {
                await run(ACTIONS.AMENDMENT_DECISION, { contractId, impactId: impact.impactId, decision: "REJECTED", reason: decisionReason });
                setImpact({ ...impact, humanDecision: "REJECTED", humanDecisionReason: decisionReason });
              })}>Reject &amp; explain</button>
              <button className="btn small" disabled={!!busy} onClick={() => guard("Reopen amendment", async () => {
                await run(ACTIONS.AMENDMENT_DECISION, { contractId, impactId: impact.impactId, decision: "PENDING", reason: decisionReason });
                setImpact({ ...impact, humanDecision: "PENDING" });
              })}>Leave / reopen pending</button>
            </div>
          </div>
        </div>
      )}

      {/* Jira */}
      {contractId && controlId && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-title">5. Jira remediation (real)</div>
          <div className="form-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, marginTop: 12 }}>
            <label>Jira project key<br /><input className="input" value={jiraProjectKey} onChange={(e) => setJiraProjectKey(e.target.value)} placeholder="SEC" /></label>
            <label>Issue type<br /><input className="input" value={issueType} onChange={(e) => setIssueType(e.target.value)} /></label>
            <label>Summary<br /><input className="input" value={jiraSummary} onChange={(e) => setJiraSummary(e.target.value)} placeholder="(auto from clause)" /></label>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button className="btn" disabled={!!busy || !jiraProjectKey.trim()} onClick={() => guard("Create Jira remediation", async () => {
              const r = await run<{ issueKey: string }>(ACTIONS.CREATE_REMEDIATION, { contractId, controlId, projectKey: jiraProjectKey.trim(), issueType, ...(jiraSummary.trim() ? { summary: jiraSummary } : {}) });
              setJiraIssueKey(r.issueKey); setJiraIssueStatus("UNKNOWN"); setNotice(`Jira returned real issue key: ${r.issueKey}`);
            })}>Create remediation issue in Jira</button>
            {jiraIssueKey && <button className="btn small" disabled={!!busy} onClick={() => guard("Refresh Jira status", async () => {
              const r = await run<{ linkedJiraIssues: { issueKey: string; status: string }[] }>(ACTIONS.GET_CONTROL_STATUS, { controlId });
              const match = (r.linkedJiraIssues ?? []).find((i) => i.issueKey === jiraIssueKey);
              setJiraIssueStatus(match?.status ?? "UNKNOWN");
            })}>Refresh Jira status</button>}
          </div>
          {jiraIssueKey && (
            <div style={{ marginTop: 10, fontSize: 12 }}>
              Created/linked issue <a href={`/browse/${jiraIssueKey}`} target="_blank" rel="noreferrer" className="mono">{jiraIssueKey}</a>; Jira status (not contractual verification): {jiraIssueStatus ?? "UNKNOWN"}
            </div>
          )}
        </div>
      )}

      {error && <div className="app-error" style={{ marginTop: 8 }}>{error}</div>}
      {notice && !error && <div className="app-success" style={{ marginTop: 8 }}>{notice}</div>}
      {busy && <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>Working: {busy}…</div>}
    </section>
  );
}
