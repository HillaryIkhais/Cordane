import type { Control, Evidence, AmendmentImpact } from "../types";

interface Props {
  controls: Control[];
  impacts: AmendmentImpact[];
  evidence: Evidence[];
  onSelectControl: (c: Control) => void;
  onViewImpacts?: () => void;
}

/**
 * Control Room — the dark overview moment.
 *
 * Editorial composition: a proportional status bar (what fraction of the
 * obligation set is actually proven), a stat strip with real numerical
 * hierarchy, then three signal tables. No wall of identical metric cards.
 */
export function ControlRoom({ controls, impacts, evidence, onSelectControl, onViewImpacts }: Props) {
  const staleControls = controls.filter(
    (c) => c.status === "STALE" || c.status === "CHANGE_REVIEW_REQUIRED"
  );
  const verified = controls.filter((c) => c.status === "VERIFIED");
  const staleEvidence = evidence.filter((e) => e.historicalValidity !== "VALID");
  const pendingDecisions = impacts.filter((i) => i.humanDecisionRequired && i.humanDecision !== "APPROVED");

  if (controls.length === 0 && impacts.length === 0) {
    return (
      <section className="section">
        <div className="section-title">Contract Control Room</div>
        <div className="empty">
          No contracts are registered for this installation yet. Register a signed
          agreement, then extract its controls, and they will appear here.
        </div>
      </section>
    );
  }

  const total = controls.length || 1;
  const pctVerified = Math.round((verified.length / total) * 100);
  const pctAttention = Math.round((staleControls.length / total) * 100);
  const pctOther = Math.max(0, 100 - pctVerified - pctAttention);

  return (
    <section className="section">
      <div className="section-title">
        <span>Contract Control Room</span>
        <span className="st-count mono">
          {controls.length} obligation{controls.length === 1 ? "" : "s"} under control
        </span>
      </div>

      {/* Proportional obligation state — one bar, honest arithmetic */}
      <div style={{ marginBottom: 16 }}>
        <div className="statusbar" role="img"
          aria-label={`${verified.length} verified, ${staleControls.length} requiring attention, ${controls.length - verified.length - staleControls.length} other`}>
          <div className="statusbar-seg seg-verified" style={{ width: `${pctVerified}%` }} />
          <div className="statusbar-seg seg-attention" style={{ width: `${pctAttention}%` }} />
          <div className="statusbar-seg seg-other" style={{ width: `${pctOther}%` }} />
        </div>
        <div className="statusbar-legend">
          <span className="lg"><span className="sw" style={{ background: "var(--acid)" }} /> Verified {verified.length}</span>
          <span className="lg"><span className="sw" style={{ background: "var(--red)" }} /> Requiring attention {staleControls.length}</span>
          <span className="lg"><span className="sw" style={{ background: "var(--graphite)" }} /> Other states {controls.length - verified.length - staleControls.length}</span>
          <span className="lg"><span className="sw" style={{ background: "transparent" }} /> Stale evidence {staleEvidence.length}</span>
        </div>
      </div>

      {/* Stat strip — hierarchy by consequence, not by template */}
      <div className="stat-strip" style={{ marginBottom: 26 }}>
        <div className="stat stat-major">
          <span className="stat-label">Requiring attention</span>
          <span className={`stat-num numeral ${staleControls.length > 0 ? "is-red" : "is-acid"}`}>
            {String(staleControls.length).padStart(2, "0")}
          </span>
          <span className="stat-sub">
            {staleControls.length > 0 ? "controls changed or stale — inspect below" : "no control is awaiting review"}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Verified</span>
          <span className={`stat-num sm numeral ${verified.length > 0 ? "is-acid" : ""}`}>
            {String(verified.length).padStart(2, "0")}
          </span>
          <span className="stat-sub">evidence supports criteria</span>
        </div>
        <div className="stat">
          <span className="stat-label">Stale evidence</span>
          <span className={`stat-num sm numeral ${staleEvidence.length > 0 ? "is-red" : ""}`}>
            {String(staleEvidence.length).padStart(2, "0")}
          </span>
          <span className="stat-sub">no longer proves current version</span>
        </div>
        <div className="stat">
          <span className="stat-label">Amendment impacts</span>
          <span className="stat-num sm numeral">{String(impacts.length).padStart(2, "0")}</span>
          <span className="stat-sub">
            {pendingDecisions.length > 0 ? `${pendingDecisions.length} awaiting human decision` : "decisions recorded"}
          </span>
        </div>
      </div>

      {/* Controls requiring attention */}
      <div style={{ marginBottom: 26 }}>
        <div className="section-title">
          <span>Controls requiring attention</span>
          {staleControls.length === 0 && <span className="chip chip-verified">All clear</span>}
        </div>
        {staleControls.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Control</th><th>Clause</th><th>Status</th><th>Version</th><th>Linked Jira</th><th /></tr>
              </thead>
              <tbody>
                {staleControls.map((c) => (
                  <tr key={c.controlId}>
                    <td><span className="mono">{c.controlId}</span><br /><span className="tag">{c.obligationType}</span></td>
                    <td><span className="mono">{c.clauseIdentifier ?? c.sourceClause}</span></td>
                    <td><StatusChip status={c.status} /></td>
                    <td className="mono">{c.sourceVersion}</td>
                    <td className="mono">{c.linkedJiraIssueIds.join(", ") || "—"}</td>
                    <td><button className="btn small" onClick={() => onSelectControl(c)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-strong">
            <span>No controls require attention</span>
            <span className="es-mark">✓</span>
          </div>
        )}
      </div>

      {/* Stale evidence */}
      <div style={{ marginBottom: 26 }}>
        <div className="section-title">
          <span>Stale evidence</span>
          <span className="mono">{staleEvidence.length} record{staleEvidence.length === 1 ? "" : "s"}</span>
        </div>
        {staleEvidence.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Evidence</th><th>Control</th><th>Outcome</th><th>Version</th><th>Reason</th></tr>
              </thead>
              <tbody>
                {staleEvidence.map((e) => (
                  <tr key={e.evidenceId}>
                    <td><span className="mono">{e.evidenceId}</span><br /><span className="tag">{e.evidenceType}</span></td>
                    <td><span className="mono">{e.controlId}</span></td>
                    <td><StatusChip status={e.verificationOutcome} /></td>
                    <td className="mono">{e.contractVersion}</td>
                    <td style={{ fontSize: 12, color: "var(--muted-fg)" }}>{e.invalidationReason ?? e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No evidence has been invalidated. Every proof on record still matches its contract version.</div>
        )}
      </div>

      {/* Amendment impacts */}
      <div>
        <div className="section-title">
          <span>Recent amendment impacts</span>
          <button className="btn small" onClick={() => onViewImpacts?.()}>View all</button>
        </div>
        {impacts.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Amendment</th><th>Prior → New</th><th>Affected</th><th>Stale evidence</th><th>Human decision</th><th /></tr>
              </thead>
              <tbody>
                {impacts.map((i) => (
                  <tr key={i.impactId}>
                    <td><span className="mono">{i.impactId}</span></td>
                    <td className="mono">v{i.priorVersion} → v{i.newVersion}</td>
                    <td className="mono">{i.affectedControls.length}</td>
                    <td className="mono" style={{ color: i.staleEvidence.length > 0 ? "var(--red)" : undefined }}>
                      {i.staleEvidence.length}
                    </td>
                    <td>
                      {i.humanDecision === "APPROVED" ? (
                        <span className="chip chip-verified">Approved</span>
                      ) : i.humanDecision === "REJECTED" ? (
                        <span className="chip chip-risk">Rejected</span>
                      ) : i.humanDecisionRequired ? (
                        <span className="chip chip-pending">Pending</span>
                      ) : (
                        <span className="chip chip-neutral">Not required</span>
                      )}
                    </td>
                    <td><button className="btn small" onClick={() => onViewImpacts?.()}>Inspect</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No amendment impacts recorded. Registering a second contract version produces one.</div>
        )}
      </div>
    </section>
  );
}

/** Status → chip. Red = risk-bearing, acid = verified, amber = pending human. */
export function StatusChip({ status }: { status: string }) {
  const cls =
    status === "VERIFIED" || status === "APPROVED" ? "chip chip-verified" :
    status === "STALE" || status === "REVOKED" || status === "REJECTED" || status === "INSUFFICIENT_EVIDENCE" ? "chip chip-risk" :
    status === "CHANGE_REVIEW_REQUIRED" || status === "REQUIRES_REVIEW" || status === "REQUIRES_HUMAN_REVIEW" ? "chip chip-pending" :
    status === "SUPERSEDED" ? "chip chip-solid" :
    "chip chip-neutral";
  return <span className={cls}>{status.replace(/_/g, " ")}</span>;
}
