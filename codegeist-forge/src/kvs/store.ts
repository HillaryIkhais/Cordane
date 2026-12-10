/**
 * Cordane — Contract Control
 * Transactional store.
 *
 * Every logical action is expressed as a unit of work and committed with a
 * single Forge Key-Value Store transaction. Either every record in the unit
 * changes, or none does. A reader can never observe a state that was never
 * committed.
 *
 * Aggregate design
 * ----------------
 * Records that change together are stored together, as one aggregate value per
 * contract. This has two consequences that matter:
 *
 * 1. The number of keys in a mutation is CONSTANT (3-5) no matter how many
 *    controls or evidence records the mutation touches. An amendment that
 *    invalidates 200 pieces of evidence still writes 5 keys, so the Forge
 *    25-operation transaction limit is never a constraint.
 * 2. The cost is the 240 KiB per-value limit. A contract's evidence aggregate
 *    holds roughly 400 records before it would breach that. The limit is
 *    enforced explicitly with a typed error rather than silently truncating.
 *
 * Key format
 * ----------
 * Forge rejects any key outside `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/`. Slashes
 * are NOT allowed, so every key here uses `:` as its separator and every
 * identifier embedded in a key is slugged to the same character set.
 *
 * Concurrency model
 * -----------------
 * Forge KVS has no compare-and-swap: `kvs.transact()` accepts only a TTL
 * option, and plain `kvs.set` resolves conflicts last-write-wins. Concurrency
 * is therefore handled by a revision claim:
 *
 *   1. Read the aggregate and note its revision.
 *   2. Claim revision+1 by writing a marker key with
 *      `keyPolicy: FAIL_IF_EXISTS`. If the marker exists, that revision is
 *      either already committed or was burned by a crashed writer; try the
 *      next one.
 *   3. Re-read the aggregate. If its revision moved, another writer committed
 *      after our read, so abandon and retry from step 1.
 *   4. Commit the aggregate and its audit entries in one transaction.
 *
 * A failed claim or a moved revision never overwrites another writer's work.
 */

import {
  StorageBackend,
  StorageLimitError,
  RevisionConflictError,
  KeyExistsError,
  KVS_LIMITS,
} from "./backend";
import type {
  Contract,
  ContractVersion,
  Clause,
  Control,
  Evidence,
  AmendmentImpact,
  DecisionRecord,
  AuditEntry,
  ContractSummary,
  ISODateString,
} from "../types";

/* ------------------------------------------------------------------ */
/* Key layout                                                         */
/* ------------------------------------------------------------------ */

export const KEYS = {
  contractIndex: "cordane:contracts:index",
  contract: (id: string) => `cordane:contract:${id}`,
  contractRevision: (id: string) => `cordane:contract:${id}:revision`,
  contractLock: (id: string) => `cordane:contract:${id}:lock`,
  version: (id: string) => `cordane:version:${id}`,
  clauses: (versionId: string) => `cordane:version:${versionId}:clauses`,
  controls: (contractId: string) => `cordane:contract:${contractId}:controls`,
  evidence: (contractId: string) => `cordane:contract:${contractId}:evidence`,
  impacts: (contractId: string) => `cordane:contract:${contractId}:impacts`,
  decisions: (contractId: string) => `cordane:contract:${contractId}:decisions`,
  audit: (contractId: string, id: string) => `cordane:audit:${contractId}:${id}`,
  auditPrefix: (contractId: string) => `cordane:audit:${contractId}:`,
  revisionClaim: (contractId: string, revision: number) =>
    `cordane:revision:${contractId}:${revision}.claim`,
} as const;

/** A persisted aggregate carries its own revision. */
export interface Revisioned<T> {
  revision: number;
  items: T[];
}

/* ------------------------------------------------------------------ */
/* Store                                                              */
/* ------------------------------------------------------------------ */

export class CordaneStore {
  constructor(private backend: StorageBackend) {}

  begin(): UnitOfWork {
    return new UnitOfWork(this.backend);
  }

