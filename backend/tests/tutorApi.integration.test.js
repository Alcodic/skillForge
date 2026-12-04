import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";

import { createMaterialRouter } from "../src/routes/materials/materialRoutes.js";

const SECRET = "skillforge-tutor-integration-test-secret";
const USER_ID = "507f1f77bcf86cd799439011";
const MATERIAL_ID = "507f1f77bcf86cd799439012";
const CONVERSATION_ID = "507f1f77bcf86cd799439013";

let server;
let baseUrl;

const controllerCalls = {
  createConversation: [],
  askQuestion: [],
  getConversations: [],
  getConversationMessages: [],
};

const tutorControllerInstance = {
  createConversation: async (req, res) => {
    controllerCalls.createConversation.push({
      userId: req.userId,
      materialId: req.params.id,
    });

    return res.status(201).json({
      success: true,
      data: {
        userId: req.userId,
        materialId: req.params.id,
      },
    });
  },

  askQuestion: async (req, res) => {
    controllerCalls.askQuestion.push({
      userId: req.userId,
      materialId: req.params.id,
      idempotencyKey: req.idempotencyKey,
      body: req.body,
    });

    return res.status(200).json({
      success: true,
      data: {
        userId: req.userId,
        materialId: req.params.id,
        idempotencyKey: req.idempotencyKey,
      },
    });
  },

  getConversations: async (req, res) => {
    controllerCalls.getConversations.push({
      userId: req.userId,
      materialId: req.params.id,
    });

    return res.status(200).json({
      success: true,
      data: {
        conversations: [],
      },
    });
  },

  getConversationMessages: async (req, res) => {
    controllerCalls.getConversationMessages.push({
      userId: req.userId,
      materialId: req.params.id,
      conversationId: req.params.conversationId,
    });

    return res.status(200).json({
      success: true,
      data: {
        messages: [],
      },
    });
  },
};

const createToken = (userId = USER_ID) =>
  jwt.sign({ userId }, SECRET, { expiresIn: "5m" });

const authHeaders = () => ({
  Authorization: `Bearer ${createToken()}`,
});

const resetControllerCalls = () => {
  for (const calls of Object.values(controllerCalls)) {
    calls.length = 0;
  }
};

before(async () => {
  process.env.JWT_SECRET_DEV = SECRET;

  const app = express();

  app.use(express.json());

  app.use("/api/materials", createMaterialRouter({ tutorControllerInstance }));

  server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, "127.0.0.1");

    instance.once("listening", () => resolve(instance));
    instance.once("error", reject);
  });

  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (!server) return;

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});

test("rejects conversation creation without authentication", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations`,
    { method: "POST" },
  );

  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, "Authorization header is missing");
  assert.equal(controllerCalls.createConversation.length, 0);
});

test("creates a conversation through the authenticated HTTP route", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations`,
    {
      method: "POST",
      headers: authHeaders(),
    },
  );

  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.success, true);
  assert.equal(body.data.userId, USER_ID);
  assert.equal(body.data.materialId, MATERIAL_ID);

  assert.equal(controllerCalls.createConversation.length, 1);
  assert.deepEqual(controllerCalls.createConversation[0], {
    userId: USER_ID,
    materialId: MATERIAL_ID,
  });
});

test("rejects question submission without authentication", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/ask`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "request-001",
      },
      body: JSON.stringify({
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      }),
    },
  );

  assert.equal(response.status, 401);
  assert.equal(controllerCalls.askQuestion.length, 0);
});

test("rejects question submission without an idempotency key", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/ask`,
    {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      }),
    },
  );

  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Idempotency-Key header is required.");
  assert.equal(controllerCalls.askQuestion.length, 0);
});

test("rejects an idempotency key longer than 128 characters", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/ask`,
    {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Content-Type": "application/json",
        "Idempotency-Key": "x".repeat(129),
      },
      body: JSON.stringify({
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      }),
    },
  );

  assert.equal(response.status, 400);
  assert.equal(controllerCalls.askQuestion.length, 0);
});

test("passes authenticated identity and idempotency key to the ask controller", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/ask`,
    {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Content-Type": "application/json",
        "Idempotency-Key": "request-002",
      },
      body: JSON.stringify({
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      }),
    },
  );

  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.userId, USER_ID);
  assert.equal(body.data.materialId, MATERIAL_ID);
  assert.equal(body.data.idempotencyKey, "request-002");

  assert.equal(controllerCalls.askQuestion.length, 1);

  assert.deepEqual(controllerCalls.askQuestion[0], {
    userId: USER_ID,
    materialId: MATERIAL_ID,
    idempotencyKey: "request-002",
    body: {
      conversationId: CONVERSATION_ID,
      question: "Explain closures.",
    },
  });
});

test("rejects an invalid JWT before reaching the Tutor controller", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations`,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid-token",
      },
    },
  );

  assert.equal(response.status, 401);
  assert.equal(controllerCalls.createConversation.length, 0);
});

test("keeps the existing material detail route registered and protected", async () => {
  const response = await fetch(`${baseUrl}/api/materials/${MATERIAL_ID}`);

  assert.equal(response.status, 401);
});

// GET conversations

test("rejects conversation history retrieval without authentication", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations`,
  );

  assert.equal(response.status, 401);
  assert.equal(controllerCalls.getConversations.length, 0);
});

test("retrieves conversations through the authenticated HTTP route", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations`,
    {
      headers: authHeaders(),
    },
  );

  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.deepEqual(body.data.conversations, []);

  assert.equal(controllerCalls.getConversations.length, 1);
  assert.deepEqual(controllerCalls.getConversations[0], {
    userId: USER_ID,
    materialId: MATERIAL_ID,
  });
});

// GET conversation messages

test("rejects conversation message retrieval without authentication", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations/${CONVERSATION_ID}/messages`,
  );

  assert.equal(response.status, 401);
  assert.equal(controllerCalls.getConversationMessages.length, 0);
});

test("retrieves conversation messages through the authenticated HTTP route", async () => {
  resetControllerCalls();

  const response = await fetch(
    `${baseUrl}/api/materials/${MATERIAL_ID}/tutor/conversations/${CONVERSATION_ID}/messages`,
    {
      headers: authHeaders(),
    },
  );

  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.deepEqual(body.data.messages, []);

  assert.equal(controllerCalls.getConversationMessages.length, 1);
  assert.deepEqual(controllerCalls.getConversationMessages[0], {
    userId: USER_ID,
    materialId: MATERIAL_ID,
    conversationId: CONVERSATION_ID,
  });
});
