import type { Control, Evidence, AmendmentImpact } from "../types";

interface Props {
  controls: Control[];
  impacts: AmendmentImpact[];
  evidence: Evidence[];
  onSelectControl: (c: Control) => void;
  onViewImpacts?: () => void;
}

export function ControlRoom({ controls, impacts, evidence, onSelectControl, onViewImpacts }: Props) {
  const staleControls = controls.filter(
    (c) => c.status === "STALE" || c.status === "CHANGE_REVIEW_REQUIRED"
  );
  const verified = controls.filter((c) => c.status === "VERIFIED");
  const staleEvidence = evidence.filter((e) => e.historicalValidity !== "VALID");

  if (controls.length === 0 && impacts.length === 0) {
    return (
      <div className="section">
        <div className="section-title">Contract Control Room</div>
        <div className="empty">
          No contracts are registered for this installation yet. Register a signed
          agreement, then extract its controls, and they will appear here.
        </div>
      </div>
    );
  }

  return (
    <div className="section">
      <div className="section-title">Contract Control Room</div>

      {/* KPI row */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, marginBottom: 20 }}>
        <Kpi label="Active Controls" value={controls.length} />
        <Kpi label="Requiring Attention" value={staleControls.length} accent="amber" />
        <Kpi label="Stale Evidence" value={staleEvidence.length} accent="warn" />
        <Kpi label="Verified" value={verified.length} accent="ok" />
        <Kpi label="Amendment Impacts" value={impacts.length} accent="amber" />
      </div>

      {/* Controls requiring attention */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div className="section-title">Controls Requiring Attention</div>
          {staleControls.length === 0 && <span className="badge badge-verified">All clear</span>}
        </div>
        {staleControls.length > 0 ? (
          <table>
            <thead>
              <tr><th>Control</th><th>Clause</th><th>Status</th><th>Version</th><th>Linked Jira</th><th></th></tr>
            </thead>
            <tbody>
              {staleControls.map((c) => (
                <tr key={c.controlId}>
                  <td><span className="mono">{c.controlId}</span><br/><span className="tag">{c.obligationType}</span></td>
                  <td><span className="mono">{c.clauseIdentifier ?? c.sourceClause}</span></td>
                  <td><span className={`badge ${badgeClass(c.status)}`}>{c.status}</span></td>
                  <td>{c.sourceVersion}</td>
                  <td>{c.linkedJiraIssueIds.join(", ") || "—"}</td>
                  <td><button className="btn small" onClick={() => onSelectControl(c)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">No controls require attention.</div>
        )}
      </div>

      {/* Stale evidence */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div className="section-title">Stale Evidence</div>
          {staleEvidence.length === 0 && <span className="badge badge-verified">None</span>}
        </div>
        {staleEvidence.length > 0 ? (
          <table>
            <thead>
              <tr><th>Evidence</th><th>Control</th><th>Outcome</th><th>Version</th><th>Reason</th></tr>
            </thead>
            <tbody>
              {staleEvidence.map((e) => (
                <tr key={e.evidenceId}>
                  <td><span className="mono">{e.evidenceId}</span><br/><span className="tag">{e.evidenceType}</span></td>
                  <td><span className="mono">{e.controlId}</span></td>
                  <td><span className={`badge ${badgeClass(e.verificationOutcome)}`}>{e.verificationOutcome}</span></td>
                  <td>{e.contractVersion}</td>
                  <td style={{ fontSize: 12, color: "var(--text-muted)" }}>{e.invalidationReason ?? e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">No stale evidence.</div>
        )}
      </div>

      {/* Amendment impacts */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div className="section-title">Recent Amendment Impacts</div>
          <button className="btn small" onClick={() => onViewImpacts?.()}>View all</button>
        </div>
        {impacts.length > 0 ? (
          <table>
            <thead>
              <tr><th>Amendment</th><th>Prior → New</th><th>Affected Controls</th><th>Stale Evidence</th><th>Human Decision</th><th></th></tr>
            </thead>
            <tbody>
              {impacts.map((i) => (
                <tr key={i.impactId}>
                  <td><span className="mono">{i.impactId}</span></td>
                  <td>{i.priorVersion} → {i.newVersion}</td>
                  <td>{i.affectedControls.length}</td>
                  <td>{i.staleEvidence.length}</td>
                  <td>{i.humanDecisionRequired ? <span className="badge badge-change">Pending</span> : <span className="badge badge-verified">Decided</span>}</td>
                  <td><button className="btn small" onClick={() => onViewImpacts?.()}>Inspect</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">No amendment impacts recorded.</div>
        )}
      </div>
    </div>
  );
}

function Kpi({ label, value, accent }: { label: string; value: number; accent?: "amber" | "warn" | "ok" }) {
  const color = accent === "amber" ? "var(--amber)" : accent === "warn" ? "var(--warn)" : "var(--ok)";
  return (
    <div className="card" style={{ padding: "14px" }}>
      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color: color }}>{value}</div>
    </div>
  );
}

function badgeClass(status: string) {
  switch (status) {
    case "VERIFIED": return "badge-verified";
    case "STALE": return "badge-stale";
    case "CHANGE_REVIEW_REQUIRED": return "badge-change";
    case "ACTIVE": return "badge-active";
    case "SUPERSEDED": return "badge-superseded";
    default: return "badge-active";
  }
}