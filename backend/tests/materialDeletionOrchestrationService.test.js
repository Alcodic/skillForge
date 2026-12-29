import test from "node:test";
import assert from "node:assert/strict";
import { MongoServerError } from "mongodb";

import { createMaterialDeletionOrchestrationService } from "../src/services/materialDeletionOrchestrationService.js";

const isMaterialDeletionDuplicate = (error) => {
  const keyPattern = error?.keyPattern;

  return (
    error?.code === 11000 &&
    keyPattern?.materialId === 1 &&
    keyPattern?.userId === 1 &&
    Object.keys(keyPattern).length === 2
  );
};

const createValidDependencies = () => ({
  learningMaterialModel: {
    findOne: async () => null,
    updateOne: async () => ({ modifiedCount: 1 }),
  },

  deletionOperationModel: {
    findOne: async () => null,
    create: async () => [],
  },

  materialDeletionAuthorization: {
    getDeletableMaterial: async () => ({}),
  },

  deletionOperationAccess: {
    getOwnedDeletionOperation: async () => ({}),
  },
});

const createTransactionalDependencies = ({
  authorizationError,
  claimError,
  operationCreationError,
  operationLookupError,
  operationLookupResults,
  operationCreationResult,
  claimMatchedCount = 1,
  existingOperation = null,
  operationLookupResult = existingOperation,
} = {}) => {
  const session = {
    transactionStarted: false,
    transactionCommitted: false,
    transactionAborted: false,
    ended: false,

    withTransaction: async (callback) => {
      session.transactionStarted = true;

      try {
        const result = await callback();
        session.transactionCommitted = true;
        return result;
      } catch (error) {
        session.transactionAborted = true;
        throw error;
      }
    },

    endSession: async () => {
      session.ended = true;
    },
  };

  const material = {
    _id: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
    storageReference: "materials/document-123.pdf",
  };

  const deletionOperation = {
    operationId: "operation-123",
    materialId: material._id,
    userId: material.userId,
    status: "PENDING",
  };

  const calls = {
    authorization: 0,
    operationCreation: 0,
    materialClaim: 0,
    operationCreationSession: null,
    materialClaimSession: null,
    claimFilter: null,
    claimUpdate: null,
    operationLookup: 0,
    operationLookupFilter: null,
  };

  const dependencies = {
    learningMaterialModel: {
      findOne: async () => null,

      updateOne: async (filter, update, options) => {
        calls.materialClaim += 1;
        calls.materialClaimSession = options.session;
        calls.claimFilter = filter;
        calls.claimUpdate = update;

        if (claimError) {
          throw claimError;
        }

        return {
          matchedCount: claimMatchedCount,
          modifiedCount: claimMatchedCount,
        };
      },
    },

    deletionOperationModel: {
      findOne: async (filter) => {
        calls.operationLookup += 1;
        calls.operationLookupFilter = filter;

        if (calls.operationLookup === 2 && operationLookupError) {
          throw operationLookupError;
        }

        if (operationLookupResults) {
          return operationLookupResults[calls.operationLookup - 1] ?? null;
        }

        return operationLookupResult;
      },

      create: async (documents, options) => {
        calls.operationCreation += 1;
        calls.operationCreationSession = options.session;

        if (operationCreationError) {
          throw operationCreationError;
        }

        return operationCreationResult === undefined
          ? [deletionOperation]
          : operationCreationResult;
      },
    },

    materialDeletionAuthorization: {
      getDeletableMaterial: async () => {
        calls.authorization += 1;

        if (authorizationError) {
          throw authorizationError;
        }

        return material;
      },
    },

    deletionOperationAccess: {
      getOwnedDeletionOperation: async () => ({}),
    },

    mongooseInstance: {
      startSession: async () => session,
      isValidObjectId: () => true,
    },
  };

  return {
    dependencies,
    session,
    material,
    deletionOperation,
    calls,
  };
};

test("creates orchestration service with valid dependencies", () => {
  const service = createMaterialDeletionOrchestrationService(
    createValidDependencies(),
  );

  assert.equal(typeof service, "object");
});

test("uses default dependencies when none are provided", () => {
  const service = createMaterialDeletionOrchestrationService();

  assert.equal(typeof service, "object");
});

