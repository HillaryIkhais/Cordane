/**
 * Cordane — Contract Control
 * Storage backend abstraction.
 *
 * The action layer never talks to a storage SDK directly. It talks to this
 * interface, so the same business logic runs against the real Atlassian Forge
 * Key-Value Store or against an in-memory backend that can inject failures.
 *
 * Tenant safety: a backend instance is constructed per invocation and passed
 * explicitly. No tenant-bearing value is ever held at module scope.
 */

export type KeyPolicy = "OVERRIDE" | "FAIL_IF_EXISTS";

export interface SetOptions {
  keyPolicy?: KeyPolicy;
  ttl?: { unit: "SECONDS" | "MINUTES" | "HOURS" | "DAYS"; value: number };
}

export interface TransactionBuilderLike {
  set(key: string, value: unknown): TransactionBuilderLike;
  delete(key: string): TransactionBuilderLike;
  execute(): Promise<void>;
}

export interface StorageBackend {
  /** Strictly consistent single-key read. */
  get<T>(key: string): Promise<T | undefined>;
  /** Single-key write. */
  set<T>(key: string, value: T, options?: SetOptions): Promise<void>;
  /** Single-key delete. */
  delete(key: string): Promise<void>;
  /** Atomically apply a set of writes. Either all apply or none do. */
  transact(): TransactionBuilderLike;
  /**
   * Eventually consistent prefix query.
   *
   * Used only for read-only history views (the audit trail). Never used on
   * the verification decision path, which relies on strictly consistent
   * `get`.
   */
  queryPrefix?<T>(prefix: string): Promise<T[]>;
}

/* ------------------------------------------------------------------ */
/* Platform limits (verified against Atlassian docs, 2026-11-27)      */
/* ------------------------------------------------------------------ */

export const KVS_LIMITS = {
  /** Maximum operations in one transaction. */
  MAX_TRANSACTION_OPERATIONS: 25,
  /** Maximum transaction payload. */
  MAX_TRANSACTION_PAYLOAD_BYTES: 4 * 1024 * 1024,
  /** Maximum size of a single persisted value. */
  MAX_VALUE_BYTES: 240 * 1024,
  /** Maximum key length. */
  MAX_KEY_LENGTH: 500,
  /**
   * Key format accepted by Forge.
   *
   * Source: https://developer.atlassian.com/platform/forge/limits-kvs-ce/
   *
   * NOTE: `/` is NOT in the allowed character set. Keys must be built from
   * letters, digits, `:`, `.`, `_`, whitespace, `-` and `#`. Every key in
   * this app uses `:` as its separator and is validated before any write.
   */
  KEY_PATTERN: /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/,
  /** Maximum nesting depth of a persisted object. */
  MAX_OBJECT_DEPTH: 31,
} as const;

export class StorageLimitError extends Error {
  readonly code = "STORAGE_LIMIT_EXCEEDED";
  constructor(
    message: string,
    readonly detail: Record<string, unknown>
  ) {
    super(message);
    this.name = "StorageLimitError";
  }
}

export class RevisionConflictError extends Error {
  readonly code = "REVISION_CONFLICT";
  constructor(
    message: string,
    readonly detail: Record<string, unknown>
  ) {
    super(message);
    this.name = "RevisionConflictError";
  }
}

export class KeyExistsError extends Error {
  readonly code = "KEY_EXISTS";
  constructor(message: string) {
    super(message);
    this.name = "KeyExistsError";
  }
}

/* ------------------------------------------------------------------ */
/* Shared validation                                                  */
/* ------------------------------------------------------------------ */

export function assertValidKey(key: string): void {
  if (key.length > KVS_LIMITS.MAX_KEY_LENGTH) {
    throw new StorageLimitError(`Key exceeds ${KVS_LIMITS.MAX_KEY_LENGTH} characters`, {
      keyLength: key.length,
      limit: KVS_LIMITS.MAX_KEY_LENGTH,
    });
  }
  if (!KVS_LIMITS.KEY_PATTERN.test(key)) {
    throw new StorageLimitError(
      `Key "${key}" contains characters Forge rejects. Allowed: letters, digits, ':', '.', '_', whitespace, '-', '#'.`,
      { key }
    );
  }
}

export function assertValueWithinLimit(key: string, value: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  if (bytes > KVS_LIMITS.MAX_VALUE_BYTES) {
    throw new StorageLimitError(
      `Value for ${key} is ${bytes} bytes, over the ${KVS_LIMITS.MAX_VALUE_BYTES} byte limit`,
      { key, bytes, limit: KVS_LIMITS.MAX_VALUE_BYTES }
    );
  }
}

