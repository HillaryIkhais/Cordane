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
  amendmentDecisionResolver,
  remapControlResolver,
  getAmendmentImpactResolver,
  createRemediationResolver,
  submitEvidenceResolver,
  verifyEvidenceResolver,
  approveControlVerificationResolver,
  getControlStatusResolver,
  generateAuditReceiptResolver,
  getAuditTrailResolver,
} from "./resolvers";

export {
  registerContractResolver,
  extractControlsResolver,
  reviewControlsResolver,
  compareVersionsResolver,
  amendmentDecisionResolver,
  remapControlResolver,
  getAmendmentImpactResolver,
  createRemediationResolver,
  submitEvidenceResolver,
  verifyEvidenceResolver,
  approveControlVerificationResolver,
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
  const ctx = contextOf(req);
  // createdBy is taken from authenticated server context; payload cannot spoof it.
  const { createdBy: _clientCreatedBy, ...rest } = payload;
  return registerContractResolver(rest, ctx);
});

resolver.define("extractControlsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { createdBy: _clientCreatedBy, ...rest } = payload;
  return extractControlsResolver(rest, contextOf(req));
});

resolver.define("reviewControlsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { reviewer: _r, reviewerAccountId: _ra, ...rest } = payload;
  return reviewControlsResolver(rest, contextOf(req)); // reviewer = authenticated accountId
});

resolver.define("compareVersionsResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { submittedBy: _clientSubmittedBy, actor: _a, reviewer: _r, createdBy: _c, ...rest } = payload;
  return compareVersionsResolver(rest, contextOf(req)); // actor = authenticated accountId
});

resolver.define("amendmentDecisionResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { decidedBy: _d, approvedBy: _a, reviewer: _r, humanDecisionBy: _h, ...rest } = payload;
  return amendmentDecisionResolver(rest, contextOf(req));
});

resolver.define("remapControlResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { mappedBy: _m, approvedBy: _a, reviewer: _r, ...rest } = payload; // identity server-derived
  return remapControlResolver(rest, contextOf(req));
});

resolver.define("getAmendmentImpactResolver", async (req: InvocationRequest) =>
  getAmendmentImpactResolver(payloadOf(req))
);

resolver.define("createRemediationResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { actor: _clientActor, submitter: _s, reviewer: _r, createdBy: _c, ...rest } = payload;
  return createRemediationResolver(rest, contextOf(req)); // actor = authenticated accountId
});

resolver.define("submitEvidenceResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { submitter: _clientSubmitter, ...rest } = payload; // server derives submitter
  return submitEvidenceResolver(rest, contextOf(req));
});

resolver.define("verifyEvidenceResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { reviewer: _clientReviewer, allowAutomatedHighRisk: _bypass, ...rest } = payload;
  return verifyEvidenceResolver(rest, contextOf(req)); // reviewer = authenticated accountId
});

resolver.define("approveVerificationResolver", async (req: InvocationRequest) => {
  const payload = payloadOf(req);
  const { approvedBy: _a, reviewer: _r, allowAutomatedHighRisk: _b, ...rest } = payload;
  return approveControlVerificationResolver(rest, contextOf(req)); // approval actor = authenticated accountId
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