test("rejects an invalid learning material model", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        learningMaterialModel: {},
      }),
    {
      name: "TypeError",
      message: /learningMaterialModel must provide a findOne\(\) method/,
    },
  );
});

test("rejects an invalid deletion operation model", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        deletionOperationModel: {},
      }),
    {
      name: "TypeError",
      message: /deletionOperationModel must provide a findOne\(\) method/,
    },
  );
});

test("rejects an invalid authorization service", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        materialDeletionAuthorization: {},
      }),
    {
      name: "TypeError",
      message:
        /materialDeletionAuthorization must provide a getDeletableMaterial\(\) method/,
    },
  );
});

test("rejects an invalid deletion operation access service", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        deletionOperationAccess: {},
      }),
    {
      name: "TypeError",
      message:
        /deletionOperationAccess must provide a getOwnedDeletionOperation\(\) method/,
    },
  );
});

test("rejects a null learning material model", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        learningMaterialModel: null,
      }),
    {
      name: "TypeError",
      message: "learningMaterialModel must be an object.",
    },
  );
});

test("rejects a learning material model missing updateOne", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        learningMaterialModel: {
          findOne: async () => null,
        },
      }),
    {
      name: "TypeError",
      message: /learningMaterialModel must provide a updateOne\(\) method/,
    },
  );
});

test("rejects a non-function authorization method", () => {
  assert.throws(
    () =>
      createMaterialDeletionOrchestrationService({
        ...createValidDependencies(),
        materialDeletionAuthorization: {
          getDeletableMaterial: true,
        },
      }),
    {
      name: "TypeError",
      message:
        /materialDeletionAuthorization must provide a getDeletableMaterial\(\) method/,
    },
  );
});

test("accepts an injected Mongoose-compatible instance", () => {
  const mongooseInstance = {
    startSession() {},
    isValidObjectId() {
      return true;
    },
  };

  assert.doesNotThrow(() => {
    createMaterialDeletionOrchestrationService({
      mongooseInstance,
    });
  });
});

test("rejects a Mongoose instance without startSession()", () => {
  const mongooseInstance = {};

  assert.throws(
    () => {
      createMaterialDeletionOrchestrationService({
        mongooseInstance,
      });
    },
    {
      name: "TypeError",
      message: "mongooseInstance must provide a startSession() method.",
    },
  );
});