/* ------------------------------------------------------------------ */
/* Real Forge backend                                                  */
/* ------------------------------------------------------------------ */

/**
 * ForgeBackend wraps `@forge/kvs`.
 *
 * The SDK is required lazily so the action layer and its tests run in a plain
 * Node process without the Forge runtime present.
 */
export class ForgeBackend implements StorageBackend {
  private kvs: any;
  private whereConditions: any;

  constructor(kvsModule?: any) {
    if (kvsModule) {
      this.kvs = kvsModule.kvs;
      this.whereConditions = kvsModule.WhereConditions;
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("@forge/kvs");
    this.kvs = mod.kvs;
    this.whereConditions = mod.WhereConditions;
  }

  async get<T>(key: string): Promise<T | undefined> {
    assertValidKey(key);
    const value = await this.kvs.get(key);
    return value as T | undefined;
  }
  async set<T>(key: string, value: T, options?: SetOptions): Promise<void> {
    assertValidKey(key);
    assertValueWithinLimit(key, value);
    try {
      await this.kvs.set(key, value, {
        keyPolicy: options?.keyPolicy ?? "OVERRIDE",
        ...(options?.ttl ? { ttl: options.ttl } : {}),
      });
    } catch (err: any) {
      if (isKeyExistsError(err)) {
        throw new KeyExistsError(`Key already exists: ${key}`);
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    await this.kvs.delete(key);
  }

  transact(): TransactionBuilderLike {
    return new ForgeTransactionBuilder(this.kvs.transact());
  }

  async queryPrefix<T>(prefix: string): Promise<T[]> {
    assertValidKey(prefix);
    const result: any = await (this.kvs.query() as any)
      .where("key", this.whereConditions.beginsWith(prefix))
      .limit(200)
      .getMany();
    return (result?.results ?? []).map((r: any) => r.value as T);
  }
}

class ForgeTransactionBuilder implements TransactionBuilderLike {
  constructor(private inner: any) {}
  set(key: string, value: unknown): TransactionBuilderLike {
    assertValidKey(key);
    assertValueWithinLimit(key, value);
    this.inner = this.inner.set(key, value);
    return this;
  }
  delete(key: string): TransactionBuilderLike {
    assertValidKey(key);
    this.inner = this.inner.delete(key);
    return this;
  }
  async execute(): Promise<void> {
    await this.inner.execute();
  }
}

function isKeyExistsError(err: any): boolean {
  const code = err?.code ?? err?.errorCode ?? err?.statusCode;
  if (code === "KEY_EXISTS" || code === 409 || err?.name === "KeyExistsError") return true;
  // Live Forge KVS rejects FAIL_IF_EXISTS with a message-only error:
  // "Provided key already exists and cannot be overwritten." Detect that too,
  // otherwise claimRevision aborts instead of trying the next revision slot.
  const message = String(err?.message ?? err?.error?.message ?? err?.errorMessage ?? "");
  return /already exists|cannot be overwritten|key exists/i.test(message);
}

/* ------------------------------------------------------------------ */
/* In-memory backend with fault injection                             */
/* ------------------------------------------------------------------ */

/**
 * MemoryBackend is a faithful in-memory model of the Forge KVS semantics:
 *
 * - Single-key writes are atomic.
 * - Transactions apply all operations or none.
 * - `keyPolicy: FAIL_IF_EXISTS` refuses to overwrite.
 * - Transactions enforce the 25-operation and 4 MB payload limits.
 * - Keys are validated against Forge's key pattern before any write.
 * - Values are SERIALISED ON WRITE AND DESERIALISED ON READ, exactly as the
 *   real KVS does. This matters: without it, a caller that mutates a record
 *   in place would silently corrupt the "persisted" state without ever
 *   performing a write, and the atomicity tests would be blind to torn
 *   state.
 *
 * `failAt` injects a failure at a specific write ordinal so tests can prove
 * that a failed transaction leaves no partial state.
 */
export class MemoryBackend implements StorageBackend {
  private data = new Map<string, unknown>();
  private writeCounter = 0;

  /** Fail the Nth write (1-indexed). */
  failAt: number | null = null;
  /** Fail every write at or after this ordinal. */
  failFrom: number | null = null;
  /** Record every write attempt, for assertion. */
  readonly writes: Array<{ key: string; ordinal: number }> = [];

  async get<T>(key: string): Promise<T | undefined> {
    assertValidKey(key);
    const stored = this.data.get(key);
    if (stored === undefined) return undefined;
    return serialiseRoundTrip<T>(stored);
  }

  async set<T>(key: string, value: T, options?: SetOptions): Promise<void> {
    assertValidKey(key);
    assertValueWithinLimit(key, value);
    const ordinal = ++this.writeCounter;
    this.writes.push({ key, ordinal });
    this.maybeFail(ordinal);
    if (options?.keyPolicy === "FAIL_IF_EXISTS" && this.data.has(key)) {
      throw new KeyExistsError(`Key already exists: ${key}`);
    }
    this.data.set(key, serialiseRoundTrip(value));
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    const ordinal = ++this.writeCounter;
    this.writes.push({ key, ordinal });
    this.maybeFail(ordinal);
    this.data.delete(key);
  }

  transact(): TransactionBuilderLike {
    return new MemoryTransactionBuilder(this);
  }

  async queryPrefix<T>(prefix: string): Promise<T[]> {
    assertValidKey(prefix);
    const out: T[] = [];
    for (const [key, value] of this.data) {
      if (key.startsWith(prefix)) out.push(serialiseRoundTrip<T>(value));
    }
    return out;
  }

  private maybeFail(ordinal: number): void {
    if (this.failAt !== null && ordinal === this.failAt) {
      throw new Error(`Injected write failure at ordinal ${ordinal}`);
    }
    if (this.failFrom !== null && ordinal >= this.failFrom) {
      throw new Error(`Injected write failure from ordinal ${ordinal}`);
    }
  }

  /** Test helper: raw view of stored keys. */
  snapshotKeys(): string[] {
    return Array.from(this.data.keys()).sort();
  }

  /** Test helper: raw value access. Returns a deserialised copy. */
  peek<T>(key: string): T | undefined {
    const stored = this.data.get(key);
    if (stored === undefined) return undefined;
    return serialiseRoundTrip<T>(stored);
  }

  /** Test helper: reset all state and counters. */
  reset(): void {
    this.data.clear();
    this.writeCounter = 0;
    this.failAt = null;
    this.failFrom = null;
    this.writes.length = 0;
  }

  /** @internal used by MemoryTransactionBuilder */
  applyTransaction(ops: Array<{ key: string; value?: unknown; isDelete: boolean }>): void {
    if (ops.length > KVS_LIMITS.MAX_TRANSACTION_OPERATIONS) {
      throw new StorageLimitError(
        `Transaction has ${ops.length} operations, limit is ${KVS_LIMITS.MAX_TRANSACTION_OPERATIONS}`,
        { operations: ops.length, limit: KVS_LIMITS.MAX_TRANSACTION_OPERATIONS }
      );
    }
    const seen = new Set<string>();
    for (const op of ops) {
      if (seen.has(op.key)) {
        throw new StorageLimitError(`Key used twice in one transaction: ${op.key}`, { key: op.key });
      }
      seen.add(op.key);
    }
    const payload = Buffer.byteLength(JSON.stringify(ops.map((o) => [o.key, o.value ?? null])), "utf8");
    if (payload > KVS_LIMITS.MAX_TRANSACTION_PAYLOAD_BYTES) {
      throw new StorageLimitError(`Transaction payload ${payload} bytes exceeds limit`, { payload });
    }

    // Stage first, then commit. A failure during staging aborts everything.
    const staged = new Map<string, unknown>();
    for (const op of ops) {
      const ordinal = ++this.writeCounter;
      this.writes.push({ key: op.key, ordinal });
      this.maybeFail(ordinal);
      if (op.isDelete) {
        staged.set(op.key, undefined);
      } else {
        staged.set(op.key, op.value);
      }
    }
    for (const [key, value] of staged) {
      if (value === undefined) {
        this.data.delete(key);
      } else {
        this.data.set(key, serialiseRoundTrip(value));
      }
    }
  }
}

/**
 * Serialise and deserialise a value, the way the real KVS does.
 *
 * This is what stops a caller from mutating "persisted" state in place. A
 * record read out of the store is a copy; changing it changes nothing until
 * it is explicitly written back.
 */
function serialiseRoundTrip<T>(value: unknown): T {
  if (value === undefined || value === null) return value as T;
  return JSON.parse(JSON.stringify(value)) as T;
}

class MemoryTransactionBuilder implements TransactionBuilderLike {
  private ops: Array<{ key: string; value?: unknown; isDelete: boolean }> = [];
  constructor(private backend: MemoryBackend) {}

  set(key: string, value: unknown): TransactionBuilderLike {
    assertValidKey(key);
    assertValueWithinLimit(key, value);
    this.ops.push({ key, value, isDelete: false });
    return this;
  }

  delete(key: string): TransactionBuilderLike {
    assertValidKey(key);
    this.ops.push({ key, isDelete: true });
    return this;
  }

  async execute(): Promise<void> {
    this.backend.applyTransaction(this.ops);
  }
}
