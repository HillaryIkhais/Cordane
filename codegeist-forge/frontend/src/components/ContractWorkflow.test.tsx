import { describe, expect, test, vi } from "vitest";

// The component imports @forge/bridge at module scope; mock it. We test pure
// checkpoint resume logic without rendering or claiming live Forge operation.
vi.mock("@forge/bridge", () => ({ invoke: vi.fn(async () => ({})) }));

import { shouldStartNewSampleRun } from "./ContractWorkflow";

function checkpoint(overrides: Record<string, unknown> = {}) {
  return {
    runId: "sample-run",
    title: "Clinic Data Services Agreement — Sample",
    contractId: "CONTRACT-X",
    v1id: "V1",
    incidentControlId: "CTRL-8_2",
    unaffectedControlId: "CTRL-9_1",
    incidentEvidenceId: "EVID-V1-INCIDENT",
    unaffectedEvidenceId: "EVID-V1-SOC2",
    incidentVerified: true,
    unaffectedVerified: true,
    amendmentRegistered: false,
    amendmentDecisionRecorded: false,
    jiraRemediationCompleted: false,
    postEvidenceVerified: false,
    ...overrides,
  } as any;
}

describe("guided sample checkpoint lifecycle", () => {
  test("no checkpoint starts; incomplete runs always resume; only receipt completes", () => {
    expect(shouldStartNewSampleRun(null)).toBe(true);
    expect(shouldStartNewSampleRun(checkpoint())).toBe(false);
    expect(shouldStartNewSampleRun(checkpoint({ receipt: {} }))).toBe(true);
  });

  test("V1 verified + V2 registered + approval pending resumes same run", () => {
    let cp = checkpoint(); // baseline V1
    expect(shouldStartNewSampleRun(cp)).toBe(false);

    cp = checkpoint({ ...cp, amendmentRegistered: true, v2id: "V2", priorVersionId: "V1", impact: { impactId: "AMEND-1", humanDecisionRequired: true, humanDecision: "PENDING" } });
    expect(shouldStartNewSampleRun(cp)).toBe(false); // NOT reset
    expect(cp.contractId).toBe("CONTRACT-X");

    cp = checkpoint({ ...cp, amendmentRegistered: true, amendmentDecisionRecorded: true, impact: { humanDecisionRequired: true, humanDecision: "APPROVED" } });
    expect(shouldStartNewSampleRun(cp)).toBe(false);
  });

  test("Jira failure / Jira not requested / Jira completed resume independently", () => {
    const amendment = checkpoint({ amendmentRegistered: true, amendmentDecisionRecorded: true, v2id: "V2" });
    expect(shouldStartNewSampleRun(amendment)).toBe(false); // no Jira project; later can add
    const jiraFailed = checkpoint({ ...amendment, jiraRemediationCompleted: false }); // create failed; retry only Jira
    expect(shouldStartNewSampleRun(jiraFailed)).toBe(false);
    const jiraCompleted = checkpoint({ ...amendment, jiraRemediationCompleted: true, jiraIssueKey: "SEC-1" });
    expect(shouldStartNewSampleRun(jiraCompleted)).toBe(false); // no duplicate
  });

  test("V2 evidence pending / verified / receipt transitions resume, receipt completes", () => {
    let cp = checkpoint({ amendmentRegistered: true, amendmentDecisionRecorded: true, jiraRemediationCompleted: true });
    expect(shouldStartNewSampleRun(cp)).toBe(false);

    cp = checkpoint({ ...cp, postEvidenceId: "EVID-V2-INCIDENT" });
    expect(shouldStartNewSampleRun(cp)).toBe(false); // human review paused on same V2 evidence

    cp = checkpoint({ ...cp, postEvidenceVerified: true });
    expect(shouldStartNewSampleRun(cp)).toBe(false); // receipt checkpoint pending

    cp = checkpoint({ ...cp, receipt: { receiptMode: "CURRENT_COMPLIANCE", currentCompliance: true } });
    expect(shouldStartNewSampleRun(cp)).toBe(true); // explicit completed run
  });
});