test("creates a deletion operation and claims material in one transaction", async () => {
  const { dependencies, session, deletionOperation, calls } =
    createTransactionalDependencies();

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.requestMaterialDeletion({
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(result, deletionOperation);
  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, true);
  assert.equal(session.transactionAborted, false);

  assert.equal(calls.operationLookup, 1);

  assert.deepEqual(calls.operationLookupFilter, {
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(calls.authorization, 1);
  assert.equal(calls.operationCreation, 1);
  assert.equal(calls.materialClaim, 1);

  assert.equal(calls.operationCreationSession, session);
  assert.equal(calls.materialClaimSession, session);

  assert.equal(calls.claimFilter._id, "507f1f77bcf86cd799439011");
  assert.equal(calls.claimFilter.userId, "507f191e810c19729de860ea");
  assert.deepEqual(calls.claimFilter.processingStatus.$in, [
    "QUEUED",
    "PROCESSING",
    "READY",
    "FAILED",
  ]);
  assert.equal(calls.claimFilter.deletionClaimedAt, null);

  assert.ok(calls.claimUpdate.$set.deletionClaimedAt instanceof Date);
  assert.equal(session.ended, true);
});

test("returns an existing deletion operation without starting another transaction", async () => {
  const existingOperation = {
    operationId: "existing-operation-123",
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
    status: "IN_PROGRESS",
  };

  const { dependencies, session, calls } = createTransactionalDependencies({
    existingOperation,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.requestMaterialDeletion({
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(result, existingOperation);

  assert.equal(calls.operationLookup, 1);
  assert.deepEqual(calls.operationLookupFilter, {
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(calls.authorization, 0);
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);

  assert.equal(session.transactionStarted, false);
  assert.equal(session.ended, false);
});

test("recovers an existing operation after a concurrent duplicate-key conflict", async () => {
  const duplicateKeyError = new MongoServerError({
    ok: 0,
    errmsg: "E11000 duplicate key error",
    code: 11000,
    keyPattern: {
      materialId: 1,
      userId: 1,
    },
    keyValue: {
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    },
  });

  const existingOperation = {
    operationId: "winning-operation-123",
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
    status: "IN_PROGRESS",
  };

  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationError: duplicateKeyError,
    operationLookupResults: [null, existingOperation],
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.requestMaterialDeletion({
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(result, existingOperation);

  assert.equal(calls.operationLookup, 2);
  assert.equal(calls.authorization, 1);
  assert.equal(calls.operationCreation, 1);
  assert.equal(calls.materialClaim, 0);

  assert.equal(session.transactionAborted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.ended, true);

  assert.deepEqual(calls.operationLookupFilter, {
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });
});

test("propagates duplicate-key error when no existing operation is found", async () => {
  const duplicateKeyError = new MongoServerError({
    ok: 0,
    errmsg: "E11000 duplicate key error",
    code: 11000,
    keyPattern: {
      materialId: 1,
      userId: 1,
    },
    keyValue: {
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    },
  });

  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationError: duplicateKeyError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === duplicateKeyError,
  );

  assert.equal(calls.operationLookup, 2);
  assert.equal(session.transactionAborted, true);
  assert.equal(session.ended, true);
});

test("does not recover from an unrelated operationId duplicate-key conflict", async () => {
  const duplicateKeyError = new MongoServerError({
    ok: 0,
    errmsg: "E11000 duplicate key error",
    code: 11000,
    keyPattern: {
      operationId: 1,
    },
    keyValue: {
      operationId: "550e8400-e29b-41d4-a716-446655440000",
    },
  });

  const existingOperation = {
    operationId: "existing-operation",
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
    status: "IN_PROGRESS",
  };

  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationError: duplicateKeyError,
    operationLookupResults: [null, existingOperation],
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === duplicateKeyError,
  );

  assert.equal(calls.operationLookup, 1);
  assert.equal(session.transactionAborted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.ended, true);
});

test("propagates recovery lookup failure after a duplicate-key conflict", async () => {
  const duplicateKeyError = new MongoServerError({
    ok: 0,
    errmsg: "E11000 duplicate key error",
    code: 11000,
    keyPattern: {
      materialId: 1,
      userId: 1,
    },
    keyValue: {
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    },
  });

  const lookupError = new Error("Recovery lookup failed");

  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationError: duplicateKeyError,
    operationLookupError: lookupError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    lookupError,
  );

  assert.equal(calls.operationLookup, 2);
  assert.equal(session.transactionAborted, true);
  assert.equal(session.ended, true);
});

test("aborts transaction when deletion operation creation fails", async () => {
  const creationError = new Error("Operation creation failed");

  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationError: creationError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    creationError,
  );

  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.transactionAborted, true);

  assert.equal(calls.operationCreation, 1);
  assert.equal(calls.operationCreationSession, session);

  assert.equal(calls.materialClaim, 0);
  assert.equal(session.ended, true);
});

test("aborts transaction when deletion operation creation returns no document", async () => {
  const { dependencies, session, calls } = createTransactionalDependencies({
    operationCreationResult: [],
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    {
      message: "Deletion operation could not be created.",
    },
  );

  // Operation creation was attempted.
  assert.equal(calls.operationCreation, 1);

  // Material claim must never execute.
  assert.equal(calls.materialClaim, 0);

  // Transaction must abort.
  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.transactionAborted, true);

  // Session must always be cleaned up.
  assert.equal(session.ended, true);
});

test("aborts transaction when material cannot be claimed", async () => {
  const { dependencies, session, calls } = createTransactionalDependencies({
    claimMatchedCount: 0,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    {
      message: "Material could not be claimed for deletion.",
    },
  );

  assert.equal(calls.operationCreation, 1);
  assert.equal(calls.materialClaim, 1);

  assert.equal(session.transactionCommitted, false);
  assert.equal(session.transactionAborted, true);
  assert.equal(session.ended, true);
});

test("does not start a transaction when material authorization fails", async () => {
  const authorizationError = new Error("Material not found");

  const { dependencies, session, calls } = createTransactionalDependencies({
    authorizationError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    authorizationError,
  );

  assert.equal(calls.authorization, 1);
  assert.equal(session.transactionStarted, false);
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);
  assert.equal(session.ended, false);
});

test("propagates authorization database failure without starting a transaction", async () => {
  const databaseError = new Error(
    "Material authorization database query failed",
  );

  const { dependencies, session, calls } = createTransactionalDependencies({
    authorizationError: databaseError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === databaseError,
  );

  // Authorization was attempted exactly once.
  assert.equal(calls.authorization, 1);

  // No deletion operation or material claim should occur.
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);

  // No transaction or session cleanup should occur.
  assert.equal(session.transactionStarted, false);
  assert.equal(session.ended, false);
});

test("ends the session when the transaction fails", async () => {
  const transactionError = new Error("Transaction failed");

  const { dependencies, session } = createTransactionalDependencies();

  session.withTransaction = async () => {
    session.transactionStarted = true;
    throw transactionError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    transactionError,
  );

  assert.equal(session.ended, true);
});

test("rejects when the deletion transaction returns no result", async () => {
  const { dependencies, session, calls } = createTransactionalDependencies();

  session.withTransaction = async () => {
    session.transactionStarted = true;
    return undefined;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    {
      message: "Material deletion transaction was not completed.",
    },
  );

  assert.equal(session.transactionStarted, true);
  assert.equal(session.ended, true);

  // The transaction callback never executed.
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);
});

test("preserves the transaction error when session cleanup also fails", async () => {
  const transactionError = new Error("Transaction failed");
  const cleanupError = new Error("Session cleanup failed");

  const { dependencies, session } = createTransactionalDependencies();

  let cleanupAttempted = false;

  session.withTransaction = async () => {
    session.transactionStarted = true;
    throw transactionError;
  };

  session.endSession = async () => {
    cleanupAttempted = true;
    session.ended = true;
    throw cleanupError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === transactionError,
  );

  assert.equal(cleanupAttempted, true);
  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.ended, true);
});

test("propagates session cleanup error when transaction succeeds", async () => {
  const cleanupError = new Error("Session cleanup failed");

  const { dependencies, session } = createTransactionalDependencies();

  session.endSession = async () => {
    session.ended = true;
    throw cleanupError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === cleanupError,
  );

  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, true);
  assert.equal(session.transactionAborted, false);
  assert.equal(session.ended, true);
});

test("propagates session creation failure without starting a transaction", async () => {
  const sessionError = new Error("Unable to create MongoDB session");

  const { dependencies, calls } = createTransactionalDependencies();

  dependencies.mongooseInstance.startSession = async () => {
    throw sessionError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    sessionError,
  );

  assert.equal(calls.authorization, 1);
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);
});

test("rejects an invalid session and attempts session cleanup", async () => {
  let cleanupAttempted = false;

  const { dependencies } = createTransactionalDependencies();

  dependencies.mongooseInstance.startSession = async () => ({
    endSession: async () => {
      cleanupAttempted = true;
    },
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    {
      name: "TypeError",
      message: /mongooseSession must provide a withTransaction\(\) method/,
    },
  );

  assert.equal(cleanupAttempted, true);
});

test("retrieves an owned deletion operation through the access service", async () => {
  const operationId = "550e8400-e29b-41d4-a716-446655440000";
  const userId = "507f191e810c19729de860ea";

  const expectedOperation = {
    operationId,
    userId,
    status: "IN_PROGRESS",
  };

  const calls = {
    accessService: 0,
    arguments: null,
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async (
    args,
  ) => {
    calls.accessService += 1;
    calls.arguments = args;

    return expectedOperation;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.getDeletionOperation({
    operationId,
    userId,
  });

  assert.equal(result, expectedOperation);
  assert.equal(calls.accessService, 1);

  assert.deepEqual(calls.arguments, {
    operationId,
    userId,
  });
});

test("propagates invalid operation ID errors from the access service", async () => {
  const validationError = Object.assign(
    new Error("Invalid deletion operation ID."),
    { statusCode: 400 },
  );

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw validationError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.getDeletionOperation({
      operationId: "invalid-id",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === validationError && error.statusCode === 400,
  );
});

test("propagates unauthenticated user errors from the access service", async () => {
  const authenticationError = Object.assign(new Error("Unauthenticated."), {
    statusCode: 401,
  });

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw authenticationError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.getDeletionOperation({
      operationId: "550e8400-e29b-41d4-a716-446655440000",
      userId: "invalid-user-id",
    }),
    (error) => error === authenticationError && error.statusCode === 401,
  );
});

test("propagates the same not-found error for missing or foreign-owned operations", async () => {
  const notFoundError = Object.assign(
    new Error("Deletion operation not found."),
    { statusCode: 404 },
  );

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw notFoundError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.getDeletionOperation({
      operationId: "550e8400-e29b-41d4-a716-446655440000",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === notFoundError && error.statusCode === 404,
  );
});

test("propagates unexpected access service failures", async () => {
  const databaseError = new Error("MongoDB query failed");

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw databaseError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.getDeletionOperation({
      operationId: "550e8400-e29b-41d4-a716-446655440000",
      userId: "507f191e810c19729de860ea",
    }),
    databaseError,
  );
});

test("retrieves deletion status without triggering mutations or cleanup", async () => {
  const expectedOperation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    status: "IN_PROGRESS",
  };

  const calls = {
    materialUpdate: 0,
    operationCreate: 0,
    operationLookup: 0,
    transaction: 0,
    cleanup: 0,
  };

  const dependencies = createValidDependencies();

  dependencies.learningMaterialModel.updateOne = async () => {
    calls.materialUpdate += 1;
  };

  dependencies.deletionOperationModel.findOne = async () => {
    calls.operationLookup += 1;
  };

  dependencies.deletionOperationModel.create = async () => {
    calls.operationCreate += 1;
  };

  dependencies.mongooseInstance = {
    isValidObjectId: () => true,
    startSession: async () => {
      calls.transaction += 1;
    },
  };

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    expectedOperation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.getDeletionOperation({
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(result, expectedOperation);

  assert.equal(calls.materialUpdate, 0);
  assert.equal(calls.operationCreate, 0);
  assert.equal(calls.operationLookup, 0);
  assert.equal(calls.transaction, 0);
  assert.equal(calls.cleanup, 0);
});

// ============================================================
// Step 8.I.8.7.2 — retryMaterialDeletion() tests
// ============================================================

// 1. Accepts an owned operation in RETRY_REQUIRED state.
test("accepts retry for an owned operation in RETRY_REQUIRED state", async () => {
  const operation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "507f191e810c19729de860ea",
    status: "RETRY_REQUIRED",
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    operation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.retryMaterialDeletion({
    operationId: operation.operationId,
    userId: operation.userId,
  });

  assert.equal(result, operation);
});

// 2. Passes operationId and userId to the owner-scoped access service.
test("retrieves the retry operation using the supplied operationId and userId", async () => {
  const operationId = "550e8400-e29b-41d4-a716-446655440000";
  const userId = "507f191e810c19729de860ea";

  const operation = {
    operationId,
    userId,
    status: "RETRY_REQUIRED",
  };

  const calls = {
    count: 0,
    arguments: null,
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async (
    args,
  ) => {
    calls.count += 1;
    calls.arguments = args;

    return operation;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await service.retryMaterialDeletion({
    operationId,
    userId,
  });

  assert.equal(calls.count, 1);

  assert.deepEqual(calls.arguments, {
    operationId,
    userId,
  });
});

// 3. Rejects PENDING operations.
test("rejects retry for an operation in PENDING state", async () => {
  const operation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    status: "PENDING",
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    operation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: operation.operationId,
      userId: "507f191e810c19729de860ea",
    }),
    {
      message:
        "Material deletion cannot be retried in its current state: PENDING.",
      statusCode: 409,
    },
  );
});

// 4. Rejects IN_PROGRESS operations.
test("rejects retry for an operation in IN_PROGRESS state", async () => {
  const operation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    status: "IN_PROGRESS",
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    operation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: operation.operationId,
      userId: "507f191e810c19729de860ea",
    }),
    {
      message:
        "Material deletion cannot be retried in its current state: IN_PROGRESS.",
      statusCode: 409,
    },
  );
});

// 5. Rejects COMPLETED operations.
test("rejects retry for an operation in COMPLETED state", async () => {
  const operation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    status: "COMPLETED",
  };

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    operation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: operation.operationId,
      userId: "507f191e810c19729de860ea",
    }),
    {
      message:
        "Material deletion cannot be retried in its current state: COMPLETED.",
      statusCode: 409,
    },
  );
});

