/**
 * Cordane — Contract Control
 * Deterministic ID generation for auditable records.
 *
 * Every generated identifier must be safe to embed in a Forge Key-Value Store
 * key. Forge rejects keys outside `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/`, so all
 * slugs are restricted to letters, digits and hyphens.
 */

/** Slug a free-text field into a key-safe token. */
export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * A stable contract identifier.
 *
 * The identifier must NOT change when a new version of the same agreement is
 * registered — amendments are versions of an existing contract, not new
 * contracts. It is therefore derived from the counterparty and the agreement
 * title, never the version.
 */
export function contractId(counterparty: string, title?: string): string {
  const party = slug(counterparty) || "unknown";
  const name = slug(title ?? "");
  return name ? `CONTRACT-${party}-${name}` : `CONTRACT-${party}`;
}

export function versionId(contractId: string, version: string, uploadedAt: string): string {
  return `VER-${contractId}-${version}-${hashString(uploadedAt).slice(0, 8)}`;
}

export function clauseId(versionId: string, clauseIdentifier?: string): string {
  const part = clauseIdentifier ? `-${clauseIdentifier.replace(/\./g, "_")}` : "";
  return `CLAUSE-${versionId}${part}`;
}

/**
 * A control identifier.
 *
 * Includes a short hash of the source clause so two controls derived from
 * different clauses cannot collide, plus the ordinal within the extraction
 * batch.
 */
export function controlId(contractId: string, sourceClause: string, index: number): string {
  const scope = contractId.replace(/^CONTRACT-/, "");
  const digest = hashString(sourceClause).slice(0, 6);
  return `CTRL-${scope}-${digest}-${index}`;
}

export function evidenceId(controlId: string, submittedAt: string): string {
  return `EVID-${controlId}-${hashString(submittedAt).slice(0, 8)}`;
}

export function amendmentId(contractId: string, priorVersion: string, newVersion: string): string {
  const scope = contractId.replace(/^CONTRACT-/, "");
  return `AMEND-${scope}-${priorVersion}-to-${newVersion}`;
}

/**
 * A decision record identifier.
 *
 * Decision records are append-only facts. The salt keeps successive decisions
 * on the same control distinct without relying on a wall-clock counter.
 */
export function decisionId(controlId?: string, salt: string = ""): string {
  const base = controlId ? `-${controlId}` : "";
  return `DEC-${base}-${hashString(`${controlId ?? ""}|${salt}`).slice(0, 10)}`;
}

export function auditId(): string {
  return `AUDIT-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Get current ISO timestamp */
export function now(): string {
  return new Date().toISOString();
}

/** Generate a deterministic ID for test purposes */
export function generateId(prefix: string, ...parts: string[]): string {
  const content = parts.join("-");
  const h = hashString(content);
  return `${prefix}-${h.slice(0, 8)}`;
}

function hashString(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(16);
}
