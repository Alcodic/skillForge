import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

import { createDeletionOperationAccessService } from "../src/services/deletionOperationAccessService.js";

const OPERATION_ID = randomUUID();
const USER_ID = new mongoose.Types.ObjectId().toString();
const OTHER_USER_ID = new mongoose.Types.ObjectId().toString();

const createDependencies = ({
  operationExists = true,
  databaseError = null,
} = {}) => {
  const calls = [];

  const deletionOperationModel = {
    async findOne(filter) {
      calls.push(filter);

      if (databaseError) {
        throw databaseError;
      }

      if (!operationExists) {
        return null;
      }

      return {
        operationId: OPERATION_ID,
        userId: USER_ID,
        status: "PENDING",
      };
    },
  };

  return {
    calls,
    service: createDeletionOperationAccessService({
      deletionOperationModel,
    }),
  };
};

test("returns an operation owned by the authenticated user", async () => {
  const { service, calls } = createDependencies();

  const operation = await service.getOwnedDeletionOperation({
    operationId: OPERATION_ID,
    userId: USER_ID,
  });

  assert.equal(operation.operationId, OPERATION_ID);
  assert.equal(operation.userId, USER_ID);

  assert.deepEqual(calls, [
    {
      operationId: OPERATION_ID,
      userId: USER_ID,
    },
  ]);
});

test("rejects an invalid operation ID without querying MongoDB", async () => {
  const { service, calls } = createDependencies();

  await assert.rejects(
    service.getOwnedDeletionOperation({
      operationId: "invalid-operation-id",
      userId: USER_ID,
    }),
    {
      message: "Invalid deletion operation ID.",
      statusCode: 400,
    },
  );

  assert.equal(calls.length, 0);
});

test("rejects missing or invalid user IDs without querying MongoDB", async () => {
  const invalidUserIds = [undefined, null, "", "invalid-user-id"];

  for (const userId of invalidUserIds) {
    const { service, calls } = createDependencies();

    await assert.rejects(
      service.getOwnedDeletionOperation({
        operationId: OPERATION_ID,
        userId,
      }),
      {
        message: "Unauthenticated.",
        statusCode: 401,
      },
    );

    assert.equal(calls.length, 0);
  }
});

test("queries MongoDB using both operation ID and authenticated user ID", async () => {
  const { service, calls } = createDependencies();

  await service.getOwnedDeletionOperation({
    operationId: OPERATION_ID,
    userId: USER_ID,
  });

  assert.deepEqual(calls[0], {
    operationId: OPERATION_ID,
    userId: USER_ID,
  });
});

test("returns 404 when the operation does not exist", async () => {
  const { service, calls } = createDependencies({
    operationExists: false,
  });

  await assert.rejects(
    service.getOwnedDeletionOperation({
      operationId: OPERATION_ID,
      userId: USER_ID,
    }),
    {
      message: "Deletion operation not found.",
      statusCode: 404,
    },
  );

  assert.equal(calls.length, 1);
});

test("returns 404 when another user requests an existing operation", async () => {
  const calls = [];

  const deletionOperationModel = {
    async findOne(filter) {
      calls.push(filter);

      if (filter.operationId === OPERATION_ID && filter.userId === USER_ID) {
        return {
          operationId: OPERATION_ID,
          userId: USER_ID,
          status: "PENDING",
        };
      }

      return null;
    },
  };

  const service = createDeletionOperationAccessService({
    deletionOperationModel,
  });

  await assert.rejects(
    service.getOwnedDeletionOperation({
      operationId: OPERATION_ID,
      userId: OTHER_USER_ID,
    }),
    {
      message: "Deletion operation not found.",
      statusCode: 404,
    },
  );

  assert.deepEqual(calls, [
    {
      operationId: OPERATION_ID,
      userId: OTHER_USER_ID,
    },
  ]);
});

test("propagates unexpected MongoDB errors", async () => {
  const databaseError = new Error("MongoDB connection failed");

  const { service } = createDependencies({
    databaseError,
  });

  await assert.rejects(
    service.getOwnedDeletionOperation({
      operationId: OPERATION_ID,
      userId: USER_ID,
    }),
    (error) => error === databaseError,
  );
});