// 6. Propagates invalid operation ID errors.
test("propagates invalid operation ID errors during retry", async () => {
  const validationError = Object.assign(
    new Error("Invalid deletion operation ID."),
    { statusCode: 400 },
  );

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw validationError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: "invalid-id",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === validationError && error.statusCode === 400,
  );
});

// 7. Propagates authentication errors.
test("propagates unauthenticated user errors during retry", async () => {
  const authenticationError = Object.assign(new Error("Unauthenticated."), {
    statusCode: 401,
  });

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw authenticationError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: "550e8400-e29b-41d4-a716-446655440000",
      userId: "invalid-user-id",
    }),
    (error) => error === authenticationError && error.statusCode === 401,
  );
});

// 8. Propagates not-found errors for missing or foreign-owned operations.
test("propagates the same not-found error for missing or foreign-owned operations during retry", async () => {
  const notFoundError = Object.assign(
    new Error("Deletion operation not found."),
    { statusCode: 404 },
  );

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () => {
    throw notFoundError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.retryMaterialDeletion({
      operationId: "550e8400-e29b-41d4-a716-446655440000",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === notFoundError && error.statusCode === 404,
  );
});

test("accepts retry without modifying task progress or worker lease", async () => {
  const operation = {
    operationId: "550e8400-e29b-41d4-a716-446655440000",
    status: "RETRY_REQUIRED",

    tasks: {
      documentChunks: {
        status: "COMPLETED",
        attemptCount: 2,
        completedAt: new Date("2026-12-20T10:00:00.000Z"),
      },
      messages: {
        status: "PENDING",
        attemptCount: 3,
        completedAt: null,
      },
    },

    workerLease: {
      ownerId: "worker-123",
      leaseToken: "00000000-0000-4000-8000-000000000001",
      expiresAt: new Date("2026-12-20T11:00:00.000Z"),
      heartbeatAt: new Date("2026-12-20T10:30:00.000Z"),
      claimVersion: 4,
    },
  };

  const originalOperation = structuredClone(operation);

  const dependencies = createValidDependencies();

  dependencies.deletionOperationAccess.getOwnedDeletionOperation = async () =>
    operation;

  const service = createMaterialDeletionOrchestrationService(dependencies);

  const result = await service.retryMaterialDeletion({
    operationId: operation.operationId,
    userId: "507f191e810c19729de860ea",
  });

  assert.equal(result, operation);
  assert.deepEqual(operation, originalOperation);
});

test("aborts transaction when material claim database operation fails", async () => {
  const claimError = new Error("Material claim database operation failed");

  const { dependencies, session, calls } = createTransactionalDependencies({
    claimError,
  });

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    claimError,
  );

  // Operation creation was attempted before the material claim.
  assert.equal(calls.operationCreation, 1);

  // Material claim was attempted and failed.
  assert.equal(calls.materialClaim, 1);

  // Both operations received the same transaction session.
  assert.equal(calls.operationCreationSession, session);
  assert.equal(calls.materialClaimSession, session);

  // The transaction must abort, not commit.
  assert.equal(session.transactionStarted, true);
  assert.equal(session.transactionCommitted, false);
  assert.equal(session.transactionAborted, true);

  // The MongoDB session must always be cleaned up.
  assert.equal(session.ended, true);
});

test("propagates initial deletion operation lookup failure without starting a transaction", async () => {
  const lookupError = new Error("Initial operation lookup failed");

  const { dependencies, session, calls } = createTransactionalDependencies();

  dependencies.deletionOperationModel.findOne = async (filter) => {
    calls.operationLookup += 1;
    calls.operationLookupFilter = filter;
    throw lookupError;
  };

  const service = createMaterialDeletionOrchestrationService(dependencies);

  await assert.rejects(
    service.requestMaterialDeletion({
      materialId: "507f1f77bcf86cd799439011",
      userId: "507f191e810c19729de860ea",
    }),
    (error) => error === lookupError,
  );

  // Initial lookup was attempted exactly once.
  assert.equal(calls.operationLookup, 1);

  assert.deepEqual(calls.operationLookupFilter, {
    materialId: "507f1f77bcf86cd799439011",
    userId: "507f191e810c19729de860ea",
  });

  // Authorization and transaction must not proceed.
  assert.equal(calls.authorization, 0);
  assert.equal(calls.operationCreation, 0);
  assert.equal(calls.materialClaim, 0);

  assert.equal(session.transactionStarted, false);
  assert.equal(session.ended, false);
});
