import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";

import { authMiddleware } from "../src/middleware/authMiddleware.js";
import { createMaterialDeletionAuthorizationService } from "../src/services/materialDeletionAuthorizationService.js";

const SECRET = "skillforge-deletion-integration-test-secret";

const OWNER_ID = "507f1f77bcf86cd799439011";
const OTHER_USER_ID = "507f1f77bcf86cd799439014";
const MATERIAL_ID = "507f1f77bcf86cd799439012";
const MISSING_MATERIAL_ID = "507f1f77bcf86cd799439015";

let server;
let baseUrl;
let currentMaterial;
let modelCalls;

const learningMaterialModel = {
  async findOne(filter) {
    modelCalls.push(filter);

    if (
      currentMaterial &&
      String(currentMaterial._id) === String(filter._id) &&
      String(currentMaterial.userId) === String(filter.userId)
    ) {
      return currentMaterial;
    }

    return null;
  },
};

const deletionAuthorizationService = createMaterialDeletionAuthorizationService(
  {
    learningMaterialModel,
  },
);

function createToken(userId = OWNER_ID) {
  return jwt.sign({ userId }, SECRET, { expiresIn: "5m" });
}

function authHeaders(userId = OWNER_ID) {
  return {
    Authorization: `Bearer ${createToken(userId)}`,
    "Content-Type": "application/json",
  };
}

before(async () => {
  process.env.JWT_SECRET_DEV = SECRET;

  const app = express();
  app.use(express.json());

  // Test-only HTTP boundary. This is deliberately not a production route.
  app.delete("/api/materials/:id", authMiddleware, async (req, res) => {
    try {
      const material = await deletionAuthorizationService.getDeletableMaterial({
        materialId: req.params.id,
        userId: req.userId,
      });

      return res.status(200).json({
        authorized: true,
        materialId: String(material._id),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        message: error.message,
      });
    }
  });

  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
});

test("rejects a deletion request without an authorization header", async () => {
  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`, {
    method: "DELETE",
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    message: "Authorization header is missing",
  });
});

test("rejects a deletion request with an invalid JWT", async () => {
  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`, {
    method: "DELETE",
    headers: {
      Authorization: "Bearer invalid-token",
    },
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    message: "Invalid or expired token",
  });
});

test("allows the authenticated owner to pass the deletion authorization boundary", async () => {
  modelCalls = [];
  currentMaterial = {
    _id: MATERIAL_ID,
    userId: OWNER_ID,
    processingStatus: "READY",
  };

  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`, {
    method: "DELETE",
    headers: authHeaders(),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authorized: true,
    materialId: MATERIAL_ID,
  });

  assert.deepEqual(modelCalls, [
    {
      _id: MATERIAL_ID,
      userId: OWNER_ID,
    },
  ]);
});

test("does not allow a caller to override JWT identity through the request body", async () => {
  modelCalls = [];
  currentMaterial = {
    _id: MATERIAL_ID,
    userId: OTHER_USER_ID,
    processingStatus: "READY",
  };

  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`, {
    method: "DELETE",
    headers: authHeaders(OWNER_ID),
    body: JSON.stringify({
      userId: OTHER_USER_ID,
    }),
  });

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    message: "Material not found.",
  });

  assert.deepEqual(modelCalls, [
    {
      _id: MATERIAL_ID,
      userId: OWNER_ID,
    },
  ]);
});

test("returns the same 404 response for a foreign-owned and nonexistent material", async () => {
  currentMaterial = {
    _id: MATERIAL_ID,
    userId: OTHER_USER_ID,
    processingStatus: "READY",
  };

  const foreignResponse = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}`,
    {
      method: "DELETE",
      headers: authHeaders(OWNER_ID),
    },
  );

  const foreignBody = await foreignResponse.json();

  currentMaterial = null;

  const missingResponse = await fetch(
    `${baseUrl}/api/materials/${MISSING_MATERIAL_ID}`,
    {
      method: "DELETE",
      headers: authHeaders(OWNER_ID),
    },
  );

  const missingBody = await missingResponse.json();

  assert.equal(foreignResponse.status, 404);
  assert.equal(missingResponse.status, 404);
  assert.deepEqual(foreignBody, missingBody);
  assert.deepEqual(foreignBody, {
    message: "Material not found.",
  });
});

test("rejects a material that is still UPLOADING", async () => {
  currentMaterial = {
    _id: MATERIAL_ID,
    userId: OWNER_ID,
    processingStatus: "UPLOADING",
  };

  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`, {
    method: "DELETE",
    headers: authHeaders(),
  });

  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    message: "Material cannot be deleted in its current state.",
  });
});
