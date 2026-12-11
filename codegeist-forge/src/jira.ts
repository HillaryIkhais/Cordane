/**
 * Cordane — Contract Control
 * Jira service abstraction.
 *
 * Uses the current `@forge/api` `requestJira` surface (`route`-safe URLs,
 * `asApp()` authentication) to call Jira REST. Falls back to an in-memory
 * fake for unit tests so the action layer can be exercised without a Jira
 * Cloud site.
 *
 * Jira's `GET/POST /rest/api/3/search` endpoints were removed; search uses
 * `GET /rest/api/3/search/jql` with an explicit `fields` list and
 * `maxResults`. `startAt` pagination is not supported on that endpoint; this
 * app reads only the first page because duplicate checks need a bounded
 * probe, and says so.
 *
 * `@forge/api` no longer ships `api.request`. Calling it would make a
 * production installation silently receive no Jira access. Construction of
 * `ForgeJira` requires the real SDK; tests inject their own transport.
 */

export interface JiraIssue {
  key: string;
  id: string;
  summary: string;
  status: string;
  projectKey: string;
  /** Plain-text description when read back; created issues verify it. */
  description?: string;
  issueType?: string;
  labels?: string[];
}

export interface CreateIssueInput {
  projectKey: string;
  summary: string;
  description: string;
  issueType: string;
  labels: string[];
  assigneeAccountId?: string;
  customFields?: Record<string, unknown>;
}

export interface JiraService {
  searchIssues(jql: string, maxResults?: number): Promise<JiraIssue[]>;
  createIssue(input: CreateIssueInput): Promise<JiraIssue>;
  addComment(issueKeyOrId: string, comment: string): Promise<void>;
  addLink(issueKeyOrId: string, linkType: string, targetIssueKeyOrId: string): Promise<void>;
  getIssue(issueKey: string): Promise<JiraIssue | null>;
}

/* ------------------------------------------------------------------ */
/* Forge implementation                                               */
/* ------------------------------------------------------------------ */

/** Shape returned by `@forge/api`. */
interface ForgeResponse {
  ok: boolean;
  status: number;
  json(): Promise<any>;
  text(): Promise<string>;
}

interface ForgeRoute {
  /* Opaque route produced by `@forge/api` `route`. */
  value: string;
}

export type ForgeRequestJira = (
  route: ForgeRoute,
  init?: Record<string, unknown>
) => Promise<ForgeResponse>;

export type ForgeRouteBuilder = (
  strings: TemplateStringsArray,
  ...parameters: any[]
) => ForgeRoute;