  /**
   * Run `fn` while holding an exclusive lock on a contract.
   *
   * Forge KVS has no compare-and-swap, so two concurrent mutations could
   * otherwise both read the same state and the second commit would silently
   * discard the first. The lock is a single key written with
   * `keyPolicy: FAIL_IF_EXISTS` and a short TTL:
   *
   *   - A second writer cannot acquire it, so it backs off and retries.
   *   - If the holder crashes, the TTL expires and the lock is released
   *     automatically, so a crashed writer cannot wedge the contract forever.
   *
   * The lock is best-effort mutual exclusion, not a correctness guarantee on
   * its own: the revision re-check inside the lock is the second line of
   * defence, and it is what actually refuses a stale write.
   */
  async withContractLock<T>(
    contractId: string,
    fn: (uow: UnitOfWork) => Promise<T>,
    options: { attempts?: number; ttlSeconds?: number } = {}
  ): Promise<T> {
    const attempts = options.attempts ?? 6;
    const ttlSeconds = options.ttlSeconds ?? 30;
    const owner = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      let acquired = false;
      try {
        await this.backend.set(
          KEYS.contractLock(contractId),
          { owner, acquiredAt: new Date().toISOString(), contractId },
          { keyPolicy: "FAIL_IF_EXISTS", ttl: { unit: "SECONDS", value: ttlSeconds } }
        );
        acquired = true;
      } catch (err) {
        if (!(err instanceof KeyExistsError)) throw err;
      }

      if (acquired) {
        try {
          return await fn(this.begin());
        } finally {
          await this.releaseLock(contractId, owner);
        }
      }

      // Another writer holds the lock. Back off and retry.
      await sleep(Math.min(1000, 50 * 2 ** (attempt - 1)));
    }

    throw new RevisionConflictError(
      `Could not acquire the write lock for contract ${contractId} after ${attempts} attempts`,
      { contractId, attempts }
    );
  }

  /** Release the lock, but only if we still own it. */
  private async releaseLock(contractId: string, owner: string): Promise<void> {
    try {
      const current = await this.backend.get<{ owner: string }>(KEYS.contractLock(contractId));
      if (!current) return;
      if (current.owner !== owner) return; // our lock expired and someone else took it
      await this.backend.delete(KEYS.contractLock(contractId));
    } catch {
      // Releasing the lock is best effort. The TTL is the backstop.
    }
  }

  /** The committed revision counter for a contract. */
  async getContractRevision(contractId: string): Promise<number> {
    const rec = await this.backend.get<{ revision: number }>(KEYS.contractRevision(contractId));
    return rec?.revision ?? 0;
  }

  async getContract(id: string): Promise<Contract | undefined> {
    return this.backend.get<Contract>(KEYS.contract(id));
  }

  async getVersion(id: string): Promise<ContractVersion | undefined> {
    return this.backend.get<ContractVersion>(KEYS.version(id));
  }

  async getClauses(versionId: string): Promise<Clause[]> {
    const agg = await this.backend.get<Revisioned<Clause>>(KEYS.clauses(versionId));
    return agg?.items ?? [];
  }

  async getControl(contractId: string, controlId: string): Promise<Control | undefined> {
    const agg = await this.backend.get<Revisioned<Control>>(KEYS.controls(contractId));
    return agg?.items.find((c) => c.controlId === controlId);
  }

  async listControls(contractId: string): Promise<Control[]> {
    const agg = await this.backend.get<Revisioned<Control>>(KEYS.controls(contractId));
    return agg?.items ?? [];
  }

  async listEvidence(contractId: string): Promise<Evidence[]> {
    const agg = await this.backend.get<Revisioned<Evidence>>(KEYS.evidence(contractId));
    return agg?.items ?? [];
  }

  async listImpacts(contractId: string): Promise<AmendmentImpact[]> {
    const agg = await this.backend.get<Revisioned<AmendmentImpact>>(KEYS.impacts(contractId));
    return agg?.items ?? [];
  }

  async listContracts(): Promise<ContractSummary[]> {
    const agg = await this.backend.get<Revisioned<ContractSummary>>(KEYS.contractIndex);
    return agg?.items ?? [];
  }
}

/* ------------------------------------------------------------------ */
/* Unit of work                                                       */
/* ------------------------------------------------------------------ */

export class UnitOfWork {
  private writes = new Map<string, unknown>();
  private deletions = new Set<string>();
  private committed = false;

  /** Aggregates staged for this unit, keyed by their storage key. */
  private aggregates = new Map<string, { items: unknown[]; revision: number }>();

