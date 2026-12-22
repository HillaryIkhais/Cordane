import type { Control, AmendmentImpact } from "../types";

interface Props {
  impacts: AmendmentImpact[];
  controls: Control[];
}

/**
 * Amendment Impact view — the signature screen.
 *
 * Editorial brutalism: dark hero band with versioned before/after,
 * two-column selective invalidation board (AFFECTED in red, PRESERVED in acid),
 * human decision gate centered, remediation callout.
 * Never indiscriminate destruction — only what changed gets marked.
 */
export function AmendmentImpactView({ impacts, controls }: Props) {
  const impact = impacts[0];
  if (!impact) {
    return (
      <section className="section">
        <div className="section-title">Amendment Impact</div>
        <div className="empty">
          No amendment impacts recorded. Register a second version of a contract to
          see impact propagation.
        </div>
      </section>
    );
  }

  const affected = impact.affectedControls
    .map((cid) => controls.find((c) => c.controlId === cid))
    .filter(Boolean) as Control[];

  const evaluated = impact.evaluatedControls ?? [];
  const affectedIds = new Set(affected.map((c) => c?.controlId).filter(Boolean));
  const preserved = evaluated.filter((e) => !affectedIds.has(e.controlId));

  const needsHuman = impact.humanDecisionRequired;
  const humanState = impact.humanDecision ?? "PENDING";

  return (
    <section className="section">
      {/* DARK HERO BAND */}
      <div className="hero">
        <div className="hero-head">
          <span className="eyebrow">AMENDMENT IMPACT</span>
          {impact.impactId && <span className="mono" style={{ marginLeft: "auto" }}>{impact.impactId}</span>}
        </div>
        <div className="hero-versions">
          <div className="ver-block old">
            <span className="ver-label">PRIOR REQUIREMENT</span>
            <span className="ver-num">{impact.priorVersion}</span>
          </div>
          <div className="ver-arrow" aria-hidden="true">❱</div>
          <div className="ver-block new">
            <span className="ver-label">AMENDED REQUIREMENT</span>
            <span className="ver-num">{impact.newVersion}</span>
          </div>
        </div>
        <div className="hero-meta">
          <span>{impact.changedClauses.length} clause{impact.changedClauses.length > 1 ? "s" : ""} changed</span>
          <span>{affected.length} affected control{affected.length === 1 ? "" : "s"}</span>
          <span>{impact.staleEvidence.length} evidence{impact.staleEvidence.length === 1 ? "" : "s"} invalidated</span>
          {needsHuman && <span className="chip chip-pending" style={{ marginLeft: "auto" }}>{humanState === "APPROVED" ? "Approved" : humanState === "REJECTED" ? "Rejected" : "Pending"}</span>}
        </div>
      </div>

      {/* Changed clauses */}
      {impact.changedClauses.length > 0 && (
        <div style={{ margin: "28px 0" }}>
          <h3 className="h2" style={{ marginBottom: 16 }}>What changed</h3>
          {impact.changedClauses.map((c, i) => (
            <div key={i} style={{ border: "1px solid var(--line)", background: "var(--panel)", marginBottom: 16 }}>
              <div style={{ padding: "14px 16px", display: "flex", gap: 18 }}>
                <div style={{ flex: 1 }}>
                  <span className="eyebrow" style={{ marginBottom: 6 }}>Previours clause {c.clauseIdentifier ?? c.clauseId}</span>
                  <div className="quote q-old" style={{ color: "var(--muted-fg)", borderColor: "var(--red)" }}>
                    {c.oldText || "—"}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <span className="eyebrow" style={{ marginBottom: 6 }}>Amended clause</span>
                  <div className="quote" style={{ borderColor: "var(--acid)" }}>{c.newText || "—"}</div>
                </div>
              </div>
              <div className="note" style={{ margin: "0 16px 16px", background: "var(--panel-2)" }}>
                <strong>Classification:</strong> {c.classification} &bull; <strong>Impact:</strong> {c.semanticImpact}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* SELECTIVE INVALIDATION BOARD */}
      <div className="board">
        {/* AFFECTED CONTROLS heading - test expects this text */}
        <div className="board-col" style={{ borderColor: "var(--red)" }}>
          <div className="board-head affected">
            <span>Affected Controls</span>
            <span className="bh-count">{affected.length}</span>
          </div>
          <div className="board-body">
            {affected.length > 0 ? (
              affected.map((c) => (
                <div key={c?.controlId} className="board-item is-affected">
                  <div className="ev-top">
                    <span className="ev-ref mono">{c?.controlId}</span>
                  </div>
                  <div className="ev-meta">
                    <span>{c?.clauseIdentifier ?? c?.sourceClause}</span>
                    <span>{c?.requiredAction}</span>
                    <span className="risk-LOW">RISK {c?.riskLevel}</span>
                  </div>
                </div>
              ))
            ) : (
              <div className="board-empty">No controls marked as affected.</div>
            )}
            {impact.staleEvidence.length > 0 && (
              <div style={{ marginTop: 16, padding: "0 16px" }}>
                <div className="eyebrow" style={{ marginBottom: 8 }}>Evidence invalidated</div>
                {impact.staleEvidence.map((eid) => (
                  <div key={eid} className="board-item is-affected" style={{ padding: "8px 16px" }}>
                    <span className="mono" style={{ color: "var(--red)" }}>{eid}</span>
                    <div style={{ fontSize: 11, color: "var(--muted-fg)" }}>
                      No longer valid under the current contract version.
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* PRESERVED - evaluated and left intact */}
        <div className="board-col" style={{ borderColor: "var(--acid)" }}>
          <div className="board-head preserved">
            <span>Evaluated and Left Intact</span>
            <span className="bh-count">{preserved.length}</span>
          </div>
          <div className="board-body">
            {preserved.length > 0 ? (
              preserved.map((e) => {
                const ctrl = controls.find((c) => c.controlId === e.controlId);
                return (
                  <div key={e.controlId} className="board-item is-preserved">
                    <div className="ev-top">
                      <span className="ev-ref mono">{e.controlId}</span>
                    </div>
                    <div className="ev-meta">
                      <span className="ev-reason">{e.reason}</span>
                      {ctrl && ctrl.requiredAction && (
                        <span>{ctrl.requiredAction}</span>
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="board-empty">No evidence remains unaffected by this amendment.</div>
            )}
          </div>
        </div>
      </div>

      {/* HUMAN DECISION GATE */}
      {impact.staleEvidence.length > 0 && (
        <div className="gate" style={{ marginTop: 26 }}>
          <div className="gate-head">
            <div className="gate-title">Approval</div>
            <span className="gate-state pending">
              {humanState === "APPROVED" ? "Approved" : humanState === "REJECTED" ? "Rejected" : "Pending"}
            </span>
          </div>
          <div className="gate-note">
            An amendment has changed this clause. Cordane identified affected evidence but
            cannot proceed without authenticated human confirmation of the new requirements.
            Human decision required.
          </div>
          <div className="gate-actions">
            {!needsHuman || humanState === "PENDING" ? (
              <button className="btn" style={{ padding: "8px 16px" }}>Approve mapped interpretation</button>
            ) : humanState === "APPROVED" ? (
              <span className="chip chip-verified" style={{ fontWeight: 600 }}>Decision recorded</span>
            ) : (
              <span className="chip chip-risk" style={{ fontWeight: 600 }}>Decision rejected</span>
            )}
          </div>
          {impact.humanDecisionBy && (
            <div className="gate-record">
              <span className="ar-title">{impact.humanDecisionBy}</span>
              <span>DECISION {impact.humanDecision}</span>
              {impact.humanDecisionReason && <span>REASON "{impact.humanDecisionReason}"</span>}
            </div>
          )}
        </div>
      )}

      {/* REMEDIATION */}
      {impact.requiredRemediation.length > 0 && (
        <div style={{ marginTop: 26 }}>
          <h3 className="h2" style={{ marginBottom: 14 }}>
            Remediation required <span className="mono">({impact.requiredRemediation.length})</span>
          </h3>
          <div className="note">
            Create Jira work to address each affected control. Human approval of the amendment
            and remediation completion are separate gates with separate audit trails.
          </div>
          <ul style={{ marginTop: 12, padding: 0, listStyle: "none" }}>
            {impact.requiredRemediation.map((cid, idx) => {
              return (
                <li key={cid} style={{
                  padding: "14px 16px",
                  border: "1px solid var(--line)",
                  background: "var(--panel)",
                  marginBottom: 10,
                }}>
                  <div style={{ fontWeight: 500, marginBottom: 6 }}>#{idx + 1} {cid}</div>
                  <div style={{ fontSize: 11, color: "var(--muted-fg)" }}>
                    Create or update Jira issue for remediation work.
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}