function adf(text: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export class ForgeJira implements JiraService {
  private injected?: { requestJira: ForgeRequestJira; route: ForgeRouteBuilder };

  constructor(injected?: { requestJira: ForgeRequestJira; route: ForgeRouteBuilder }) {
    this.injected = injected;
  }

  /* -------------------------------------------------------------- */

  private transport(): { requestJira: ForgeRequestJira; route: ForgeRouteBuilder } {
    if (this.injected) return this.injected;

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const forgeApi = require("@forge/api");
    const requestJira: ForgeRequestJira | undefined =
      forgeApi.requestJira ??
      forgeApi.default?.requestJira ??
      forgeApi.asApp?.().requestJira;
    const route: ForgeRouteBuilder | undefined = forgeApi.route ?? forgeApi.default?.route;

    if (typeof requestJira !== "function" || typeof route !== "function") {
      throw new Error(
        "The installed @forge/api does not expose `requestJira`. Jira remediation cannot proceed; refusing to simulate it."
      );
    }

    const appRequestJira = forgeApi.asApp
      ? (r: ForgeRoute, init?: Record<string, unknown>) => forgeApi.asApp().requestJira(r, init)
      : requestJira;

    return { requestJira: appRequestJira as ForgeRequestJira, route };
  }

  /* -------------------------------------------------------------- */

  async searchIssues(jql: string, maxResults = 20): Promise<JiraIssue[]> {
    const { requestJira, route } = this.transport();
    const limit = Math.max(1, Math.min(maxResults, 50));
    const fields = "summary,status,project";
    const resp = await requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=${limit}&fields=${fields}`,
      { method: "GET", headers: { Accept: "application/json" } }
    );
    const body = await readJson(resp, `Jira search failed (status ${resp.status})`);
    const issues = ((body.issues ?? []) as any[]).slice(0, limit);
    return issues.map((i) => ({
      key: i.key,
      id: i.id,
      summary: i.fields?.summary ?? "",
      status: i.fields?.status?.name ?? "",
      projectKey: i.fields?.project?.key ?? "",
    }));
  }

  async createIssue(input: CreateIssueInput): Promise<JiraIssue> {
    const { requestJira, route } = this.transport();
    const sentLabels = input.labels.filter((l) => typeof l === "string" && l.length > 0);
    const body: any = {
      fields: {
        project: { key: input.projectKey },
        summary: input.summary,
        description: adf(input.description),
        issuetype: { name: input.issueType },
        labels: sentLabels,
      },
    };
    if (input.assigneeAccountId) body.fields.assignee = { accountId: input.assigneeAccountId };
    if (input.customFields) Object.assign(body.fields, input.customFields);

    const resp = await requestJira(route`/rest/api/3/issue`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const data = await readJson(resp, `Jira issue creation failed (status ${resp.status})`);
    if (!data.key) throw new Error("Jira issue creation returned no key; refusing to report success.");

    // READ BACK from Jira. A creation response key is not enough; verify the
    // actual issue exists and its returned contents match what was submitted.
    const readback = await this.getIssue(data.key);
    if (!readback) throw new Error(`Jira created ${data.key} but readback failed; refusing to report verified remediation.`);
    if (readback.key !== data.key) throw new Error(`Jira readback key mismatch for ${data.key}`);
    if (readback.summary !== input.summary) throw new Error(`Jira readback summary mismatch for ${data.key}`);
    if (readback.projectKey && readback.projectKey !== input.projectKey) throw new Error(`Jira readback project mismatch for ${data.key}`);
    if (readback.issueType && readback.issueType !== input.issueType) throw new Error(`Jira readback issue type mismatch for ${data.key}: ${readback.issueType}`);
    if (readback.description !== undefined) {
      const expected = normaliseSpace(input.description);
      const actual = normaliseSpace(readback.description);
      if (expected.length > 0 && !actual.includes(expected) && actual !== expected) {
        // Jira ADF may render formatting differences; require key substantive
        // content rather than pretending byte equality. We compare normalised
        // space and prefix inclusion, and reject clearly missing content.
        if (!actual.includes(expected.slice(0, Math.min(expected.length, 80)))) {
          throw new Error(`Jira readback description mismatch for ${data.key}`);
        }
      }
    }
    if (readback.labels) {
      const actual = [...readback.labels].sort();
      const expected = [...sentLabels].sort();
      for (const label of expected) {
        if (!actual.includes(label)) throw new Error(`Jira readback missing label "${label}" on ${data.key}`);
      }
    }

    return {
      key: readback.key || data.key,
      id: readback.id ?? data.id ?? "",
      summary: readback.summary,
      status: readback.status, // actual Jira status read back; not contractual verification
      projectKey: readback.projectKey || input.projectKey,
      description: readback.description,
      issueType: readback.issueType,
      labels: readback.labels,
    };
  }

  async addComment(issueKeyOrId: string, comment: string): Promise<void> {
    const { requestJira, route } = this.transport();
    const resp = await requestJira(route`/rest/api/3/issue/${issueKeyOrId}/comment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: adf(comment) }),
    });
    if (!resp.ok) {
      const text = await safeText(resp);
      throw new Error(`Jira comment on ${issueKeyOrId} failed (status ${resp.status}): ${text}`);
    }
  }

  async addLink(issueKeyOrId: string, linkType: string, targetIssueKeyOrId: string): Promise<void> {
    const { requestJira, route } = this.transport();
    const resp = await requestJira(route`/rest/api/3/issueLink`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: { name: linkType },
        inwardIssue: { key: issueKeyOrId },
        outwardIssue: { key: targetIssueKeyOrId },
      }),
    });
    if (!resp.ok) {
      const text = await safeText(resp);
      throw new Error(`Jira issueLink failed (status ${resp.status}): ${text}`);
    }
  }

  async getIssue(issueKey: string): Promise<JiraIssue | null> {
    const { requestJira, route } = this.transport();
    try {
      const resp = await requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=${"summary,status,project,description,issuetype,labels"}`,
        { method: "GET", headers: { Accept: "application/json" } }
      );
      if (!resp.ok) return null;
      const body = await readJson(resp, `Jira issue ${issueKey} read failed (status ${resp.status})`);
      return {
        key: body.key,
        id: body.id,
        summary: body.fields?.summary ?? "",
        status: body.fields?.status?.name ?? "",
        projectKey: body.fields?.project?.key ?? "",
        description: adfToPlainText(body.fields?.description).trim(),
        issueType: body.fields?.issuetype?.name ?? "",
        labels: Array.isArray(body.fields?.labels) ? body.fields.labels : [],
      };
    } catch {
      return null;
    }
  }
}

function normaliseSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function adfToPlainText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node)) return node.map(adfToPlainText).join("");
  if (Array.isArray(node.content)) {
    const inner = node.content.map(adfToPlainText).join("");
    return node.type === "paragraph" || node.type === "heading" ? `${inner}\n` : inner;
  }
  return "";
}

async function readJson(resp: ForgeResponse, errorMessage: string): Promise<any> {
  if (!resp.ok) {
    const text = await safeText(resp);
    throw new Error(`${errorMessage}${text ? `: ${text}` : ""}`);
  }
  return resp.json();
}

async function safeText(resp: ForgeResponse): Promise<string> {
  try {
    const text = await resp.text();
    return typeof text === "string" ? text.slice(0, 500) : "";
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* In-memory fake (for tests)                                         */
/* ------------------------------------------------------------------ */

export class MemoryJira implements JiraService {
  private issues = new Map<string, JiraIssue>();
  private comments = new Map<string, string[]>();
  private links = new Map<string, string[]>();
  private descriptions = new Map<string, string>();
  private counter = 0;

  /**
   * A deliberately small JQL subset: `text ~ "term"` and a bare term.
   *
   * The real implementation is the Jira service; this fake exists so the
   * action layer can be exercised without a Jira Cloud site. It matches an
   * issue when ANY quoted search term appears in its key, summary or
   * description — which mirrors the OR semantics the action layer relies on.
   */
  async searchIssues(jql: string, maxResults = 20): Promise<JiraIssue[]> {
    const terms = extractSearchTerms(jql);
    if (terms.length === 0) return [];

    const matched = Array.from(this.issues.values()).filter((issue) => {
      const haystack = `${issue.key} ${issue.summary} ${this.descriptions.get(issue.key) ?? ""}`.toLowerCase();
      return terms.some((term) => haystack.includes(term));
    });
    return matched.slice(0, maxResults);
  }

  async createIssue(input: CreateIssueInput): Promise<JiraIssue> {
    this.counter += 1;
    const key = `${input.projectKey}-${this.counter}`;
    const issue: JiraIssue = {
      key,
      id: String(this.counter),
      summary: input.summary,
      status: "To Do",
      projectKey: input.projectKey,
      description: input.description,
      issueType: input.issueType,
      labels: [...input.labels],
    };
    this.issues.set(key, issue);
    this.descriptions.set(key, input.description);
    if (input.assigneeAccountId) {
      // no-op in fake
    }
    return issue;
  }

  async addComment(issueKeyOrId: string, comment: string): Promise<void> {
    const arr = this.comments.get(issueKeyOrId) ?? [];
    arr.push(comment);
    this.comments.set(issueKeyOrId, arr);
  }

  async addLink(issueKeyOrId: string, linkType: string, targetIssueKeyOrId: string): Promise<void> {
    const arr = this.links.get(issueKeyOrId) ?? [];
    arr.push(`${linkType}->${targetIssueKeyOrId}`);
    this.links.set(issueKeyOrId, arr);
  }

  async getIssue(issueKey: string): Promise<JiraIssue | null> {
    return this.issues.get(issueKey) ?? null;
  }

  /* test helpers */
  getAllIssues(): JiraIssue[] {
    return Array.from(this.issues.values());
  }
  getComments(issueKey: string): string[] {
    return this.comments.get(issueKey) ?? [];
  }
  clear(): void {
    this.issues.clear();
    this.comments.clear();
    this.links.clear();
    this.descriptions.clear();
    this.counter = 0;
  }
}

/**
 * Extract the searchable terms from the small JQL subset the action layer
 * uses: `text ~ "term"` occurrences, or a bare term.
 */
export function extractSearchTerms(jql: string): string[] {
  const quoted = [...jql.matchAll(/~"([^"]+)"/g)].map((m) => m[1].trim().toLowerCase());
  if (quoted.length > 0) return quoted.filter((t) => t.length > 0);
  const bare = jql.replace(/[()]/g, " ").replace(/\b(text|OR|AND|~)\b/gi, " ").trim().toLowerCase();
  return bare.length > 0 ? [bare] : [];
}
