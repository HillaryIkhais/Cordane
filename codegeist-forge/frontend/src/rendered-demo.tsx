import ReactDOM from "react-dom/client";
import { AmendmentImpactView } from "./components/AmendmentImpactView";
import type { AmendmentImpact, Control } from "./types";
import "./index.css";

/**
 * LOCAL RENDERED PREVIEW (not live Atlassian verification).
 * Fixture records are explicitly illustrative. We render the actual production
 * `AmendmentImpactView`, not reimplement its presentation.
 */

const incidentControlId = "CTRL-INCIDENT-8_2";
const unaffectedControlId = "CTRL-AUDIT-9_1";

const controls: Control[] = [
  {
    controlId: incidentControlId,
    contractId: "CONTRACT-NORTHSTAR-CLINIC",
    sourceVersion: "v2",
    sourceClause: "CLAUSE-V2-8_2",
    clauseIdentifier: "8.2",
    sourceQuote: "Notification within 24 hours.",
    obligationType: "incident_notification",
    responsibleParty: "supplier",
    requiredAction: "Notify Customer within 24 hours",
    triggerOrCondition: "Security incident discovered",
    deadline: { value: 24, unit: "hours" },
    requiredEvidence: ["incident timestamps", "notification log"],
    acceptanceCriteria: ["Notification occurs within 24 hours."],
    riskLevel: "HIGH",
    riskReason: "Sensitive data + time-sensitive response.",
    status: "CHANGE_REVIEW_REQUIRED",
    linkedJiraIssueIds: ["SEC-1"],
    amendmentImpactId: "AMEND-1",
  },
  {
    controlId: unaffectedControlId,
    contractId: "CONTRACT-NORTHSTAR-CLINIC",
    sourceVersion: "v1",
    sourceClause: "CLAUSE-V1-9_1",
    clauseIdentifier: "9.1",
    sourceQuote: "SOC 2 Type II report within 30 days.",
    obligationType: "audit",
    responsibleParty: "supplier",
    requiredAction: "Provide SOC 2 Type II report",
    deadline: { value: 30, unit: "days" },
    requiredEvidence: ["SOC 2 Type II report"],
    acceptanceCriteria: ["Current SOC 2 Type II report attached"],
    riskLevel: "LOW",
    riskReason: "Unchanged clause.",
    status: "VERIFIED",
    linkedJiraIssueIds: [],
  },
];

const impact: AmendmentImpact = {
  impactId: "AMEND-1",
  contractId: "CONTRACT-NORTHSTAR-CLINIC",
  priorVersion: "1",
  newVersion: "2",
  changedClauses: [
    {
      clauseId: "CLAUSE-V1-8_2",
      clauseIdentifier: "8.2",
      oldText: "8.2 Supplier shall notify Customer of a security incident within 48 hours.",
      newText: "8.2 Supplier shall notify Customer of a security incident within 24 hours.",
      classification: "CHANGES_DEADLINE_OR_TRIGGER",
      semanticImpact: "Incident notification deadline tightens from 48 hours to 24 hours.",
    },
  ],
  affectedControls: [incidentControlId],
  evaluatedControls: [
    { controlId: incidentControlId, reason: "Clause 8.2 changed; incident evidence rechecked." },
    { controlId: unaffectedControlId, reason: "Clause 9.1 was not changed; evidence + verdict untouched." },
  ],
  staleEvidence: ["EVID-V1-INCIDENT"],
  requiredRemediation: [incidentControlId],
  humanDecisionRequired: true,
  humanDecision: "PENDING",
  auditTimestamp: new Date().toISOString(),
};

function RenderedDemo() {
  return (
    <main className="app" style={{ maxWidth: 1180, margin: "0 auto", padding: 24 }}>
      <h1>Cordane rendered amendment impact</h1>
      <p><strong>LOCAL RENDERED TEST PREVIEW · NOT LIVE FORGE / JIRA / KVS / LLM / ROVO / MCP</strong></p>
      <p>Fixture records are explicitly illustrative; no actual contractual verification, operating effectiveness, or rendered claim about live Jira evidence.</p>
      <AmendmentImpactView impacts={[impact]} controls={controls} />
      <section className="card" style={{ marginTop: 18 }}>
        <strong>Control-design alignment is not operating effectiveness.</strong>
        <p>Actual SLA performance requires operational records; Jira DONE is not contractual verification.</p>
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById("rendered-demo-root")!).render(<RenderedDemo />);
