import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import { createTutorController } from "../src/controllers/materials/tutorController.js";

const MATERIAL_ID = new mongoose.Types.ObjectId().toString();
const USER_ID = new mongoose.Types.ObjectId().toString();
const CONVERSATION_ID = new mongoose.Types.ObjectId().toString();

const createResponse = () => ({
  statusCode: null,
  body: null,

  status(code) {
    this.statusCode = code;
    return this;
  },

  json(payload) {
    this.body = payload;
    return this;
  },
});

const createRequest = ({
  materialId = MATERIAL_ID,
  userId = USER_ID,
  body = {},
  idempotencyKey = "test-idempotency-key",
} = {}) => ({
  params: { id: materialId },
  userId,
  body,
  idempotencyKey,
});

const createDependencies = ({
  accessError = null,
  tutorError = null,
  tutorResult,
} = {}) => {
  const calls = [];

  const materialAccessServiceInstance = {
    async getReadyMaterial(input) {
      calls.push({ operation: "access", input });

      if (accessError) throw accessError;

      return {
        _id: input.materialId,
        processingStatus: "READY",
      };
    },
  };

  const ConversationModel = {
    async create(input) {
      calls.push({ operation: "createConversation", input });

      return {
        _id: CONVERSATION_ID,
        materialId: input.materialId,
        title: input.title,
        status: input.status,
        createdAt: new Date("2026-12-02T10:00:00.000Z"),
        updatedAt: new Date("2026-12-02T10:00:00.000Z"),
      };
    },
  };

  const tutorPersistenceService = {
    async ask(input) {
      calls.push({ operation: "ask", input });

      if (tutorError) throw tutorError;

      return tutorResult;
    },
  };

  const controller = createTutorController({
    ConversationModel,
    materialAccessServiceInstance,
    getTutorPersistenceServiceInstance: () => tutorPersistenceService,
  });

  return { controller, calls };
};

const createTutorResult = () => {
  const userMessageId = new mongoose.Types.ObjectId();
  const assistantMessageId = new mongoose.Types.ObjectId();

  return {
    conversationId: CONVERSATION_ID,
    userMessage: {
      _id: userMessageId,
      role: "user",
      content: "Explain closures.",
      status: "COMPLETED",
      sources: [],
      createdAt: new Date("2026-12-02T10:00:00.000Z"),
      idempotencyKey: "must-not-leak",
    },
    assistantMessage: {
      _id: assistantMessageId,
      role: "assistant",
      content: "A closure retains access to its lexical scope.",
      status: "COMPLETED",
      sources: [{ chunkId: "chunk-1" }],
      createdAt: new Date("2026-12-02T10:00:01.000Z"),
      errorCode: "must-not-leak",
    },
    replayed: false,
    grounded: true,
    model: { provider: "openai", name: "test-model" },
    retrieval: {
      retrievedChunkCount: 3,
      contextChunkCount: 2,
      contextCharacters: 250,
    },
  };
};

test("creates a conversation for an authenticated user and READY material", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.createConversation(createRequest(), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.conversation.id, CONVERSATION_ID);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].operation, "access");
  assert.equal(calls[0].input.userId, USER_ID);
  assert.equal(calls[1].operation, "createConversation");
  assert.equal(calls[1].input.userId, USER_ID);
  assert.equal(calls[1].input.materialId, MATERIAL_ID);
});

test("does not create a conversation when material access fails", async () => {
  const error = new Error("Material is not ready for learning.");
  error.statusCode = 409;

  const { controller, calls } = createDependencies({
    accessError: error,
  });

  const res = createResponse();

  await controller.createConversation(createRequest(), res);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.success, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, "access");
});

test("returns 401 when conversation creation has no authenticated user", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.createConversation(createRequest({ userId: null }), res);

  assert.equal(res.statusCode, 401);
  assert.equal(calls.length, 0);
});

test("submits a question using authenticated identity and idempotency key", async () => {
  const { controller, calls } = createDependencies({
    tutorResult: createTutorResult(),
  });

  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      },
      idempotencyKey: "request-123",
    }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.replayed, false);
  assert.equal(res.body.data.grounded, true);

  const askCall = calls.find((call) => call.operation === "ask");

  assert.deepEqual(askCall.input, {
    userId: USER_ID,
    materialId: MATERIAL_ID,
    conversationId: CONVERSATION_ID,
    question: "Explain closures.",
    idempotencyKey: "request-123",
  });

  assert.equal(
    Object.hasOwn(res.body.data.userMessage, "idempotencyKey"),
    false,
  );

  assert.equal(
    Object.hasOwn(res.body.data.assistantMessage, "errorCode"),
    false,
  );
});

test("returns 400 for an invalid conversation ID", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: "not-an-object-id",
        question: "Explain closures.",
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("returns 400 for an empty question", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: CONVERSATION_ID,
        question: "   ",
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("returns 400 when the idempotency key is missing", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      },
      idempotencyKey: null,
    }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("maps persistence errors to safe HTTP responses", async () => {
  const error = new Error(
    "This idempotency key was already used for a different question.",
  );
  error.code = "IDEMPOTENCY_KEY_REUSED";

  const { controller, calls } = createDependencies({
    tutorError: error,
  });

  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, error.message);
  assert.equal(calls.length, 1);
});

test("maps missing OpenAI configuration to 503", async () => {
  const error = new Error("The AI service is not configured.");
  error.code = "LLM_CONFIGURATION_ERROR";

  const { controller } = createDependencies({
    tutorError: error,
  });

  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      body: {
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.message, error.message);
});

test("returns 401 when asking a question without authentication", async () => {
  const { controller, calls } = createDependencies();
  const res = createResponse();

  await controller.askQuestion(
    createRequest({
      userId: null,
      body: {
        conversationId: CONVERSATION_ID,
        question: "Explain closures.",
      },
    }),
    res,
  );

  assert.equal(res.statusCode, 401);
  assert.equal(calls.length, 0);
});
