import type { Control, AmendmentImpact } from "../types";

interface Props {
  impacts: AmendmentImpact[];
  controls: Control[];
}

export function AmendmentImpactView({ impacts, controls }: Props) {
  const impact = impacts[0];
  if (!impact) {
    return (
      <div className="section">
        <div className="section-title">Amendment Impact</div>
        <div className="empty">
          No amendment impacts recorded. Register a second version of a contract to
          see impact propagation.
        </div>
      </div>
    );
  }

  const affected = impact.affectedControls
    .map((cid) => controls.find((c) => c.controlId === cid))
    .filter(Boolean) as Control[];

  const evaluated = impact.evaluatedControls ?? [];

  return (
    <div className="section">
      <div className="section-title">Amendment Impact</div>
      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">{impact.contractId}</div>
            <div className="card-sub">
              v{impact.priorVersion} &rarr; v{impact.newVersion} &middot;{" "}
              <span className="mono">{impact.impactId}</span>
            </div>
          </div>
          <span className={`badge ${impact.humanDecisionRequired ? "badge-change" : "badge-verified"}`}>
            {impact.humanDecisionRequired ? "Human decision required" : "Decision recorded"}
          </span>
        </div>

        {/* Clause diff */}
        {impact.changedClauses.length > 0 ? (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 10 }}>
              Clause Changes
            </div>
            {impact.changedClauses.map((c, i) => (
              <div className="diff" key={`${c.clauseId}-${i}`}>
                <div style={{ display: "flex", gap: 0 }}>
                  <div className="diff-col">
                    <div className="diff-label">Previous Clause ({c.clauseIdentifier ?? c.clauseId})</div>
                    <div className="diff-text diff-old">{c.oldText || "—"}</div>
                  </div>
                  <div className="diff-col">
                    <div className="diff-label">New Clause</div>
                    <div className="diff-text diff-new">{c.newText || "—"}</div>
                  </div>
                </div>
                <div className="diff-meta">
                  <strong>Classification:</strong> {c.classification}&nbsp;&middot;&nbsp;
                  <strong>Impact:</strong> {c.semanticImpact}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ marginTop: 16, fontSize: 12, color: "var(--text-muted)" }}>
            No clause text changed in this amendment.
          </div>
        )}

        {/* Affected controls */}
        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 10 }}>
            Affected Controls ({affected.length})
          </div>
          <table>
            <thead>
              <tr>
                <th>Control</th>
                <th>Clause</th>
                <th>Status</th>
                <th>Jira</th>
                <th>Remediation</th>
              </tr>
            </thead>
            <tbody>
              {affected.length > 0 ? (
                affected.map((c) => (
                  <tr key={c.controlId}>
                    <td>
                      <span className="mono">{c.controlId}</span>
                    </td>
                    <td>
                      <span className="mono tag">{c.clauseIdentifier ?? c.sourceClause}</span>
                    </td>
                    <td>
                      <span className={`badge ${c.status === "STALE" ? "badge-stale" : "badge-change"}`}>
                        {c.status}
                      </span>
                    </td>
                    <td>{c.linkedJiraIssueIds.join(", ") || "—"}</td>
                    <td>
                      {impact.requiredRemediation.includes(c.controlId) ? (
                        <span className="badge badge-change">Remediation required</span>
                      ) : (
                        <span className="badge badge-verified">No change</span>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="empty" style={{ padding: 12, textAlign: "left" }}>
                    No controls affected by this amendment.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Evaluated and left intact — the over-invalidation guard */}
        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 10 }}>
            Evaluated and Left Intact ({evaluated.length})
          </div>
          {evaluated.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>Control</th>
                  <th>Clause</th>
                  <th>Status</th>
                  <th>Why it was not affected</th>
                </tr>
              </thead>
              <tbody>
                {evaluated.map((e) => {
                  const c = controls.find((x) => x.controlId === e.controlId);
                  return (
                    <tr key={e.controlId}>
                      <td>
                        <span className="mono">{e.controlId}</span>
                      </td>
                      <td>
                        <span className="mono tag">{c?.clauseIdentifier ?? c?.sourceClause ?? "—"}</span>
                      </td>
                      <td>
                        <span className="badge badge-verified">{c?.status ?? "UNCHANGED"}</span>
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-muted)" }}>{e.reason}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              No controls were evaluated against a changed clause.
            </div>
          )}
        </div>

        {/* Stale evidence */}
        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 10 }}>
            Evidence Invalidated ({impact.staleEvidence.length})
          </div>
          {impact.staleEvidence.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text)" }}>
              {impact.staleEvidence.map((eid) => (
                <li key={eid} style={{ marginBottom: 4, fontSize: 12 }}>
                  <span className="mono">{eid}</span> — no longer valid under the current
                  contract version.
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              No evidence was invalidated.
            </div>
          )}
        </div>

        {/* Remediation */}
        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 10 }}>
            Remediation Required ({impact.requiredRemediation.length})
          </div>
          {impact.requiredRemediation.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text)" }}>
              {impact.requiredRemediation.map((cid) => {
                const c = controls.find((x) => x.controlId === cid);
                return (
                  <li key={cid} style={{ marginBottom: 6, fontSize: 12 }}>
                    <span className="mono">{cid}</span>
                    {c ? ` — ${c.requiredAction}` : ""} Create or update Jira
                    remediation work and request human approval.
                  </li>
                );
              })}
            </ul>
          ) : (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              No remediation required.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
