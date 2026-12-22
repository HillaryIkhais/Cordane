import { useState } from "react";
import type { Control, ContractSummary } from "../types";
import { StatusChip } from "./ControlRoom";

interface Props {
  contracts: ContractSummary[];
  controls: Control[];
}

/**
 * Contracts — light workspace.
 *
 * Contract identity first (who, what version, what state), then the
 * obligation explorer: structured rows with clause reference, obligation,
 * owner, risk and status. Rows expand in place to reveal the source clause,
 * trigger, deadline, acceptance criteria and required evidence — no hunting.
 */
export function ContractDetail({ contracts, controls }: Props) {
  const [selectedContractId, setSelectedContractId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const activeId = selectedContractId ?? contracts[0]?.contractId ?? null;
  const active = contracts.find((c) => c.contractId === activeId) ?? null;
  const contractControls = active
    ? controls.filter((c) => c.contractId === active.contractId)
    : [];

  if (contracts.length === 0) {
    return (
      <section className="section">
        <div className="section-title">Contracts</div>
        <div className="empty">
          No contracts are registered yet. Register a signed agreement through the
          Cordane action layer to see its controls here.
        </div>
      </section>
    );
  }

  return (
    <section className="section">
      <div className="section-title">
        <span>Contracts</span>
        {contracts.length > 1 && (
          <select
            className="input"
            style={{ width: "auto", minWidth: 280, fontSize: 12 }}
            value={activeId ?? ""}
            onChange={(e) => { setSelectedContractId(e.target.value); setExpandedId(null); }}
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
        <>
          {/* Contract identity — editorial, not a card soup */}
          <div className="panel" style={{ marginBottom: 18 }}>
            <div className="identity">
              <div style={{ minWidth: 0 }}>
                <div className="eyebrow" style={{ marginBottom: 8 }}>Contract · current version</div>
                <h2 className="h1">{active.title}</h2>
                <div className="identity-meta">
                  <span className="id-strong">{active.counterparty}</span>
                  <span>VERSION {active.currentVersion}</span>
                  <span>{contractControls.length} CONTROL{contractControls.length === 1 ? "" : "S"}</span>
                  <span style={{ wordBreak: "break-all" }}>{active.contractId}</span>
                  <span>UPDATED {active.updatedAt.slice(0, 10)}</span>
                </div>
              </div>
              <span className="chip chip-neutral">{active.reviewState.replace(/_/g, " ")}</span>
            </div>
          </div>

          {/* Obligation explorer */}
          <div className="section-title">
            <span>Obligation explorer</span>
            <span className="st-count mono">{contractControls.length} compiled</span>
          </div>

          {contractControls.length > 0 ? (
            <div className="table-wrap" style={{ border: "1px solid var(--line)" }}>
              <div className="oblig-head">
                <span>Clause</span>
                <span>Obligation</span>
                <span className="oh-risk">Risk</span>
                <span className="oh-status">Status</span>
                <span />
              </div>
              {contractControls.map((c) => {
                const open = expandedId === c.controlId;
                return (
                  <div key={c.controlId}>
                    <button
                      type="button"
                      className={`oblig-row${open ? " open" : ""}`}
                      onClick={() => setExpandedId(open ? null : c.controlId)}
                      aria-expanded={open}
                    >
                      <span className="oblig-clause">{c.clauseIdentifier ?? c.sourceClause}</span>
                      <span>
                        <span className="oblig-action">{c.requiredAction}</span>
                        <span className="oblig-meta">
                          <span>{c.controlId}</span>
                          <span>OWNER {c.internalOwner ?? "—"}</span>
                          <span>
                            {c.deadline
                              ? `DEADLINE ${c.deadline.value} ${c.deadline.unit}${c.deadline.recurring ? " RECURRING" : ""}`
                              : "NO DEADLINE"}
                          </span>
                          <span>
                            {c.linkedJiraIssueIds.length > 0
                              ? `JIRA ${c.linkedJiraIssueIds.join(", ")}`
                              : "NO LINKED JIRA"}
                          </span>
                        </span>
                      </span>
                      <span className={`oblig-risk mono ${`risk-${c.riskLevel}`}`} style={{ fontSize: 12, fontWeight: 600 }}>
                        {c.riskLevel}
                      </span>
                      <span className="oblig-status"><StatusChip status={c.status} /></span>
                      <span className="oblig-chev" aria-hidden="true">▸</span>
                    </button>

                    {open && (
                      <div className="oblig-detail">
                        <div className="oblig-detail-grid">
                          <div style={{ gridColumn: "1 / -1" }}>
                            <div className="eyebrow" style={{ marginBottom: 8 }}>Source clause · verbatim</div>
                            <blockquote className="quote">“{c.sourceQuote}”</blockquote>
                          </div>
                          <dl className="def def-grid" style={{ gridColumn: "1 / -1", display: "grid" }}>
                            <div>
                              <dt>Trigger / condition</dt>
                              <dd>{c.triggerOrCondition || "—"}</dd>
                            </div>
                            <div>
                              <dt>Deadline</dt>
                              <dd className="mono-val">
                                {c.deadline
                                  ? `${c.deadline.value} ${c.deadline.unit}${c.deadline.recurring ? " (recurring)" : ""}`
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Responsible party</dt>
                              <dd>{c.responsibleParty}</dd>
                            </div>
                            <div>
                              <dt>Obligation type</dt>
                              <dd className="mono-val">{c.obligationType}</dd>
                            </div>
                            <div>
                              <dt>Risk</dt>
                              <dd>
                                <span className={`mono risk-${c.riskLevel}`} style={{ fontWeight: 700 }}>{c.riskLevel}</span>
                                <div style={{ fontSize: 12, color: "var(--muted-fg)", marginTop: 3 }}>{c.riskReason}</div>
                              </dd>
                            </div>
                            <div>
                              <dt>Linked Jira work</dt>
                              <dd className="mono-val">
                                {c.linkedJiraIssueIds.length > 0 ? c.linkedJiraIssueIds.join(", ") : "—"}
                              </dd>
                            </div>
                          </dl>
                          <div>
                            <div className="eyebrow" style={{ marginBottom: 8 }}>Acceptance criteria</div>
                            <ol className="crit-list">
                              {c.acceptanceCriteria.map((a, i) => <li key={i}>{a}</li>)}
                            </ol>
                          </div>
                          <div>
                            <div className="eyebrow" style={{ marginBottom: 8 }}>Required evidence</div>
                            <ol className="crit-list">
                              {c.requiredEvidence.map((a, i) => <li key={i}>{a}</li>)}
                            </ol>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              No controls have been compiled for this contract yet. Compile contractual
              controls in step 2 of the workflow above.
            </div>
          )}
        </>
      )}
    </section>
  );
}
