/**
 * Cordane — Contract Control
 * Frontend API layer.
 *
 * Wraps `@forge/bridge` `invoke` so every UI call goes through the same
 * shared action layer on the backend.
 *
 * Two test hooks exist for local verification only. They are checked before
 * anything else; outside them, a missing Forge bridge is a clear error, never
 * fabricated data.
 */

import { invoke as forgeInvoke } from "@forge/bridge";

export interface BridgeInvoke {
  (name: string, payload?: any): Promise<any>;
}

/**
 * Create an invoke function. In Forge it calls the backend resolver; in a
 * plain Vite preview it delegates to a test implementation provided via
 * `window.__CORDANE_TEST_IMPL__`.
 */
export function makeInvoke(): BridgeInvoke {
  return async (name: string, payload?: any) => {
    if (typeof window !== "undefined") {
      const impl = (window as any).__CORDANE_TEST_IMPL__;
      if (impl && typeof impl[name] === "function") {
        return impl[name](payload ?? {});
      }
    }
    const bridge = (globalThis as any).__bridge;
    if (!bridge?.callBridge) {
      throw new Error(
        `Forge bridge unavailable. Cannot invoke "${name}". Run inside Atlassian Forge or provide a test implementation.`
      );
    }
    return forgeInvoke(name, payload ?? {});
  };
}

export const invokeFn = makeInvoke();

/* Operation names registered in src/index.ts on the backend. */
export const ACTIONS = {
  REGISTER_CONTRACT: "registerContractResolver",
  EXTRACT_CONTROLS: "extractControlsResolver",
  REVIEW_CONTROLS: "reviewControlsResolver",
  COMPARE_VERSIONS: "compareVersionsResolver",
  GET_AMENDMENT_IMPACT: "getAmendmentImpactResolver",
  CREATE_REMEDIATION: "createRemediationResolver",
  SUBMIT_EVIDENCE: "submitEvidenceResolver",
  VERIFY_EVIDENCE: "verifyEvidenceResolver",
  APPROVE_VERIFICATION: "approveVerificationResolver",
  AMENDMENT_DECISION: "amendmentDecisionResolver",
  REMAP_CONTROL: "remapControlResolver",
  GET_CONTROL_STATUS: "getControlStatusResolver",
  GENERATE_AUDIT_RECEIPT: "generateAuditReceiptResolver",
} as const;
