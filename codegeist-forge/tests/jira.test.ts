/**
 * Cordane — Contract Control
 * Jira transport tests.
 *
 * These verify that `ForgeJira` calls the CURRENT Jira REST API on the real
 * `@forge/api` transport, fails truthfully on errors, and never silently
 * degrades to in-memory state. The transport is injected; no Jira Cloud site
 * is contacted.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { route } from "@forge/api";
import { ForgeJira } from "../src/jira";

interface RecordedCall {
  route: string;
  init?: Record<string, unknown>;
}

function recordingTransport(
  respond: (call: RecordedCall) => {
    ok?: boolean;
    status?: number;
    json?: any;
    text?: string;
  } = () => ({ json: {} })
) {
  const calls: RecordedCall[] = [];
  const requestJira = async (r: { value: string }, init?: Record<string, unknown>) => {
    const call: RecordedCall = { route: r.value, init };
    calls.push(call);
    const result = respond(call);
    return {
      ok: result.ok ?? true,
      status: result.status ?? 200,
      json: async () => result.json ?? {},
      text: async () => result.text ?? "",
    };
  };
  return { calls, requestJira };
}

const routeBuilder = route as unknown as (
  strings: TemplateStringsArray,
  ...parameters: any[]
) => { value: string };

describe("ForgeJira (real @forge/api transport, injected)", () => {
  test("searchIssues uses /rest/api/3/search/jql with explicit fields, no startAt", async () => {
    const { calls, requestJira } = recordingTransport(() => ({
      json: { issues: [{ key: "P-1", id: "1", fields: { summary: "s", status: { name: "Done" }, project: { key: "P" } } }] },
    }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    const issues = await jira.searchIssues('project = P', 5);

    assert.equal(issues.length, 1);
    assert.equal(issues[0].key, "P-1");
    assert.equal(issues[0].status, "Done");
    assert.equal(issues[0].projectKey, "P");

    const call = calls[0];
    assert.ok(call.route.startsWith("/rest/api/3/search/jql?"), call.route);
    assert.ok(!call.route.includes("/rest/api/3/search?"), call.route);
    assert.ok(!call.route.includes("startAt"), call.route);
    assert.ok(call.route.includes("maxResults=5"), call.route);
    assert.ok(call.route.includes("fields="), call.route);
    assert.ok(call.route.includes("jql=" + encodeURIComponent("project = P")), call.route);
    assert.equal(call.init?.method, "GET");
  });

  test("searchIssues clamps maxResults and slices results", async () => {
    const { calls, requestJira } = recordingTransport(() => ({
      json: { issues: Array.from({ length: 100 }, (_, i) => ({ key: `P-${i}`, id: String(i) })) },
    }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    const issues = await jira.searchIssues("x", 10_000);
    assert.ok(calls[0].route.includes("maxResults=50"), calls[0].route);
    assert.ok(issues.length <= 50);
  });

  test("searchIssues fails truthfully on a failed response", async () => {
    const { requestJira } = recordingTransport(() => ({ ok: false, status: 410, text: "removed" }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await assert.rejects(() => jira.searchIssues("x"), /410.*removed/);
  });

  test("createIssue POSTs to /rest/api/3/issue with ADF, project, issuetype, labels; reads back actual contents", async () => {
    const calls: RecordedCall[] = [];
    const requestJira = async (r: { value: string }, init?: Record<string, unknown>) => {
      const call: RecordedCall = { route: r.value, init };
      calls.push(call);
      const method = String(init?.method ?? "GET");
      if (method === "POST") {
        return { ok: true, status: 201, json: async () => ({ key: "P-9", id: "99" }), text: async () => "" };
      }
      // READBACK
      return {
        ok: true, status: 200, text: async () => "",
        json: async () => ({
          key: "P-9", id: "99",
          fields: {
            summary: "Fix it", status: { name: "To Do" }, project: { key: "P" }, issuetype: { name: "Task" },
            labels: ["a", "b"], description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "the obligation" }] }] },
          },
        }),
      };
    };
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    const issue = await jira.createIssue({
      projectKey: "P",
      summary: "Fix it",
      description: "the obligation",
      issueType: "Task",
      labels: ["a", "", "b"],
      assigneeAccountId: "user-1",
    });

    assert.equal(issue.key, "P-9");
    assert.equal(issue.id, "99");
    assert.equal(issue.summary, "Fix it");
    assert.equal(issue.status, "To Do"); // actual readback, not contractual verification
    assert.equal(issue.description, "the obligation");
    assert.deepEqual(issue.labels, ["a", "b"]);

    const call = calls[0];
    assert.equal(call.route, "/rest/api/3/issue");
    assert.equal(call.init?.method, "POST");
    const body = JSON.parse(String(call.init?.body));
    assert.deepEqual(body.fields.project, { key: "P" });
    assert.equal(body.fields.summary, "Fix it");
    assert.equal(body.fields.issuetype.name, "Task");
    assert.deepEqual(body.fields.labels, ["a", "b"]);
    assert.deepEqual(body.fields.assignee, { accountId: "user-1" });
    assert.equal(body.fields.description.type, "doc");
    assert.equal(body.fields.description.content[0].content[0].text, "the obligation");

    const readbackCall = calls.find((c) => c.init?.method === "GET" && c.route.startsWith("/rest/api/3/issue/P-9"));
    assert.ok(readbackCall, "created issue was read back from Jira");
  });

  test("createIssue rejects partial / truncated description readback, not first-80 prefix", async () => {
    let created = false;
    const fullDescription = `Cordane control: CTRL-1\nContract: X\nRequirement: full\nAcceptance criteria: one; two; three; four; five; six; seven; eight; nine; ten.\nEvidence required: proof.\nRisk: HIGH`;
    const requestJira = async (_r: { value: string }, init?: Record<string, unknown>) => {
      if (String(init?.method ?? "GET") === "POST") {
        created = true;
        return { ok: true, status: 201, json: async () => ({ key: "P-9", id: "99" }), text: async () => "" };
      }
      // First 80 chars match, later acceptance criteria were truncated.
      const truncated = fullDescription.slice(0, 80);
      return { ok: true, status: 200, json: async () => ({ key: "P-9", id: "99", fields: { summary: "s", project: { key: "P" }, issuetype: { name: "Task" }, labels: [], description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: truncated }] }] } } }), text: async () => "" };
    };
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    // Need sent summary match readback summary. Send matching.
    await assert.rejects(() => jira.createIssue({ projectKey: "P", summary: "s", description: fullDescription, issueType: "Task", labels: [] }), /readback description mismatch/i);
    assert.equal(created, true);
  });

  test("createIssue refuses to report success when readback contents mismatch", async () => {
    let created = false;
    const requestJira = async (_r: { value: string }, init?: Record<string, unknown>) => {
      if (String(init?.method ?? "GET") === "POST") {
        created = true;
        return { ok: true, status: 201, json: async () => ({ key: "P-9", id: "99" }), text: async () => "" };
      }
      return { ok: true, status: 200, json: async () => ({ key: "P-9", id: "99", fields: { summary: "WRONG", project: { key: "P" }, issuetype: { name: "Task" }, labels: [], description: { type: "doc", version: 1, content: [] } } }), text: async () => "" };
    };
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await assert.rejects(() => jira.createIssue({ projectKey: "P", summary: "Fix it", description: "d", issueType: "Task", labels: [] }), /readback summary mismatch/i);
    assert.equal(created, true);
  });

  test("createIssue refuses to report success without a key", async () => {
    const { requestJira } = recordingTransport(() => ({ json: {} }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await assert.rejects(
      () =>
        jira.createIssue({ projectKey: "P", summary: "s", description: "d", issueType: "Task", labels: [] }),
      /no key/
    );
  });

  test("createIssue fails truthfully on error status", async () => {
    const { requestJira } = recordingTransport(() => ({ ok: false, status: 403, text: "no" }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await assert.rejects(
      () => jira.createIssue({ projectKey: "P", summary: "s", description: "d", issueType: "Task", labels: [] }),
      /403/
    );
  });

  test("addComment POSTs ADF comment to the issue comment endpoint", async () => {
    const { calls, requestJira } = recordingTransport();
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await jira.addComment("P-1", "hello");
    const call = calls[0];
    assert.equal(call.route, "/rest/api/3/issue/P-1/comment");
    assert.equal(call.init?.method, "POST");
    const body = JSON.parse(String(call.init?.body));
    assert.equal(body.body.type, "doc");
    assert.equal(body.body.content[0].content[0].text, "hello");
  });

  test("addComment fails truthfully on error", async () => {
    const { requestJira } = recordingTransport(() => ({ ok: false, status: 500, text: "boom" }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await assert.rejects(() => jira.addComment("P-1", "x"), /500/);
  });

  test("addLink POSTs to issueLink", async () => {
    const { calls, requestJira } = recordingTransport();
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    await jira.addLink("P-1", "Relates", "P-2");
    const call = calls[0];
    assert.equal(call.route, "/rest/api/3/issueLink");
    const body = JSON.parse(String(call.init?.body));
    assert.equal(body.type.name, "Relates");
    assert.deepEqual(body.inwardIssue, { key: "P-1" });
    assert.deepEqual(body.outwardIssue, { key: "P-2" });
  });

  test("getIssue reads fields=summary,status,project; null on error", async () => {
    const { calls, requestJira } = recordingTransport(() => ({
      json: { key: "P-1", id: "1", fields: { summary: "s", status: { name: "Done" }, project: { key: "P" } } },
    }));
    const jira = new ForgeJira({ requestJira, route: routeBuilder });
    const issue = await jira.getIssue("P-1");
    assert.equal(issue?.key, "P-1");
    assert.equal(issue?.status, "Done");
    assert.ok(calls[0].route.startsWith("/rest/api/3/issue/P-1?"), calls[0].route);
    assert.ok(calls[0].route.includes("fields="), calls[0].route);

    const failing = recordingTransport(() => ({ ok: false, status: 404 }));
    const jira2 = new ForgeJira({ requestJira: failing.requestJira, route: routeBuilder });
    assert.equal(await jira2.getIssue("P-1"), null);
  });
});
