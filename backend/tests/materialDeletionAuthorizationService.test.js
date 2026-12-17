import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import { createMaterialDeletionAuthorizationService } from "../src/services/materialDeletionAuthorizationService.js";

const MATERIAL_ID = new mongoose.Types.ObjectId().toString();
const USER_ID = new mongoose.Types.ObjectId().toString();
const OTHER_USER_ID = new mongoose.Types.ObjectId().toString();

const createDependencies = ({
  materialExists = true,
  processingStatus = "READY",
  databaseError = null,
} = {}) => {
  const calls = [];

  const learningMaterialModel = {
    async findOne(filter) {
      calls.push(filter);

      if (databaseError) {
        throw databaseError;
      }

      if (!materialExists || filter.userId !== USER_ID) {
        return null;
      }

      return {
        _id: MATERIAL_ID,
        userId: USER_ID,
        title: "JavaScript Fundamentals",
        processingStatus,
      };
    },
  };

  return {
    calls,
    service: createMaterialDeletionAuthorizationService({
      learningMaterialModel,
    }),
  };
};

// 1. Successfully returns an owned READY material.
test("returns an owned material when its status is READY", async () => {
  const { service, calls } = createDependencies();

  const material = await service.getDeletableMaterial({
    materialId: MATERIAL_ID,
    userId: USER_ID,
  });

  assert.equal(material._id, MATERIAL_ID);
  assert.equal(material.userId, USER_ID);
  assert.equal(material.processingStatus, "READY");

  assert.deepEqual(calls, [
    {
      _id: MATERIAL_ID,
      userId: USER_ID,
    },
  ]);
});

// 2. Rejects invalid material IDs before querying MongoDB.
test("rejects an invalid material ID without querying MongoDB", async () => {
  const { service, calls } = createDependencies();

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: "invalid-material-id",
      userId: USER_ID,
    }),
    {
      message: "Invalid material ID.",
      statusCode: 400,
    },
  );

  assert.equal(calls.length, 0);
});

// 3. Rejects invalid authenticated user IDs.
test("rejects a missing or invalid user ID without querying MongoDB", async () => {
  const { service, calls } = createDependencies();

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: "invalid-user-id",
    }),
    {
      message: "Unauthenticated.",
      statusCode: 401,
    },
  );

  assert.equal(calls.length, 0);
});

// 4. Enforces ownership in the MongoDB query.
test("queries MongoDB using both material ID and authenticated user ID", async () => {
  const { service, calls } = createDependencies();

  await service.getDeletableMaterial({
    materialId: MATERIAL_ID,
    userId: USER_ID,
  });

  assert.deepEqual(calls[0], {
    _id: MATERIAL_ID,
    userId: USER_ID,
  });
});

// 5. Returns 404 when the material does not exist.
test("returns 404 when the material does not exist", async () => {
  const { service, calls } = createDependencies({
    materialExists: false,
  });

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: USER_ID,
    }),
    {
      message: "Material not found.",
      statusCode: 404,
    },
  );

  assert.equal(calls.length, 1);
});

// 6. Denies access to a material owned by another user.
test("returns 404 when another user requests an existing material", async () => {
  const { service, calls } = createDependencies();

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: OTHER_USER_ID,
    }),
    {
      message: "Material not found.",
      statusCode: 404,
    },
  );

  assert.deepEqual(calls, [
    {
      _id: MATERIAL_ID,
      userId: OTHER_USER_ID,
    },
  ]);
});

// 7. Allows every approved deletion state.
for (const status of ["QUEUED", "PROCESSING", "READY", "FAILED"]) {
  test(`allows deletion authorization for ${status} materials`, async () => {
    const { service } = createDependencies({
      processingStatus: status,
    });

    const material = await service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: USER_ID,
    });

    assert.equal(material.processingStatus, status);
  });
}

// 8. Rejects UPLOADING because it is not an approved deletion state.
test("rejects a material with UPLOADING status", async () => {
  const { service } = createDependencies({
    processingStatus: "UPLOADING",
  });

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: USER_ID,
    }),
    {
      message: "Material cannot be deleted in its current state.",
      statusCode: 409,
    },
  );
});

// 9. Propagates unexpected database errors.
test("propagates unexpected MongoDB errors", async () => {
  const databaseError = new Error("MongoDB connection failed");

  const { service } = createDependencies({
    databaseError,
  });

  await assert.rejects(
    service.getDeletableMaterial({
      materialId: MATERIAL_ID,
      userId: USER_ID,
    }),
    (error) => error === databaseError,
  );
});
