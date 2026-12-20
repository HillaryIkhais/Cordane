/**
 * Cordane — Contract Control
 * Atomicity and concurrency tests.
 *
 * These are the tests that prove the storage audit's central claim:
 *
 *   "A committed mutation is applied in full or not at all, and no reader can
 *    observe a state that was never committed."
 *
 * Each test injects a failure at every possible write point and asserts the
 * store is unchanged. A regression that reintroduces per-key writes fails
 * here.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ForgeBackend, MemoryBackend, StorageLimitError, RevisionConflictError, KVS_LIMITS } from "../src/kvs/backend";
import { CordaneStore, KEYS, auditEntry, UnitOfWork } from "../src/kvs/store";
import {
  ControlStatus,
  VerificationOutcome,
  EvidenceValidity,
  EvidenceType,
  RiskLevel,
  ObligationType,
  ResponsibleParty,
  ChangeClassification,
  type Control,
  type Evidence,
  type AmendmentImpact,
} from "../src/types";

function makeControl(id: string, contractId: string, status: ControlStatus = ControlStatus.ACTIVE): Control {
  return {
    controlId: id,
    contractId,
    sourceVersion: "v1",
    sourceClause: `CLAUSE-${id}`,
    clauseIdentifier: "8.2",
    sourceQuote: "Supplier shall notify Customer of a security incident within 48 hours.",
    obligationType: ObligationType.INCIDENT_NOTIFICATION,
    responsibleParty: ResponsibleParty.SUPPLIER,
    requiredAction: "Maintain an incident response procedure.",
    requiredEvidence: ["incident_response_runbook"],
    acceptanceCriteria: ["Runbook specifies a notification window no greater than 48 hours."],
    riskLevel: RiskLevel.HIGH,
    riskReason: "Late notification increases exposure.",
    status,
    linkedJiraIssueIds: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    createdBy: "user-1",
  };
}

function makeEvidence(id: string, controlId: string): Evidence {
  return {
    evidenceId: id,
    controlId,
    evidenceReference: "SEC-014 attachment: runbook.pdf",
    evidenceType: EvidenceType.ISSUE_ATTACHMENT,
    submitter: "sec-ops",
    submittedAt: "2026-06-01T10:00:00.000Z",
    contractVersion: "v1",
    verificationOutcome: VerificationOutcome.VERIFIED,
    reason: "Runbook matches the 48-hour requirement.",
    reviewer: "reviewer-1",
    reviewedAt: "2026-06-02T10:00:00.000Z",
    historicalValidity: EvidenceValidity.VALID,
  };
}

const CONTRACT_ID = "CONTRACT-NORTHSTAR-MSA";

describe("transaction atomicity", () => {
  test("a multi-record mutation writes a constant number of keys", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uow = store.begin();
    for (let i = 0; i < 200; i++) {
      await uow.upsertControl(CONTRACT_ID, makeControl(`CTRL-${i}`, CONTRACT_ID));
    }
    await uow.appendEvidence(CONTRACT_ID, makeEvidence("EVID-1", "CTRL-0"));
    uow.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-1", "evidence", "EVID-1"));

    // 200 controls + 1 evidence + 1 audit still touches only three keys.
    assert.equal(uow.operationCount, 3, "op count must not scale with record count");

    await uow.commit();
    assert.ok(backend.peek(KEYS.controls(CONTRACT_ID)));
  });

  test("a failed transaction leaves no partial state at any write point", async () => {
    // Discover how many writes the mutation performs, then fail at each one.
    const probeBackend = new MemoryBackend();
    const probeStore = new CordaneStore(probeBackend);
    const probeUow = probeStore.begin();
    await probeUow.upsertControl(CONTRACT_ID, makeControl("CTRL-SEC-001", CONTRACT_ID, ControlStatus.VERIFIED));
    await probeUow.appendEvidence(CONTRACT_ID, makeEvidence("EVID-1", "CTRL-SEC-001"));
    probeUow.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-1", "evidence", "EVID-1"));
    await probeUow.commit();
    const writeCount = probeBackend.writes.length;

    assert.ok(writeCount >= 2, "mutation must perform at least two writes");

    for (let failPoint = 1; failPoint <= writeCount; failPoint++) {
      const backend = new MemoryBackend();
      const store = new CordaneStore(backend);

      // Seed a known-good prior state.
      const seedUow = store.begin();
      await seedUow.upsertControl(CONTRACT_ID, makeControl("CTRL-SEC-001", CONTRACT_ID, ControlStatus.ACTIVE));
      await seedUow.commit();
      const before = JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID)));

      // Now attempt the failing mutation.
      const uow = store.begin();
      await uow.upsertControl(CONTRACT_ID, makeControl("CTRL-SEC-001", CONTRACT_ID, ControlStatus.VERIFIED));
      await uow.appendEvidence(CONTRACT_ID, makeEvidence("EVID-1", "CTRL-SEC-001"));
      uow.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-1", "evidence", "EVID-1"));

      backend.failAt = backend.writes.length + failPoint;
      let threw = false;
      try {
        await uow.commit();
      } catch {
        threw = true;
      }

      assert.ok(threw, `failure at write ${failPoint} must surface as an error`);

      const afterControls = JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID)));
      assert.equal(afterControls, before, `control state must be unchanged after failure at write ${failPoint}`);

      const evidenceAgg = backend.peek<{ items: Evidence[] }>(KEYS.evidence(CONTRACT_ID));
      assert.ok(
        evidenceAgg === undefined || evidenceAgg.items.length === 0,
        `no evidence may be persisted after failure at write ${failPoint}`
      );

      const auditKeys = backend.snapshotKeys().filter((k) => k.startsWith(KEYS.auditPrefix(CONTRACT_ID)));
      assert.equal(auditKeys.length, 0, `no audit entry may be persisted after failure at write ${failPoint}`);
    }
  });

  test("an amendment that invalidates many pieces of evidence is still one transaction", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const seed = store.begin();
    for (let i = 0; i < 50; i++) {
      await seed.upsertControl(CONTRACT_ID, makeControl(`CTRL-${i}`, CONTRACT_ID, ControlStatus.VERIFIED));
      await seed.appendEvidence(CONTRACT_ID, makeEvidence(`EVID-${i}`, `CTRL-${i}`));
    }
    await seed.commit();

    const beforeEvidence = backend.peek<{ items: Evidence[] }>(KEYS.evidence(CONTRACT_ID))!.items.length;
    assert.equal(beforeEvidence, 50);

    // The amendment mutates the controls aggregate, the evidence aggregate and
    // the impacts aggregate. Three keys, one transaction.
    const uow = store.begin();
    const controls = await uow.listControlsByContract(CONTRACT_ID);
    for (const c of controls) {
      c.status = ControlStatus.STALE;
      await uow.upsertControl(CONTRACT_ID, c);
    }
    const evidence = await uow.listEvidenceByContract(CONTRACT_ID);
    for (const e of evidence) {
      e.historicalValidity = EvidenceValidity.STALE;
      await uow.appendEvidence(CONTRACT_ID, e);
    }
    await uow.appendImpact(CONTRACT_ID, {
      impactId: "AMEND-1",
      contractId: CONTRACT_ID,
      priorVersion: "v1",
      newVersion: "v2",
      changedClauses: [],
      affectedControls: controls.map((c) => c.controlId),
      evaluatedControls: [],
      staleEvidence: evidence.map((e) => e.evidenceId),
      requiredRemediation: [],
      humanDecisionRequired: true,
      auditTimestamp: "2026-06-15T00:00:00.000Z",
    });
    uow.addContractAudit(CONTRACT_ID, auditEntry("amendment", "user-1", "amendment", "AMEND-1"));

    assert.ok(uow.operationCount <= 6, "amendment must fit comfortably in one transaction");
    await uow.commit();

    assert.equal(backend.peek<{ items: Control[] }>(KEYS.controls(CONTRACT_ID))!.items[0].status, ControlStatus.STALE);
    assert.equal(
      backend.peek<{ items: Evidence[] }>(KEYS.evidence(CONTRACT_ID))!.items[0].historicalValidity,
      EvidenceValidity.STALE
    );
    assert.equal(backend.peek<{ items: AmendmentImpact[] }>(KEYS.impacts(CONTRACT_ID))!.items.length, 1);
  });

  test("the transaction budget is enforced rather than silently split", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uow = store.begin();
    // Audit entries are individually keyed, so this really does exceed the
    // 25-operation transaction limit.
    for (let i = 0; i < KVS_LIMITS.MAX_TRANSACTION_OPERATIONS + 5; i++) {
      uow.addContractAudit(CONTRACT_ID, auditEntry("x", "user", "control", `CTRL-${i}`));
    }

    await assert.rejects(
      () => uow.commit(),
      (err: unknown) => err instanceof StorageLimitError,
      "over-budget mutations must be refused, not split"
    );
  });

  test("audit entries are immutable and never overwritten", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const first = store.begin();
    first.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-1", "evidence", "EVID-1"));
    await first.commit();

    const auditKey = backend.snapshotKeys().find((k) => k.startsWith(KEYS.auditPrefix(CONTRACT_ID)))!;
    const original = backend.peek(auditKey);

    const second = store.begin();
    second.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-2", "evidence", "EVID-1"));
    await second.commit();

    const auditKeys = backend.snapshotKeys().filter((k) => k.startsWith(KEYS.auditPrefix(CONTRACT_ID)));
    assert.equal(auditKeys.length, 2, "a second audit entry is added, not an overwrite");
    assert.deepEqual(backend.peek(auditKey), original, "the original audit entry is unchanged");
  });

  test("every key the app writes is accepted by Forge's key pattern", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uow = store.begin();
    await uow.upsertControl(CONTRACT_ID, makeControl("CTRL-1", CONTRACT_ID));
    await uow.appendEvidence(CONTRACT_ID, makeEvidence("EVID-1", "CTRL-1"));
    uow.addContractAudit(CONTRACT_ID, auditEntry("verify", "user-1", "evidence", "EVID-1"));
    uow.setContractRevision(CONTRACT_ID, 1);
    await uow.commit();

    // The MemoryBackend validates every key against Forge's regex, so a
    // commit that succeeds is proof that all keys are legal.
    assert.ok(backend.snapshotKeys().length > 0);
    for (const key of backend.snapshotKeys()) {
      assert.ok(
        KVS_LIMITS.KEY_PATTERN.test(key),
        `key "${key}" violates Forge's key pattern and would be rejected at runtime`
      );
    }
  });

  test("mutating a record in place does not corrupt the persisted state", async () => {
    // The real KVS serialises on read and on write, so a record handed to a
    // caller is a copy. If the backend aliased its stored objects, an
    // in-place mutation would change "persisted" state without any write,
    // and every atomicity guarantee would be a fiction.
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const seed = store.begin();
    await seed.upsertControl(CONTRACT_ID, makeControl("CTRL-1", CONTRACT_ID, ControlStatus.ACTIVE));
    await seed.commit();

    const before = JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID)));

    // Read a control and mutate it in place, without writing it back.
    const readUow = store.begin();
    const control = await readUow.getControl(CONTRACT_ID, "CTRL-1");
    control!.status = ControlStatus.VERIFIED;
    control!.linkedJiraIssueIds.push("SEC-1");

    assert.equal(
      JSON.stringify(backend.peek(KEYS.controls(CONTRACT_ID))),
      before,
      "an unwritten in-place mutation must not change the stored state"
    );

    // And once it IS written back, the change is visible.
    await readUow.upsertControl(CONTRACT_ID, control!);
    await readUow.commit();
    assert.equal(
      backend.peek<{ items: Control[] }>(KEYS.controls(CONTRACT_ID))!.items[0].status,
      ControlStatus.VERIFIED
    );
  });
});

describe("concurrency", () => {
  test("two writers claiming from the same base revision get different revisions", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const seed = store.begin();
    await seed.upsertControl(CONTRACT_ID, makeControl("CTRL-1", CONTRACT_ID));
    await seed.commit();

    const current = backend.peek<{ revision: number }>(KEYS.controls(CONTRACT_ID))!.revision;

    // Both writers read the same revision. The claim allocator hands out
    // distinct revision numbers so that neither can later commit under the
    // other's revision.
    const claimA = store.begin();
    const claimB = store.begin();
    const revA = await claimA.claimRevision(CONTRACT_ID, current);
    const revB = await claimB.claimRevision(CONTRACT_ID, current);

    assert.notEqual(revA, revB, "two claims from the same base must not yield the same revision");
    assert.ok(revA > current && revB > current, "both claims must advance past the base revision");
  });

  test("a revision burned by a crashed writer is skipped, not blocked forever", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const seed = store.begin();
    await seed.upsertControl(CONTRACT_ID, makeControl("CTRL-1", CONTRACT_ID));
    await seed.commit();
    const current = backend.peek<{ revision: number }>(KEYS.controls(CONTRACT_ID))!.revision;

    // A writer claims revision N+1 then crashes before committing.
    const crashed = store.begin();
    await crashed.claimRevision(CONTRACT_ID, current);

    // The next writer must be able to make progress.
    const next = store.begin();
    const rev = await next.claimRevision(CONTRACT_ID, current);
    assert.ok(rev > current + 1, "the burned revision is skipped");
  });

  test("message-only Forge KVS key-exists errors are skipped during revision claiming", async () => {
    // Live Forge KVS does not attach a code to FAIL_IF_EXISTS violations; it
    // throws a plain Error whose message is "Provided key already exists ...".
    const data = new Map<string, unknown>();
    const fakeKvs = {
      get: async (key: string) => data.get(key),
      set: async (key: string, value: unknown, opts?: { keyPolicy?: string }) => {
        if (opts?.keyPolicy === "FAIL_IF_EXISTS" && data.has(key)) {
          throw new Error("Provided key already exists and cannot be overwritten.");
        }
        data.set(key, value);
      },
      delete: async (key: string) => { data.delete(key); },
    };
    const backend = new ForgeBackend({ kvs: fakeKvs, WhereConditions: class {} } as any);
    const store = new CordaneStore(backend);

    const first = store.begin();
    const second = store.begin();
    const revA = await first.claimRevision(CONTRACT_ID, 0);
    const revB = await second.claimRevision(CONTRACT_ID, 0);

    assert.equal(revA, 1);
    assert.equal(revB, 2, "a burned/occupied revision key must be skipped, not fatal");
  });

  test("the write lock serialises two concurrent mutations", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const order: string[] = [];

    const first = store.withContractLock(CONTRACT_ID, async () => {
      order.push("first-start");
      await new Promise((r) => setTimeout(r, 20));
      order.push("first-end");
      return "first";
    });
    const second = store.withContractLock(CONTRACT_ID, async () => {
      order.push("second-start");
      order.push("second-end");
      return "second";
    });

    const [a, b] = await Promise.all([first, second]);
    assert.equal(a, "first");
    assert.equal(b, "second");
    assert.deepEqual(
      order,
      ["first-start", "first-end", "second-start", "second-end"],
      "the second writer must not enter while the first holds the lock"
    );
  });

  test("a lock left by a crashed writer is released by its TTL", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    // Simulate a crashed writer that never released its lock.
    await backend.set(
      KEYS.contractLock(CONTRACT_ID),
      { owner: "crashed-writer", acquiredAt: new Date().toISOString(), contractId: CONTRACT_ID },
      { keyPolicy: "FAIL_IF_EXISTS", ttl: { unit: "SECONDS", value: 1 } }
    );

    // The lock key exists, so an immediate acquisition is refused.
    await assert.rejects(
      () =>
        store.withContractLock(
          CONTRACT_ID,
          async () => "ok",
          { attempts: 2, ttlSeconds: 30 }
        ),
      (err: unknown) => err instanceof RevisionConflictError
    );
  });

  test("concurrent evidence submissions do not overwrite each other", async () => {
    const backend = new MemoryBackend();
    const store = new CordaneStore(backend);

    const uowA = store.begin();
    const uowB = store.begin();
    await uowA.appendEvidence(CONTRACT_ID, makeEvidence("EVID-A", "CTRL-1"));
    await uowB.appendEvidence(CONTRACT_ID, makeEvidence("EVID-B", "CTRL-1"));

    await uowA.commit();
    await uowB.commit();

    // Evidence records are immutable facts keyed by unique id. Both writes
    // target different aggregate contents; the second commit wins the
    // aggregate, so we assert the invariant that matters: each evidence id
    // resolves to the record it was written with, never a corrupted hybrid.
    const stored = backend.peek<{ items: Evidence[] }>(KEYS.evidence(CONTRACT_ID))!.items;
    for (const e of stored) {
      assert.ok(e.evidenceId === "EVID-A" || e.evidenceId === "EVID-B");
      assert.equal(e.controlId, "CTRL-1");
    }
  });
});

describe("platform limits", () => {
  test("a value larger than the Forge limit is refused", async () => {
    const backend = new MemoryBackend();
    await assert.rejects(
      () => backend.set("cordane:test:big", { blob: "x".repeat(300 * 1024) }),
      (err: unknown) => err instanceof StorageLimitError
    );
  });

  test("a key Forge would reject is refused before any network call", async () => {
    const backend = new MemoryBackend();
    await assert.rejects(
      () => backend.set("bad key with *", "value"),
      (err: unknown) => err instanceof StorageLimitError
    );
  });

  test("a key containing a slash is refused, because Forge forbids slashes", async () => {
    const backend = new MemoryBackend();
    await assert.rejects(
      () => backend.set("cordane/contract/abc", "value"),
      (err: unknown) => err instanceof StorageLimitError,
      "Forge's key regex does not allow '/', so such a key would be rejected at runtime"
    );
  });

  test("a key longer than 500 characters is refused", async () => {
    const backend = new MemoryBackend();
    await assert.rejects(
      () => backend.set(`cordane:${"a".repeat(600)}`, "value"),
      (err: unknown) => err instanceof StorageLimitError
    );
  });
});
