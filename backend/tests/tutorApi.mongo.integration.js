import "dotenv/config";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import Conversation from "../src/models/Conversation.js";
import Message from "../src/models/Message.js";
import { createMaterialRouter } from "../src/routes/materials/materialRoutes.js";
import { createTutorController } from "../src/controllers/materials/tutorController.js";
import {
  createTutorPersistenceService,
  TutorPersistenceError,
} from "../src/services/tutorPersistenceService.js";

const TEST_SECRET = "skillforge-tutor-api-integration-secret";

const successfulAIResult = {
  answer: "This is a grounded HTTP integration-test answer.",
  sources: [],
  grounded: true,
  model: "integration-test",
  retrieval: {},
};

const createFixture = () => ({
  userId: new mongoose.Types.ObjectId(),
  otherUserId: new mongoose.Types.ObjectId(),
  materialId: new mongoose.Types.ObjectId(),
});

const createToken = (userId) =>
  jwt.sign({ userId: userId.toString() }, TEST_SECRET, {
    expiresIn: "5m",
  });

const createApp = ({ aiOrchestrator, materialAccessServiceInstance } = {}) => {
  const tutorPersistenceService = createTutorPersistenceService({
    Conversation,
    Message,
    aiOrchestrator,
  });

  const tutorControllerInstance = createTutorController({
    ConversationModel: Conversation,
    materialAccessServiceInstance,
    getTutorPersistenceServiceInstance: () => tutorPersistenceService,
  });

  const app = express();
  app.use(express.json());
  app.use("/api/materials", createMaterialRouter({ tutorControllerInstance }));

  return app;
};

const startServer = async (app) => {
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, () => resolve(instance));
    instance.once("error", reject);
  });

  const { port } = server.address();

  return {
    server,
    baseUrl: `http://127.0.0.1:${port}/api/materials`,
  };
};

const stopServer = (server) =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

const createMaterialAccessService = () => ({
  getReadyMaterial: async ({ materialId }) => ({
    _id: new mongoose.Types.ObjectId(materialId),
    status: "READY",
  }),
});

const cleanupFixture = async ({ userId, materialId }) => {
  const conversations = await Conversation.find({
    userId,
    materialId,
  }).select("_id");

  const conversationIds = conversations.map(({ _id }) => _id);

  if (conversationIds.length) {
    await Message.deleteMany({
      conversationId: { $in: conversationIds },
    });
  }

  await Conversation.deleteMany({ userId, materialId });
};

const postJson = async ({ baseUrl, path, token, body, idempotencyKey }) => {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }

  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  });
};

before(async () => {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured.");
  }

  process.env.JWT_SECRET_DEV = TEST_SECRET;

  await mongoose.connect(process.env.MONGODB_URI);

  assert.equal(
    mongoose.connection.name,
    "test",
    "Integration tests must run against the MongoDB test database.",
  );

  await Promise.all([Conversation.createIndexes(), Message.createIndexes()]);

  console.log("Connected to the SkillForge test database.");
});

after(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
});

