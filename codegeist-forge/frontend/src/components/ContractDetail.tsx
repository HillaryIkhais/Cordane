import { useState } from "react";
import type { Control, ContractSummary } from "../types";

interface Props {
  contracts: ContractSummary[];
  controls: Control[];
}

export function ContractDetail({ contracts, controls }: Props) {
  const [selectedContractId, setSelectedContractId] = useState<string | null>(null);

  const activeId = selectedContractId ?? contracts[0]?.contractId ?? null;
  const active = contracts.find((c) => c.contractId === activeId) ?? null;
  const contractControls = active
    ? controls.filter((c) => c.contractId === active.contractId)
    : [];

  if (contracts.length === 0) {
    return (
      <div className="section">
        <div className="section-title">Contracts</div>
        <div className="empty">
          No contracts are registered yet. Register a signed agreement through the
          Cordane action layer to see its controls here.
        </div>
      </div>
    );
  }

  return (
    <div className="section">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div className="section-title">Contracts</div>
        {contracts.length > 1 && (
          <select
            className="input"
            value={activeId ?? ""}
            onChange={(e) => setSelectedContractId(e.target.value)}
          >
            {contracts.map((c) => (
              <option key={c.contractId} value={c.contractId}>
                {c.title} — {c.counterparty}
              </option>
            ))}
          </select>
        )}
      </div>

      {active && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">{active.title}</div>
              <div className="card-sub">
                {active.counterparty} &middot; v{active.currentVersion} &middot;{" "}
                <span className="mono">{active.contractId}</span>
              </div>
            </div>
            <span className="badge badge-active">{active.reviewState}</span>
          </div>

          <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>
            Controls extracted from this contract. Select a control in the Control
            Room to see its source clause, owner, Jira work, evidence and status.
          </div>

          <table>
            <thead>
              <tr>
                <th>Control</th>
                <th>Clause</th>
                <th>Obligation</th>
                <th>Owner</th>
                <th>Status</th>
                <th>Jira</th>
              </tr>
            </thead>
            <tbody>
              {contractControls.map((c) => (
                <tr key={c.controlId}>
                  <td>
                    <span className="mono">{c.controlId}</span>
                  </td>
                  <td>
                    <span className="mono tag">{c.clauseIdentifier ?? c.sourceClause}</span>
                  </td>
                  <td style={{ fontSize: 12 }}>{c.requiredAction}</td>
                  <td>{c.internalOwner || "—"}</td>
                  <td>
                    <span className={`badge ${c.status === "VERIFIED" ? "badge-verified" : c.status === "STALE" ? "badge-stale" : "badge-active"}`}>
                      {c.status}
                    </span>
                  </td>
                  <td>{c.linkedJiraIssueIds.join(", ") || "—"}</td>
                </tr>
              ))}
              {contractControls.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty" style={{ padding: 12, textAlign: "left" }}>
                    No controls have been compiled for this contract yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