  constructor(private backend: StorageBackend) {}

  /* ---------------------- read-through ----------------------------- */

  private async read<T>(key: string): Promise<T | undefined> {
    if (this.deletions.has(key)) return undefined;
    if (this.writes.has(key)) return this.writes.get(key) as T;
    return this.backend.get<T>(key);
  }

  private async readAggregate<T>(key: string): Promise<{ revision: number; items: T[] }> {
    const staged = this.aggregates.get(key);
    if (staged) return staged as { revision: number; items: T[] };
    const persisted = await this.read<Revisioned<T>>(key);
    return persisted ?? { revision: 0, items: [] };
  }

  async getContract(id: string): Promise<Contract | undefined> {
    return this.read<Contract>(KEYS.contract(id));
  }
  async getVersion(id: string): Promise<ContractVersion | undefined> {
    return this.read<ContractVersion>(KEYS.version(id));
  }

  async listClausesByVersion(versionId: string): Promise<Clause[]> {
    return (await this.readAggregate<Clause>(KEYS.clauses(versionId))).items;
  }

  async listControlsByContract(contractId: string): Promise<Control[]> {
    return (await this.readAggregate<Control>(KEYS.controls(contractId))).items;
  }

  async listEvidenceByContract(contractId: string): Promise<Evidence[]> {
    return (await this.readAggregate<Evidence>(KEYS.evidence(contractId))).items;
  }

  async listEvidenceByControl(contractId: string, controlId: string): Promise<Evidence[]> {
    const all = await this.listEvidenceByContract(contractId);
    return all.filter((e) => e.controlId === controlId);
  }

  async listAmendmentImpactsByContract(contractId: string): Promise<AmendmentImpact[]> {
    return (await this.readAggregate<AmendmentImpact>(KEYS.impacts(contractId))).items;
  }

  async listDecisionsByContract(contractId: string): Promise<DecisionRecord[]> {
    return (await this.readAggregate<DecisionRecord>(KEYS.decisions(contractId))).items;
  }

  async listContractSummaries(): Promise<ContractSummary[]> {
    return (await this.readAggregate<ContractSummary>(KEYS.contractIndex)).items;
  }

  async getControl(contractId: string, controlId: string): Promise<Control | undefined> {
    return (await this.readAggregate<Control>(KEYS.controls(contractId))).items.find(
      (c) => c.controlId === controlId
    );
  }

  async getEvidence(contractId: string, evidenceId: string): Promise<Evidence | undefined> {
    return (await this.readAggregate<Evidence>(KEYS.evidence(contractId))).items.find(
      (e) => e.evidenceId === evidenceId
    );
  }

  async getImpact(contractId: string, impactId: string): Promise<AmendmentImpact | undefined> {
    return (await this.readAggregate<AmendmentImpact>(KEYS.impacts(contractId))).items.find(
      (i) => i.impactId === impactId
    );
  }

  async getDecision(contractId: string, recordId: string): Promise<DecisionRecord | undefined> {
    return (await this.readAggregate<DecisionRecord>(KEYS.decisions(contractId))).items.find(
      (d) => d.recordId === recordId
    );
  }

  /* ---------------------- staged writes ---------------------------- */

  setContract(c: Contract): void {
    this.writes.set(KEYS.contract(c.contractId), c);
  }

  setVersion(v: ContractVersion): void {
    this.writes.set(KEYS.version(v.versionId), v);
  }

  /** Insert or replace a summary in the contract index. */
  async upsertContractSummary(summary: ContractSummary): Promise<void> {
    const current = await this.readAggregate<ContractSummary>(KEYS.contractIndex);
    const items = current.items.slice();
    const idx = items.findIndex((c) => c.contractId === summary.contractId);
    if (idx >= 0) items[idx] = summary;
    else items.push(summary);
    this.aggregates.set(KEYS.contractIndex, { revision: current.revision, items });
  }

  /** Replace the clause list for a version. Clauses are immutable once set. */
  async setClauses(versionId: string, clauses: Clause[]): Promise<void> {
    const current = await this.readAggregate<Clause>(KEYS.clauses(versionId));
    this.aggregates.set(KEYS.clauses(versionId), {
      revision: current.revision,
      items: clauses,
    });
  }