test("Tutor HTTP API: real router, authentication, controller and MongoDB persistence", async (t) => {
  await t.test(
    "creates a conversation and persists a question and grounded answer",
    async () => {
      const fixture = createFixture();
      let server;

      try {
        const app = createApp({
          aiOrchestrator: {
            ask: async () => successfulAIResult,
          },
          materialAccessServiceInstance: createMaterialAccessService(),
        });

        const running = await startServer(app);
        server = running.server;

        const token = createToken(fixture.userId);

        const conversationResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations`,
          token,
        });

        assert.equal(conversationResponse.status, 201);

        const conversationBody = await conversationResponse.json();
        assert.equal(conversationBody.success, true);

        const conversationId = conversationBody.data.conversation.id;
        assert.ok(conversationId);

        const idempotencyKey = `http-${new mongoose.Types.ObjectId()}`;
        const question = "Explain this concept through the Tutor API.";

        const askResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/ask`,
          token,
          body: { conversationId, question },
          idempotencyKey,
        });

        assert.equal(askResponse.status, 200);

        const askBody = await askResponse.json();

        assert.equal(askBody.success, true);
        assert.equal(askBody.data.conversationId, conversationId);
        assert.equal(askBody.data.userMessage.content, question);
        assert.equal(askBody.data.userMessage.status, "COMPLETED");
        assert.equal(
          askBody.data.assistantMessage.content,
          successfulAIResult.answer,
        );
        assert.equal(askBody.data.assistantMessage.role, "assistant");
        assert.equal(askBody.data.grounded, true);
        assert.equal(askBody.data.replayed, false);

        const storedMessages = await Message.find({
          conversationId,
          userId: fixture.userId,
        }).sort({ createdAt: 1 });

        assert.equal(storedMessages.length, 2);
        assert.equal(storedMessages[0].role, "user");
        assert.equal(storedMessages[1].role, "assistant");

        // Same key and same question must replay, not generate another answer.
        const replayResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/ask`,
          token,
          body: { conversationId, question },
          idempotencyKey,
        });

        assert.equal(replayResponse.status, 200);

        const replayBody = await replayResponse.json();
        assert.equal(replayBody.data.replayed, true);

        assert.equal(
          await Message.countDocuments({
            conversationId,
            userId: fixture.userId,
          }),
          2,
        );
      } finally {
        if (server) await stopServer(server);
        await cleanupFixture(fixture);
      }
    },
  );

  await t.test("rejects a conversation belonging to another user", async () => {
    const fixture = createFixture();
    let server;

    try {
      const conversation = await Conversation.create({
        userId: fixture.userId,
        materialId: fixture.materialId,
        status: "ACTIVE",
      });

      const app = createApp({
        aiOrchestrator: {
          ask: async () => successfulAIResult,
        },
        materialAccessServiceInstance: createMaterialAccessService(),
      });

      const running = await startServer(app);
      server = running.server;

      const response = await postJson({
        baseUrl: running.baseUrl,
        path: `/${fixture.materialId}/tutor/ask`,
        token: createToken(fixture.otherUserId),
        body: {
          conversationId: conversation._id.toString(),
          question: "Try to access another user's conversation.",
        },
        idempotencyKey: `security-${new mongoose.Types.ObjectId()}`,
      });

      assert.equal(response.status, 404);

      const body = await response.json();
      assert.equal(body.success, false);
      assert.equal(body.message, "The requested conversation was not found.");

      assert.equal(
        await Message.countDocuments({
          conversationId: conversation._id,
        }),
        0,
      );
    } finally {
      if (server) await stopServer(server);
      await cleanupFixture(fixture);
    }
  });

  await t.test(
    "retries a failed request using the original learner message",
    async () => {
      const fixture = createFixture();
      let server;
      let aiCalls = 0;

      try {
        const app = createApp({
          aiOrchestrator: {
            ask: async () => {
              aiCalls += 1;

              if (aiCalls === 1) {
                throw new TutorPersistenceError(
                  "REQUEST_FAILED",
                  "The tutor request could not be completed.",
                  { retryable: true },
                );
              }

              return successfulAIResult;
            },
          },
          materialAccessServiceInstance: createMaterialAccessService(),
        });

        const running = await startServer(app);
        server = running.server;

        const token = createToken(fixture.userId);

        const conversationResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations`,
          token,
        });

        assert.equal(conversationResponse.status, 201);

        const { data } = await conversationResponse.json();
        const conversationId = data.conversation.id;
        const question = "Retry this question safely.";
        const idempotencyKey = `retry-${new mongoose.Types.ObjectId()}`;

        const firstResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/ask`,
          token,
          body: { conversationId, question },
          idempotencyKey,
        });

        assert.equal(firstResponse.status, 503);

        const failedMessage = await Message.findOne({
          userId: fixture.userId,
          conversationId,
          role: "user",
          idempotencyKey,
        });

        assert.ok(failedMessage);
        assert.equal(failedMessage.status, "FAILED");

        const retryResponse = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/ask`,
          token,
          body: { conversationId, question },
          idempotencyKey,
        });

        assert.equal(retryResponse.status, 200);

        const retryBody = await retryResponse.json();
        assert.equal(
          retryBody.data.userMessage.id,
          failedMessage._id.toString(),
        );
        assert.equal(retryBody.data.userMessage.status, "COMPLETED");
        assert.equal(retryBody.data.replayed, false);
        assert.equal(aiCalls, 2);

        assert.equal(
          await Message.countDocuments({
            userId: fixture.userId,
            conversationId,
            role: "user",
            idempotencyKey,
          }),
          1,
        );

        assert.equal(
          await Message.countDocuments({
            userId: fixture.userId,
            conversationId,
            role: "assistant",
            replyToMessageId: failedMessage._id,
          }),
          1,
        );
      } finally {
        if (server) await stopServer(server);
        await cleanupFixture(fixture);
      }
    },
  );
});
