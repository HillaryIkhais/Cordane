import type { Control, Evidence } from "../types";
import { StatusChip } from "./ControlRoom";

interface Props {
  control: Control;
  evidence: Evidence[];
  onBack?: () => void;
}

/**
 * Obligation detail — the relationship view.
 *
 * CONTRACT CLAUSE → OPERATIONAL CONTROL → JIRA WORK → EVIDENCE →
 * VERIFICATION DECISION, as one connected spine. The two evidence
 * categories are visually non-interchangeable: CONTROL_DESIGN is an
 * outlined dashed token (what should happen), OPERATING_EFFECTIVENESS is
 * a solid token (what actually happened).
 */
export function ControlDetail({ control, evidence, onBack }: Props) {
  const controlEvidence = evidence.filter((e) => e.controlId === control.controlId);
  const valid = controlEvidence.filter((e) => e.historicalValidity === "VALID");
  const invalidated = controlEvidence.filter((e) => e.historicalValidity !== "VALID");
  const latestOutcome =
    controlEvidence.length > 0
      ? controlEvidence[controlEvidence.length - 1].verificationOutcome
      : null;

  const needsAttention =
    control.status === "STALE" || control.status === "CHANGE_REVIEW_REQUIRED";
  const gate = control.status === "CHANGE_REVIEW_REQUIRED";

  return (
    <section className="section">
      <div className="section-title">
        <span>
          {onBack && (
            <button className="btn small" style={{ marginRight: 14 }} onClick={onBack}>
              ← Control Room
            </button>
          )}
          Obligation detail
        </span>
        <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <StatusChip status={control.status} />
        </span>
      </div>

      {/* Title block */}
      <div className="panel" style={{ marginBottom: 22 }}>
        <div className="eyebrow" style={{ marginBottom: 8 }}>
          {control.obligationType.replace(/_/g, " ")} · control {control.controlId}
        </div>
        <h2 className="h1" style={{ maxWidth: 900 }}>{control.requiredAction}</h2>
        <div className="identity-meta">
          <span className="id-strong">CLAUSE {control.clauseIdentifier ?? control.sourceClause}</span>
          <span>VERSION {control.sourceVersion}</span>
          <span>RESPONSIBLE: {control.responsibleParty.toUpperCase()}</span>
          <span className={`risk-${control.riskLevel}`} style={{ fontWeight: 700 }}>
            RISK {control.riskLevel}
          </span>
          <span>{control.riskReason}</span>
        </div>
      </div>

      {/* ---------------- the spine ---------------- */}
      <div className="spine">
        {/* 01 — contract clause */}
        <div className="spine-node lit">
          <div className="spine-rail">
            <div className="spine-marker">01</div>
            <div className="spine-line" />
          </div>
          <div className="spine-body">
            <div className="spine-label">
              Contract clause
              <span className="chip chip-neutral">{control.clauseIdentifier ?? control.sourceClause}</span>
            </div>
            <div className="spine-panel">
              <blockquote className="quote">“{control.sourceQuote}”</blockquote>
              <dl className="def def-grid" style={{ marginTop: 14 }}>
                <div>
                  <dt>Trigger / condition</dt>
                  <dd>{control.triggerOrCondition || "—"}</dd>
                </div>
                <div>
                  <dt>Deadline</dt>
                  <dd className="mono-val">
                    {control.deadline
                      ? `${control.deadline.value} ${control.deadline.unit}${control.deadline.recurring ? " (recurring)" : ""}`
                      : "—"}
                  </dd>
                </div>
                {control.consequenceOfNonFulfilment && (
                  <div>
                    <dt>Consequence of non-fulfilment</dt>
                    <dd>{control.consequenceOfNonFulfilment}</dd>
                  </div>
                )}
              </dl>
            </div>
          </div>
        </div>

        {/* 02 — operational control */}
        <div className="spine-node lit">
          <div className="spine-rail">
            <div className="spine-marker">02</div>
            <div className="spine-line" />
          </div>
          <div className="spine-body">
            <div className="spine-label">
              Operational control
              <span className="chip chip-neutral">{control.obligationType.replace(/_/g, " ")}</span>
              {control.internalOwner && <span>OWNER {control.internalOwner}</span>}
            </div>
            <div className="spine-panel">
              <div className="def-grid">
                <div>
                  <div className="eyebrow" style={{ marginBottom: 8 }}>Acceptance criteria</div>
                  <ol className="crit-list">
                    {control.acceptanceCriteria.map((a, i) => <li key={i}>{a}</li>)}
                  </ol>
                </div>
                <div>
                  <div className="eyebrow" style={{ marginBottom: 8 }}>Required evidence</div>
                  <ol className="crit-list">
                    {control.requiredEvidence.map((a, i) => <li key={i}>{a}</li>)}
                  </ol>
                </div>
              </div>
              {control.recompilationState === "REQUIRES_MAPPING_REVIEW" ||
                control.recompilationState === "RECOMPILATION_FAILED" ? (
                <div className="note note-red" style={{ marginTop: 14 }}>
                  <strong>Amendment recompilation needs explicit human mapping.</strong>{" "}
                  Verification is blocked until a human remaps this obligation against the
                  amended clause.
                  {control.recompilationError && (
                    <div className="mono" style={{ marginTop: 6, fontSize: 11 }}>{control.recompilationError}</div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* 03 — jira work */}
        <div className={`spine-node ${control.linkedJiraIssueIds.length > 0 ? "lit" : ""}`}>
          <div className="spine-rail">
            <div className="spine-marker">03</div>
            <div className="spine-line" />
          </div>
          <div className="spine-body">
            <div className="spine-label">
              Jira work
              <span className="chip chip-neutral">
                {control.linkedJiraIssueIds.length} linked
              </span>
            </div>
            <div className="spine-panel">
              {control.linkedJiraIssueIds.length > 0 ? (
                <div className="jira-row">
                  {control.linkedJiraIssueIds.map((k) => (
                    <a key={k} className="jira-chip" href={`/browse/${k}`} target="_blank" rel="noreferrer">
                      {k} <span className="arrow">↗</span>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="meta">No Jira work is linked to this control.</div>
              )}
              <div className="note" style={{ marginTop: 12 }}>
                Jira status is tracked for remediation, never as proof. A closed ticket does
                not advance any verification state in Cordane.
              </div>
            </div>
          </div>
        </div>

        {/* 04 — evidence */}
        <div className={`spine-node ${invalidated.length > 0 ? "alert" : valid.length > 0 ? "lit" : ""}`}>
          <div className="spine-rail">
            <div className="spine-marker">04</div>
            <div className="spine-line" />
          </div>
          <div className="spine-body">
            <div className="spine-label">
              Evidence
              <span className="chip chip-neutral">{controlEvidence.length} record{controlEvidence.length === 1 ? "" : "s"}</span>
              {invalidated.length > 0 && (
                <span className="chip chip-risk">{invalidated.length} invalidated</span>
              )}
            </div>

            {controlEvidence.length === 0 ? (
              <div className="spine-panel">
                <div className="meta">No evidence submitted for this control.</div>
              </div>
            ) : (
              controlEvidence.map((e) => (
                <div
                  key={e.evidenceId}
                  className={`ev-item ${e.historicalValidity === "VALID" ? "ev-valid" : "ev-invalidated"}`}
                >
                  <div className="ev-top">
                    <span className="ev-ref">{e.evidenceReference}</span>
                    <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <ScopeToken scope={e.contentType && e.evidenceType ? undefined : undefined} evidence={e} />
                      <OutcomeChip outcome={e.verificationOutcome} />
                    </span>
                  </div>
                  <div className="ev-meta">
                    <span>{e.evidenceId}</span>
                    <span>{e.evidenceType}</span>
                    <span>SUBMITTED {e.submittedAt.slice(0, 10)}</span>
                    <span>VERSION {e.contractVersion}</span>
                    <span>
                      VALIDITY{" "}
                      <strong style={{ color: e.historicalValidity === "VALID" ? "var(--green-ink)" : "var(--red-ink)" }}>
                        {e.historicalValidity}
                      </strong>
                    </span>
                    {e.reviewer && <span>REVIEWER {e.reviewer}</span>}
                  </div>
                  <div className="ev-reason">{e.reason}</div>
                  {e.invalidationReason && (
                    <div className="ev-reason" style={{ color: "var(--red-ink)" }}>
                      Invalidated: {e.invalidationReason}
                    </div>
                  )}
                  {e.humanApproval && (
                    <div className="approval-record">
                      <div className="ar-title">Authenticated human approval</div>
                      <div>DECISION {e.humanApproval.decision}</div>
                      <div>BY {e.humanApproval.approvedBy} · {e.humanApproval.approvedAt}</div>
                      <div>SCOPE {e.humanApproval.approvalScope}</div>
                      <div>CONTENT HASH {String(e.humanApproval.evidenceContentHash).slice(0, 24)}…</div>
                    </div>
                  )}
                  {e.criterionAssessments && e.criterionAssessments.length > 0 && (
                    <div style={{ marginTop: 10 }}>
                      <div className="eyebrow" style={{ marginBottom: 6 }}>Criterion-level assessment</div>
                      {e.criterionAssessments.map((c, i) => (
                        <div key={i} className="crit-card">
                          <div className="crit-criterion">{c.criterion}</div>
                          <span
                            className={
                              c.assessment === "SUPPORTED"
                                ? "chip chip-verified"
                                : c.assessment === "AMBIGUOUS"
                                ? "chip chip-pending"
                                : "chip chip-risk"
                            }
                          >
                            {c.assessment.replace(/_/g, " ")}
                          </span>
                          <div className="crit-explain">{c.explanation}</div>
                          {c.supportingExcerpt && (
                            <blockquote>“{c.supportingExcerpt}”</blockquote>
                          )}
                          {c.excerptRejected && (
                            <div className="crit-explain" style={{ color: "var(--red-ink)" }}>
                              A model-proposed excerpt was rejected because it is not in the evidence.
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* 05 — verification decision */}
        <div className={`spine-node ${gate ? "gate" : needsAttention ? "alert" : latestOutcome === "VERIFIED" ? "lit" : ""}`}>
          <div className="spine-rail">
            <div className="spine-marker">05</div>
          </div>
          <div className="spine-body">
            <div className="spine-label">Verification decision</div>
            <div className="spine-panel">
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
                {latestOutcome ? (
                  <OutcomeChip outcome={latestOutcome} big />
                ) : (
                  <span className="chip chip-neutral">Not yet assessed</span>
                )}
                <span className="chip chip-neutral">Control status {control.status.replace(/_/g, " ")}</span>
              </div>
              <div className="def-grid">
                <div>
                  <dt className="eyebrow">Outstanding actions</dt>
                  <dd style={{ fontSize: 13 }}>
                    {invalidated.length > 0
                      ? `${invalidated.length} evidence record(s) invalidated — new proof required for version ${control.sourceVersion}.`
                      : needsAttention
                      ? "This control changed with an amendment — human review required."
                      : valid.length > 0
                      ? "None. Evidence on record supports the current acceptance criteria."
                      : "No evidence yet — submit proof to establish verification."}
                  </dd>
                </div>
                <div>
                  <dt className="eyebrow">Evidence split</dt>
                  <dd className="mono-val">
                    VALID {valid.length} · INVALIDATED {invalidated.length} · TOTAL {controlEvidence.length}
                  </dd>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** CONTROL_DESIGN (outlined) vs OPERATING_EFFECTIVENESS (solid) — never interchangeable. */
function ScopeToken({ evidence }: { scope?: undefined; evidence: Evidence }) {
  const scope =
    (evidence as any).evidenceScope ??
    inferScope(evidence);
  if (scope === "CONTROL_DESIGN") {
    return <span className="scope scope-design">◇ Control design</span>;
  }
  if (scope === "OPERATING_EFFECTIVENESS") {
    return <span className="scope scope-operating">■ Operating effectiveness</span>;
  }
  return <span className="scope scope-unspecified">○ Scope unspecified</span>;
}

/**
 * The backend stores the scope on criterion assessments / evidence records;
 * older records may not carry an explicit scope. Never guess upward: absent
 * scope renders as unspecified, which is the honest state.
 */
function inferScope(evidence: Evidence): string {
  const anyE = evidence as any;
  if (typeof anyE.evidenceScope === "string") return anyE.evidenceScope;
  return "UNSPECIFIED";
}

function OutcomeChip({ outcome, big }: { outcome: string; big?: boolean }) {
  const cls =
    outcome === "VERIFIED" ? "chip chip-verified" :
    outcome === "STALE" || outcome === "REJECTED" || outcome === "INSUFFICIENT_EVIDENCE" ? "chip chip-risk" :
    outcome === "REQUIRES_HUMAN_REVIEW" ? "chip chip-pending" :
    "chip chip-neutral";
  return <span className={cls} style={big ? { fontSize: 12, padding: "5px 12px" } : undefined}>{outcome.replace(/_/g, " ")}</span>;
}