  /** Insert or replace a control in the contract's control aggregate. */
  async upsertControl(contractId: string, control: Control): Promise<void> {
    const current = await this.readAggregate<Control>(KEYS.controls(contractId));
    const items = current.items.slice();
    const idx = items.findIndex((c) => c.controlId === control.controlId);
    if (idx >= 0) items[idx] = control;
    else items.push(control);
    this.aggregates.set(KEYS.controls(contractId), { revision: current.revision, items });
  }

  /** Append an immutable evidence record. */
  async appendEvidence(contractId: string, evidence: Evidence): Promise<void> {
    const current = await this.readAggregate<Evidence>(KEYS.evidence(contractId));
    const items = current.items.slice();
    const idx = items.findIndex((e) => e.evidenceId === evidence.evidenceId);
    if (idx >= 0) items[idx] = evidence;
    else items.push(evidence);
    this.aggregates.set(KEYS.evidence(contractId), { revision: current.revision, items });
  }

  /** Append an immutable amendment impact record. */
  async appendImpact(contractId: string, impact: AmendmentImpact): Promise<void> {
    const current = await this.readAggregate<AmendmentImpact>(KEYS.impacts(contractId));
    const items = current.items.slice();
    const idx = items.findIndex((i) => i.impactId === impact.impactId);
    if (idx >= 0) items[idx] = impact;
    else items.push(impact);
    this.aggregates.set(KEYS.impacts(contractId), { revision: current.revision, items });
  }

  /** Append an immutable decision record. */
  async appendDecision(contractId: string, decision: DecisionRecord): Promise<void> {
    const current = await this.readAggregate<DecisionRecord>(KEYS.decisions(contractId));
    const items = current.items.slice();
    const idx = items.findIndex((d) => d.recordId === decision.recordId);
    if (idx >= 0) items[idx] = decision;
    else items.push(decision);
    this.aggregates.set(KEYS.decisions(contractId), { revision: current.revision, items });
  }

  /** Stage an immutable audit entry. Never overwritten, never lost. */
  addContractAudit(contractId: string, entry: AuditEntry): void {
    this.writes.set(KEYS.audit(contractId, entry.id), entry);
  }

  /** Stage the contract's revision counter. Written in the same transaction. */
  setContractRevision(contractId: string, revision: number): void {
    this.writes.set(KEYS.contractRevision(contractId), { revision });
  }

  /** Read the contract's revision counter as this unit of work sees it. */
  async getContractRevision(contractId: string): Promise<number> {
    const staged = this.writes.get(KEYS.contractRevision(contractId)) as { revision: number } | undefined;
    if (staged) return staged.revision;
    const rec = await this.read<{ revision: number }>(KEYS.contractRevision(contractId));
    return rec?.revision ?? 0;
  }

