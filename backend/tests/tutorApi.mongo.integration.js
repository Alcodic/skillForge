// tutorApi.mongo.integration.js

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
  otherMaterialId: new mongoose.Types.ObjectId(),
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

const cleanupFixture = async ({ userId, materialId, otherMaterialId }) => {
  const materialIds = [materialId, otherMaterialId].filter(Boolean);

  const conversations = await Conversation.find({
    userId,
    materialId: { $in: materialIds },
  }).select("_id");

  const conversationIds = conversations.map(({ _id }) => _id);

  if (conversationIds.length) {
    await Message.deleteMany({
      conversationId: { $in: conversationIds },
    });
  }

  await Conversation.deleteMany({
    userId,
    materialId: { $in: materialIds },
  });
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

const getJson = async ({ baseUrl, path, token }) =>
  fetch(`${baseUrl}${path}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

// Supports the collection response whether the controller exposes
// the array directly under data or under a named collection property.
const getResponseCollection = (body, collectionName) => {
  const data = body?.data;

  if (Array.isArray(data)) {
    return data;
  }

  if (Array.isArray(data?.[collectionName])) {
    return data[collectionName];
  }

  if (Array.isArray(data?.items)) {
    return data.items;
  }

  return null;
};

const getResourceId = (resource) =>
  resource?.id?.toString() ?? resource?._id?.toString();

const createConversationThroughApi = async ({ baseUrl, materialId, token }) => {
  const response = await postJson({
    baseUrl,
    path: `/${materialId}/tutor/conversations`,
    token,
  });

  assert.equal(response.status, 201);

  const body = await response.json();

  assert.equal(body.success, true);

  const conversationId = body.data.conversation.id;

  assert.ok(conversationId);

  return conversationId;
};

const askQuestionThroughApi = async ({
  baseUrl,
  materialId,
  conversationId,
  token,
  question,
}) => {
  return postJson({
    baseUrl,
    path: `/${materialId}/tutor/ask`,
    token,
    body: {
      conversationId,
      question,
    },
    idempotencyKey: `http-${new mongoose.Types.ObjectId()}`,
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

  //adding new test

  await t.test(
    "handles a classified provider connection failure through HTTP and MongoDB",
    async () => {
      const fixture = createFixture();
      let server;

      const providerError = new Error("Sensitive internal connection details");
      providerError.code = "LLM_CONNECTION_ERROR";
      providerError.retryable = true;

      try {
        const app = createApp({
          aiOrchestrator: {
            ask: async () => {
              throw providerError;
            },
          },
          materialAccessServiceInstance: createMaterialAccessService(),
        });

        const running = await startServer(app);
        server = running.server;

        const token = createToken(fixture.userId);
        const conversationId = await createConversationThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          token,
        });

        const question = "Explain the material to me.";
        const idempotencyKey = `provider-failure-${new mongoose.Types.ObjectId()}`;

        const response = await postJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/ask`,
          token,
          body: { conversationId, question },
          idempotencyKey,
        });

        const body = await response.json();

        const failedMessage = await Message.findOne({
          userId: fixture.userId,
          conversationId,
          role: "user",
          idempotencyKey,
        });

        assert.ok(failedMessage);
        assert.equal(failedMessage.content, question);
        assert.equal(failedMessage.status, "FAILED");
        assert.equal(failedMessage.errorCode, "LLM_CONNECTION_ERROR");

        assert.equal(
          await Message.countDocuments({
            userId: fixture.userId,
            conversationId,
            role: "assistant",
          }),
          0,
        );

        assert.equal(response.status, 503);
        assert.equal(body.success, false);
        assert.equal(body.retryable, true);
        assert.equal(
          JSON.stringify(body).includes(
            "Sensitive internal connection details",
          ),
          false,
        );
      } finally {
        if (server) await stopServer(server);
        await cleanupFixture(fixture);
      }
    },
  );

  await t.test(
    "retrieves conversation history from MongoDB in chronological order and excludes incomplete messages",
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

        const conversationId = await createConversationThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          token,
        });

        const firstQuestion = "What is the first question?";
        const secondQuestion = "What is the second question?";

        const firstAskResponse = await askQuestionThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          conversationId,
          token,
          question: firstQuestion,
        });

        assert.equal(firstAskResponse.status, 200);

        const secondAskResponse = await askQuestionThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          conversationId,
          token,
          question: secondQuestion,
        });

        assert.equal(secondAskResponse.status, 200);

        // Add incomplete messages directly to MongoDB.
        // They must not be exposed by the completed-message history endpoint.
        await Message.create([
          {
            userId: fixture.userId,
            conversationId,
            role: "user",
            content: "This message is still pending.",
            status: "PENDING",
            idempotencyKey: `pending-${new mongoose.Types.ObjectId()}`,
          },
          {
            userId: fixture.userId,
            conversationId,
            role: "user",
            content: "This message previously failed.",
            status: "FAILED",
            idempotencyKey: `failed-${new mongoose.Types.ObjectId()}`,
          },
        ]);

        const conversationsResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations`,
          token,
        });

        assert.equal(conversationsResponse.status, 200);

        const conversationsBody = await conversationsResponse.json();

        assert.equal(conversationsBody.success, true);

        const conversations = getResponseCollection(
          conversationsBody,
          "conversations",
        );

        assert.ok(
          conversations,
          "Expected the conversations endpoint to return a conversation array.",
        );

        assert.equal(conversations.length, 1);
        assert.equal(getResourceId(conversations[0]), conversationId);

        const messagesResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations/${conversationId}/messages`,
          token,
        });

        assert.equal(messagesResponse.status, 200);

        const messagesBody = await messagesResponse.json();

        assert.equal(messagesBody.success, true);

        const messages = getResponseCollection(messagesBody, "messages");

        assert.ok(
          messages,
          "Expected the messages endpoint to return a messages array.",
        );

        assert.equal(messages.length, 4);

        assert.deepEqual(
          messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
          [
            {
              role: "user",
              content: firstQuestion,
            },
            {
              role: "assistant",
              content: successfulAIResult.answer,
            },
            {
              role: "user",
              content: secondQuestion,
            },
            {
              role: "assistant",
              content: successfulAIResult.answer,
            },
          ],
        );

        assert.ok(
          messages.every((message) => message.status === "COMPLETED"),
          "History must expose only completed messages.",
        );

        assert.ok(
          messages.every(
            (message) =>
              message.content !== "This message is still pending." &&
              message.content !== "This message previously failed.",
          ),
        );

        // Verify the records really exist in MongoDB, even though the API
        // correctly excludes the incomplete records from conversation history.
        assert.equal(
          await Message.countDocuments({
            conversationId,
            userId: fixture.userId,
            status: "PENDING",
          }),
          1,
        );

        assert.equal(
          await Message.countDocuments({
            conversationId,
            userId: fixture.userId,
            status: "FAILED",
          }),
          1,
        );
      } finally {
        if (server) await stopServer(server);
        await cleanupFixture(fixture);
      }
    },
  );

  await t.test(
    "isolates conversation and message history by authenticated user and material",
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

        const userToken = createToken(fixture.userId);
        const otherUserToken = createToken(fixture.otherUserId);

        // Create one conversation for the primary material.
        const primaryConversationId = await createConversationThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          token: userToken,
        });

        const primaryAskResponse = await askQuestionThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.materialId,
          conversationId: primaryConversationId,
          token: userToken,
          question: "This belongs to the primary material.",
        });

        assert.equal(primaryAskResponse.status, 200);

        // Create another conversation for the same user but a different material.
        const otherMaterialConversationId = await createConversationThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.otherMaterialId,
          token: userToken,
        });

        const otherMaterialAskResponse = await askQuestionThroughApi({
          baseUrl: running.baseUrl,
          materialId: fixture.otherMaterialId,
          conversationId: otherMaterialConversationId,
          token: userToken,
          question: "This belongs to another material.",
        });

        assert.equal(otherMaterialAskResponse.status, 200);

        // The primary material's conversation list must not include
        // the same user's conversation from another material.
        const primaryListResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations`,
          token: userToken,
        });

        assert.equal(primaryListResponse.status, 200);

        const primaryListBody = await primaryListResponse.json();
        assert.equal(primaryListBody.success, true);

        const primaryConversations = getResponseCollection(
          primaryListBody,
          "conversations",
        );

        assert.ok(primaryConversations);
        assert.equal(primaryConversations.length, 1);
        assert.equal(
          getResourceId(primaryConversations[0]),
          primaryConversationId,
        );

        // A conversation belonging to another material must not be
        // retrievable through the primary material's route.
        const wrongMaterialResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations/${otherMaterialConversationId}/messages`,
          token: userToken,
        });

        assert.equal(wrongMaterialResponse.status, 404);

        const wrongMaterialBody = await wrongMaterialResponse.json();
        assert.equal(wrongMaterialBody.success, false);

        // Another authenticated user must not see the primary user's
        // conversations in their own conversation list.
        const otherUserListResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations`,
          token: otherUserToken,
        });

        assert.equal(otherUserListResponse.status, 200);

        const otherUserListBody = await otherUserListResponse.json();
        assert.equal(otherUserListBody.success, true);

        const otherUserConversations = getResponseCollection(
          otherUserListBody,
          "conversations",
        );

        assert.ok(otherUserConversations);
        assert.equal(otherUserConversations.length, 0);

        // Another user must not retrieve the primary user's messages.
        const otherUserMessagesResponse = await getJson({
          baseUrl: running.baseUrl,
          path: `/${fixture.materialId}/tutor/conversations/${primaryConversationId}/messages`,
          token: otherUserToken,
        });

        assert.equal(otherUserMessagesResponse.status, 404);

        const otherUserMessagesBody = await otherUserMessagesResponse.json();

        assert.equal(otherUserMessagesBody.success, false);
      } finally {
        if (server) await stopServer(server);
        await cleanupFixture(fixture);
      }
    },
  );
});
