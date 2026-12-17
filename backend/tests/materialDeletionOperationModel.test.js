import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

import MaterialDeletionOperation from "../src/models/MaterialDeletionOperation.js";

const createValidOperation = (overrides = {}) =>
  new MaterialDeletionOperation({
    materialId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    storageReference: "users/test-user/materials/test-material/original/file",
    ...overrides,
  });

const TASK_NAMES = [
  "documentChunks",
  "messages",
  "conversations",
  "s3Object",
  "qdrantPoints",
  "learningMaterial",
];

// 1. Valid document creation.
test("creates a deletion operation with valid required fields", async () => {
  const operation = createValidOperation();

  await assert.doesNotReject(() => operation.validate());

  assert.ok(operation.operationId);
  assert.equal(operation.status, "PENDING");
  assert.equal(operation.workerLease.claimVersion, 0);
  assert.ok(operation.createdAt === undefined);
});

// 2. UUID v4 generation.
test("generates a valid UUID v4 operation ID", () => {
  const operation = createValidOperation();

  assert.match(
    operation.operationId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
});

// 3. Rejects invalid UUID.
test("rejects an invalid operation ID", async () => {
  const operation = createValidOperation({
    operationId: "not-a-uuid",
  });

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors.operationId),
  );
});

// 4. Required material ID.
test("requires materialId", async () => {
  const operation = createValidOperation();
  operation.materialId = undefined;

  await assert.rejects(
    operation.validate(),
    (error) => error.errors.materialId?.kind === "required",
  );
});

// 5. Required user ID.
test("requires userId", async () => {
  const operation = createValidOperation();
  operation.userId = undefined;

  await assert.rejects(
    operation.validate(),
    (error) => error.errors.userId?.kind === "required",
  );
});

// 6. Required trusted storage reference.
test("requires a non-empty storageReference", async () => {
  const operation = createValidOperation({
    storageReference: "   ",
  });

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors.storageReference),
  );
});

// 7. All six cleanup tasks exist.
test("creates all six mandatory cleanup tasks", async () => {
  const operation = createValidOperation();

  await operation.validate();

  for (const taskName of TASK_NAMES) {
    assert.ok(operation.tasks[taskName]);
    assert.equal(operation.tasks[taskName].status, "PENDING");
    assert.equal(operation.tasks[taskName].attemptCount, 0);
    assert.equal(operation.tasks[taskName].completedAt, null);
    assert.equal(operation.tasks[taskName].lastAttemptAt, null);
    assert.equal(operation.tasks[taskName].lastError, null);
  }
});

// 8. Rejects unsupported operation status.
test("rejects unsupported operation statuses", async () => {
  const operation = createValidOperation({
    status: "DELETED",
  });

  await assert.rejects(
    operation.validate(),
    (error) => error.errors.status?.kind === "enum",
  );
});

// 9. Accepts all approved operation statuses.
for (const status of [
  "PENDING",
  "IN_PROGRESS",
  "RETRY_REQUIRED",
  "COMPLETED",
]) {
  test(`accepts operation status ${status}`, async () => {
    const operation = createValidOperation({ status });

    await assert.doesNotReject(() => operation.validate());
  });
}

// 10. Rejects unsupported task status.
test("rejects unsupported cleanup task status", async () => {
  const operation = createValidOperation();

  operation.tasks.s3Object.status = "SKIPPED";

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["tasks.s3Object.status"]),
  );
});

// 11. Accepts all approved task statuses.
for (const status of ["PENDING", "IN_PROGRESS", "COMPLETED", "FAILED"]) {
  test(`accepts cleanup task status ${status}`, async () => {
    const operation = createValidOperation();

    operation.tasks.s3Object.status = status;

    if (status === "COMPLETED") {
      operation.tasks.s3Object.completedAt = new Date();
    }

    await assert.doesNotReject(() => operation.validate());
  });
}

// 12. Completed task requires completedAt.
test("requires completedAt for a completed task", async () => {
  const operation = createValidOperation();

  operation.tasks.s3Object.status = "COMPLETED";

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["tasks.s3Object.completedAt"]),
  );
});

// 13. Incomplete task cannot have completedAt.
test("rejects completedAt on an incomplete task", async () => {
  const operation = createValidOperation();

  operation.tasks.s3Object.completedAt = new Date();

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["tasks.s3Object.completedAt"]),
  );
});

// 14. attemptCount cannot be negative.
test("rejects negative task attemptCount", async () => {
  const operation = createValidOperation();

  operation.tasks.s3Object.attemptCount = -1;

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["tasks.s3Object.attemptCount"]),
  );
});

// 15. attemptCount must be an integer.
test("rejects fractional task attemptCount", async () => {
  const operation = createValidOperation();

  operation.tasks.s3Object.attemptCount = 1.5;

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["tasks.s3Object.attemptCount"]),
  );
});

// 16. Worker lease defaults.
test("initializes worker lease metadata", async () => {
  const operation = createValidOperation();

  await operation.validate();

  assert.equal(operation.workerLease.ownerId, null);
  assert.equal(operation.workerLease.leaseToken, null);
  assert.equal(operation.workerLease.expiresAt, null);
  assert.equal(operation.workerLease.heartbeatAt, null);
  assert.equal(operation.workerLease.claimVersion, 0);
});

// 17. Rejects invalid lease token.
test("rejects an invalid worker lease token", async () => {
  const operation = createValidOperation();

  operation.workerLease.leaseToken = "invalid-token";

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["workerLease.leaseToken"]),
  );
});

// 18. Accepts UUID v4 lease token.
test("accepts a valid UUID v4 worker lease token", async () => {
  const operation = createValidOperation();

  operation.workerLease.leaseToken = randomUUID();

  await assert.doesNotReject(() => operation.validate());
});

// 19. claimVersion must be a non-negative integer.
test("rejects a negative worker claimVersion", async () => {
  const operation = createValidOperation();

  operation.workerLease.claimVersion = -1;

  await assert.rejects(operation.validate(), (error) =>
    Boolean(error.errors["workerLease.claimVersion"]),
  );
});

// 20. Immutable ownership and trusted references.
test("marks materialId, userId and storageReference immutable", () => {
  assert.equal(
    MaterialDeletionOperation.schema.path("materialId").options.immutable,
    true,
  );

  assert.equal(
    MaterialDeletionOperation.schema.path("userId").options.immutable,
    true,
  );

  assert.equal(
    MaterialDeletionOperation.schema.path("storageReference").options.immutable,
    true,
  );
});

// 21. Timestamps.
test("enables automatic timestamps", () => {
  assert.equal(MaterialDeletionOperation.schema.options.timestamps, true);
});

// 22. Unique operation ID index.
test("defines a unique operationId index", () => {
  const indexes = MaterialDeletionOperation.schema.indexes();

  assert.ok(
    indexes.some(
      ([fields, options]) =>
        fields.operationId === 1 && options.unique === true,
    ),
  );
});

// 23. Unique material-owner compound index.
test("defines a unique material-owner compound index", () => {
  const indexes = MaterialDeletionOperation.schema.indexes();

  assert.ok(
    indexes.some(
      ([fields, options]) =>
        fields.materialId === 1 &&
        fields.userId === 1 &&
        options.unique === true,
    ),
  );
});

// 24. Recovery discovery index.
test("defines an operation status index", () => {
  const indexes = MaterialDeletionOperation.schema.indexes();

  assert.ok(indexes.some(([fields]) => fields.status === 1));
});
