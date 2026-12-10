/**
 * Cordane — Contract Control
 * Forge entry point.
 *
 * Two caller populations share one backend:
 *
 *   - Custom UI modules invoke named operations through `@forge/bridge`
 *     `invoke()`. Those land here, in a `@forge/resolver` registration, which
 *     forwards `payload` to the shared action layer in `./resolvers`.
 *   - Rovo `modules.action` entries point at plain FaaS exports in
 *     `./resolvers`, which call the SAME shared action layer.
 *
 * Nothing tenant-bearing lives at module scope. Context injection (the
 * authenticated account, the issue the panel is on) is per invocation.
 */

import Resolver from "@forge/resolver";

import {
  registerContractResolver,
  extractControlsResolver,
  reviewControlsResolver,
  compareVersionsResolver,
  getAmendmentImpactResolver,
  createRemediationResolver,
  submitEvidenceResolver,
  verifyEvidenceResolver,
  getControlStatusResolver,
  generateAuditReceiptResolver,
  getAuditTrailResolver,
} from "./resolvers";

export {
  registerContractResolver,
  extractControlsResolver,
  reviewControlsResolver,
  compareVersionsResolver,
  getAmendmentImpactResolver,
  createRemediationResolver,
  submitEvidenceResolver,
  verifyEvidenceResolver,
  getControlStatusResolver,
  generateAuditReceiptResolver,
  getAuditTrailResolver,
  resolvers,
} from "./resolvers";

export * from "./actions";

/* ------------------------------------------------------------------ */
/* Custom UI resolver registration                                     */
/* ------------------------------------------------------------------ */

interface InvocationRequest {
  payload?: Record<string, any>;
  context?: Record<string, any>;
}

function payloadOf(req: InvocationRequest | undefined): Record<string, any> {
  return (req && req.payload) || {};
}

function contextOf(req: InvocationRequest | undefined): Record<string, any> {
  return (req && req.context) || {};
}

/** The authenticated account making this invocation, when Forge supplies it. */
function accountId(req: InvocationRequest | undefined): string | undefined {
  const ctx = contextOf(req);
  const principal = (ctx.principal as { accountId?: string } | undefined) ?? {};
  const id =
    ctx.accountId ??
    principal.accountId ??
    ctx.actorAccountId ??
    undefined;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

const resolver = new Resolver();

resolver.define("registerContractResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return registerContractResolver({
    ...payload,
    createdBy: payload.createdBy ?? accountId(req) ?? payload.actor ?? "system",
  });
});

resolver.define("extractControlsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return extractControlsResolver({
    ...payload,
    createdBy: payload.createdBy ?? payload.actor ?? accountId(req) ?? "system",
  });
});

resolver.define("reviewControlsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return reviewControlsResolver({
    ...payload,
    reviewer: payload.reviewer ?? payload.reviewerAccountId ?? accountId(req),
    reviewerAccountId:
      payload.reviewerAccountId ?? payload.reviewer ?? accountId(req),
  });
});

resolver.define("compareVersionsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return compareVersionsResolver({
    ...payload,
    submittedBy: payload.submittedBy ?? accountId(req) ?? "system",
  });
});

resolver.define("getAmendmentImpactResolver", async (req: InvocationRequest) =>
  getAmendmentImpactResolver(payloadOf(req))
);

resolver.define("createRemediationResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return createRemediationResolver({
    ...payload,
    actor: payload.actor ?? accountId(req) ?? "system",
  });
});

resolver.define("submitEvidenceResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return submitEvidenceResolver({
    ...payload,
    submitter: payload.submitter ?? accountId(req) ?? payload.actor ?? "system",
  });
});

resolver.define("verifyEvidenceResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  return verifyEvidenceResolver({
    ...payload,
    reviewer: payload.reviewer ?? accountId(req) ?? "system",
  });
});

resolver.define("getControlStatusResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const ctx = contextOf(req);
  const issueKey =
    payload.issueKey ??
    payload.context?.issueKey ??
    ctx.issueKey ??
    ctx.issue?.key ??
    undefined;
  return getControlStatusResolver({
    ...payload,
    ...(issueKey ? { issueKey } : {}),
  });
});

resolver.define("generateAuditReceiptResolver", async (req: InvocationRequest) =>
  generateAuditReceiptResolver(payloadOf(req))
);

resolver.define("getAuditTrailResolver", async (req: InvocationRequest) =>
  getAuditTrailResolver(payloadOf(req))
);

export const handler = resolver.getDefinitions();
