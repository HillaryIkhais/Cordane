import type { Control, Evidence } from "../types";

interface Props {
  control: Control;
  evidence: Evidence[];
}

export function ControlDetail({ control, evidence }: Props) {
  const controlEvidence = evidence.filter((e) => e.controlId === control.controlId);

  return (
    <div className="section">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div className="section-title">Control Detail</div>
        <div>
          <span className={`badge ${control.status === "VERIFIED" ? "badge-verified" : control.status === "STALE" ? "badge-stale" : "badge-active"}`}>{control.status}</span>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title"><span className="mono">{control.controlId}</span></div>
            <div className="card-sub">{control.obligationType} &middot; responsible: {control.responsibleParty} &middot; version {control.sourceVersion}</div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12, marginTop: 12 }}>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Source Clause</div>
            <div className="mono" style={{ fontSize: 12 }}>{control.clauseIdentifier ?? control.sourceClause}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Source Quote</div>
            <div style={{ fontSize: 12, fontStyle: "italic", color: "var(--text)" }}>"{control.sourceQuote}"</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Required Action</div>
            <div style={{ fontSize: 12 }}>{control.requiredAction}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Trigger / Condition</div>
            <div style={{ fontSize: 12 }}>{control.triggerOrCondition || "—"}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Deadline</div>
            <div style={{ fontSize: 12 }}>{control.deadline ? `${control.deadline.value} ${control.deadline.unit}` + (control.deadline.recurring ? " (recurring)" : "") : "—"}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Risk</div>
            <div style={{ fontSize: 12, fontWeight: 700 }}>{control.riskLevel}</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{control.riskReason}</div>
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 8 }}>Acceptance Criteria</div>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text)" }}>
            {control.acceptanceCriteria.map((c, i) => <li key={i} style={{ marginBottom: 4, fontSize: 12 }}>{c}</li>)}
          </ul>
        </div>

        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 8 }}>Required Evidence</div>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text)" }}>
            {control.requiredEvidence.map((c, i) => <li key={i} style={{ marginBottom: 4, fontSize: 12 }}>{c}</li>)}
          </ul>
        </div>

        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 8 }}>Linked Jira Work</div>
          {control.linkedJiraIssueIds.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text)" }}>
              {control.linkedJiraIssueIds.map((k) => <li key={k} style={{ marginBottom: 4, fontSize: 12 }}><span className="mono">{k}</span></li>)}
            </ul>
          ) : (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No linked Jira issues.</div>
          )}
        </div>
      </div>

      {/* Evidence */}
      <div className="section" style={{ marginTop: 20 }}>
        <div className="section-title">Evidence</div>
        {controlEvidence.length > 0 ? (
          <table>
            <thead>
              <tr><th>Reference</th><th>Type</th><th>Submitted</th><th>Version</th><th>Outcome</th><th>Reason</th></tr>
            </thead>
            <tbody>
              {controlEvidence.map((e) => (
                <tr key={e.evidenceId}>
                  <td><span className="mono" style={{ fontSize: 12 }}>{e.evidenceReference}</span></td>
                  <td><span className="tag">{e.evidenceType}</span></td>
                  <td><span className="mono" style={{ fontSize: 11 }}>{e.submittedAt.slice(0, 10)}</span></td>
                  <td>{e.contractVersion}</td>
                  <td><span className={`badge ${e.verificationOutcome === "VERIFIED" ? "badge-verified" : e.verificationOutcome === "STALE" ? "badge-stale" : "badge-change"}`}>{e.verificationOutcome}</span></td>
                  <td style={{ fontSize: 11, color: "var(--text-muted)" }}>{e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">No evidence submitted for this control.</div>
        )}
      </div>
    </div>
  );
}
