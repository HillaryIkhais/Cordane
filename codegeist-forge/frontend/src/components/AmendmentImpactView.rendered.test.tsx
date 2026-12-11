// @vitest-environment jsdom

import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AmendmentImpactView } from "./AmendmentImpactView";
import type { AmendmentImpact, Control } from "../types";

afterEach(cleanup);

const affectedId = "CTRL-INCIDENT-8_2";
const unaffectedId = "CTRL-AUDIT-9_1";

function control(overrides: Partial<Control>): Control {
  return {
    controlId: affectedId,
    contractId: "CONTRACT-NORTHSTAR-CLINIC",
    sourceVersion: "v2",
    sourceClause: "CLAUSE-V2-8_2",
    clauseIdentifier: "8.2",
    sourceQuote: "Notification within 24 hours.",
    obligationType: "incident_notification",
    responsibleParty: "supplier",
    requiredAction: "Notify Customer within 24 hours",
    requiredEvidence: ["notification log"],
    acceptanceCriteria: ["Notification occurs within 24 hours."],
    riskLevel: "HIGH",
    riskReason: "Sensitive data.",
    status: "CHANGE_REVIEW_REQUIRED",
    linkedJiraIssueIds: [],
    ...overrides,
  };
}

const controls: Control[] = [
  control({}),
  control({
    controlId: unaffectedId,
    clauseIdentifier: "9.1",
    sourceClause: "CLAUSE-V1-9_1",
    sourceVersion: "v1",
    sourceQuote: "Current SOC 2 Type II report.",
    requiredAction: "Provide SOC 2 report",
    acceptanceCriteria: ["Current SOC 2 Type II report attached"],
    status: "VERIFIED",
    riskLevel: "LOW",
  }),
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
      semanticImpact: "Notification deadline tightens.",
    },
  ],
  affectedControls: [affectedId],
  evaluatedControls: [
    { controlId: affectedId, reason: "Clause 8.2 changed; incident evidence rechecked." },
    { controlId: unaffectedId, reason: "Clause 9.1 was not changed; SOC 2 evidence remains valid." },
  ],
  staleEvidence: ["EVID-V1-INCIDENT"],
  requiredRemediation: [affectedId],
  humanDecisionRequired: true,
  humanDecision: "PENDING",
  auditTimestamp: new Date().toISOString(),
};

describe("rendered amendment impact", () => {
  test("shows actual before/after + affected + unaffected + remediation + human decision", () => {
    render(<AmendmentImpactView impacts={[impact]} controls={controls} />);

    expect(screen.getByText(/Amendment Impact/i)).toBeTruthy();
    expect(screen.getAllByText(/8\.2/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/48 hours/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/24 hours/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/CHANGES_DEADLINE_OR_TRIGGER/i)).toBeTruthy();
    expect(screen.getByText(/Notify Customer within 24 hours/i)).toBeTruthy();
    expect(screen.getByText(/Affected Controls/i)).toBeTruthy();
    expect(screen.getByText(/Evaluated and Left Intact/i)).toBeTruthy();
    expect(screen.getAllByText(/Clause 9\.1 was not changed/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/SOC 2 evidence remains valid/i)).toBeTruthy();
    expect(screen.getAllByText(/Remediation Required/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Human decision required/i)).toBeTruthy();
    expect(screen.getByText(/EVID-V1-INCIDENT/i)).toBeTruthy();
  });

  test("affected + unaffected sets are correctly rendered", () => {
    render(<AmendmentImpactView impacts={[impact]} controls={controls} />);
    const affectedHeading = screen.getByText(/Affected Controls/i);
    expect(affectedHeading).toBeTruthy();
    expect(screen.queryByText(/SOC 2 Type II report attached/i)).toBeNull();
  });
});