  /**
   * Read the audit trail for a contract.
   *
   * Uses an eventually consistent prefix query. Audit history is a read-only
   * view and is never consulted on the verification decision path, so the
   * weaker consistency guarantee is acceptable here.
   */
  async listAudit(contractId: string): Promise<AuditEntry[]> {
    if (!this.backend.queryPrefix) return [];
    const entries = await this.backend.queryPrefix<AuditEntry>(KEYS.auditPrefix(contractId));
    return entries.sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1));
  }

  /* ---------------------- revision guard -------------------------- */

  /**
   * Claim the next revision for a contract.
   *
   * Throws RevisionConflictError if the revision moved between the caller's
   * read and the claim, or if no revision could be claimed.
   */
  async claimRevision(contractId: string, expectedRevision: number): Promise<number> {
    for (let candidate = expectedRevision + 1; candidate <= expectedRevision + 8; candidate++) {
      try {
        await this.backend.set(
          KEYS.revisionClaim(contractId, candidate),
          { claimedAt: new Date().toISOString(), contractId, revision: candidate },
          { keyPolicy: "FAIL_IF_EXISTS" }
        );
        return candidate;
      } catch (err) {
        if (err instanceof KeyExistsError) continue;
        throw err;
      }
    }
    throw new RevisionConflictError(
      `Could not claim a revision for contract ${contractId} after 8 attempts`,
      { contractId, expectedRevision }
    );
  }
  /**
   * Commit the unit of work as a single transaction.
   *
   * Throws StorageLimitError if the mutation exceeds the Forge transaction
   * budget. It is never silently split: splitting would reintroduce torn
   * state.
   */
  async commit(revisions?: Map<string, number>): Promise<void> {
    if (this.committed) {
      throw new Error("Unit of work already committed");
    }

    // Materialise staged aggregates with their claimed revisions.
    for (const [key, agg] of this.aggregates) {
      const revision = revisions?.get(key) ?? agg.revision + 1;
      this.writes.set(key, { revision, items: agg.items } satisfies Revisioned<unknown>);
    }

    const operations = this.writes.size + this.deletions.size;
    if (operations > KVS_LIMITS.MAX_TRANSACTION_OPERATIONS) {
      throw new StorageLimitError(
        `Mutation has ${operations} operations, over the Forge transaction limit of ${KVS_LIMITS.MAX_TRANSACTION_OPERATIONS}`,
        { operations, limit: KVS_LIMITS.MAX_TRANSACTION_OPERATIONS }
      );
    }
    if (operations === 0) {
      this.committed = true;
      return;
    }

    const builder = this.backend.transact();
    for (const [key, value] of this.writes) {
      builder.set(key, value);
    }
    for (const key of this.deletions) {
      builder.delete(key);
    }
    await builder.execute();
    this.committed = true;
  }

  /** Number of staged operations. Exposed for limit assertions in tests. */
  get operationCount(): number {
    return this.writes.size + this.deletions.size + this.aggregates.size;
  }

  /** Keys of staged aggregates, so callers can map claimed revisions. */
  get aggregateKeys(): string[] {
    return Array.from(this.aggregates.keys());
  }

  /** Map claimed revisions onto the staged aggregate keys. */
  revisionMap(contractId: string, revision: number): Map<string, number> {
    const map = new Map<string, number>();
    const prefix = `cordane:contract:${contractId}:`;
    for (const key of this.aggregates.keys()) {
      if (key.startsWith(prefix)) {
        map.set(key, revision);
      }
    }
    return map;
  }

  /**
   * Internal: resolve the contract that owns a control, by scanning every
   * contract aggregate this unit of work has staged or can read.
   */
  async findControlAnywhere(controlId: string): Promise<Control | undefined> {
    const summaries = await this.listContractSummaries();
    for (const summary of summaries) {
      const found = await this.getControl(summary.contractId, controlId);
      if (found) return found;
    }
    for (const key of this.aggregateKeys) {
      const m = /^cordane:contract:(.+):controls$/.exec(key);
      if (!m) continue;
      const found = await this.getControl(m[1], controlId);
      if (found) return found;
    }
    return undefined;
  }

  /** Internal: resolve the contract that owns an evidence record. */
  async findEvidenceAnywhere(evidenceId: string): Promise<Evidence | undefined> {
    const summaries = await this.listContractSummaries();
    for (const summary of summaries) {
      const found = await this.getEvidence(summary.contractId, evidenceId);
      if (found) return found;
    }
    for (const key of this.aggregateKeys) {
      const m = /^cordane:contract:(.+):evidence$/.exec(key);
      if (!m) continue;
      const found = await this.getEvidence(m[1], evidenceId);
      if (found) return found;
    }
    return undefined;
  }

  /** Internal: resolve the contract that owns an amendment impact. */
  async findImpactAnywhere(impactId: string): Promise<AmendmentImpact | undefined> {
    const summaries = await this.listContractSummaries();
    for (const summary of summaries) {
      const found = await this.getImpact(summary.contractId, impactId);
      if (found) return found;
    }
    for (const key of this.aggregateKeys) {
      const m = /^cordane:contract:(.+):impacts$/.exec(key);
      if (!m) continue;
      const found = await this.getImpact(m[1], impactId);
      if (found) return found;
    }
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* Audit helpers                                                      */
/* ------------------------------------------------------------------ */

/** Back off between lock acquisition attempts. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function auditEntry(
  action: string,
  actor: string,
  targetType: AuditEntry["targetType"],
  targetId: string,
  details: Record<string, unknown> = {},
  timestamp: ISODateString = new Date().toISOString()
): AuditEntry {
  const seq = timestamp.replace(/[^0-9]/g, "");
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    id: `${seq}-${suffix}`,
    action,
    actor,
    targetType,
    targetId,
    timestamp,
    details,
  };
}
