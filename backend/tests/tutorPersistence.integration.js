import "dotenv/config";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import Conversation from "../src/models/Conversation.js";
import Message from "../src/models/Message.js";
import { createTutorPersistenceService } from "../src/services/tutorPersistenceService.js";

const successfulAIResult = {
  answer: "This is a grounded integration-test answer.",
  sources: [],
  grounded: true,
  model: "integration-test",
  retrieval: {},
};

const createFixture = async () => {
  const userId = new mongoose.Types.ObjectId();
  const materialId = new mongoose.Types.ObjectId();

  const conversation = await Conversation.create({
    userId,
    materialId,
  });

  return {
    userId,
    materialId,
    conversationId: conversation._id,
    question: "Explain this test concept.",
    idempotencyKey: `integration-${new mongoose.Types.ObjectId()}`,
  };
};

const cleanupFixture = async ({ userId, conversationId }) => {
  await Message.deleteMany({ userId, conversationId });
  await Conversation.deleteOne({ _id: conversationId, userId });
};

const createService = (aiOrchestrator) =>
  createTutorPersistenceService({
    Conversation,
    Message,
    aiOrchestrator,
  });

before(async () => {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured.");
  }

  await mongoose.connect(process.env.MONGODB_URI);

  // Safety guard: never run these destructive test cleanups outside test DB.
  assert.equal(
    mongoose.connection.name,
    "test",
    "Integration tests must run against the MongoDB test database.",
  );

  console.log("Connected to the SkillForge test database.");
});

after(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
});

test("Tutor persistence: real MongoDB concurrency and recovery", async (t) => {
  await t.test("concurrent duplicate submissions persist one learner message", async () => {
    const fixture = await createFixture();

    try {
      let aiCalls = 0;
      let releaseAI;
      let signalAIStarted;

      const aiStarted = new Promise((resolve) => {
        signalAIStarted = resolve;
      });

      const aiOrchestrator = {
        ask: async () => {
          aiCalls += 1;
          signalAIStarted();

          await new Promise((resolve) => {
            releaseAI = resolve;
          });

          return successfulAIResult;
        },
      };

      const service = createService(aiOrchestrator);

      const request = {
        ...fixture,
      };

      const firstRequest = service.ask(request);

      // The first request has persisted its PENDING message and entered AI.
      await aiStarted;

      // The second request uses exactly the same logical request.
      await assert.rejects(
        service.ask(request),
        (error) => error.code === "REQUEST_IN_PROGRESS",
      );

      releaseAI();

      const firstResult = await firstRequest;

      assert.equal(firstResult.userMessage.status, "COMPLETED");
      assert.equal(aiCalls, 1);

      const userMessages = await Message.countDocuments({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "user",
        idempotencyKey: fixture.idempotencyKey,
      });

      const assistantMessages = await Message.countDocuments({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "assistant",
        replyToMessageId: firstResult.userMessage._id,
      });

      assert.equal(userMessages, 1);
      assert.equal(assistantMessages, 1);
    } finally {
      await cleanupFixture(fixture);
    }
  });

  await t.test("failed request retries using the original learner message", async () => {
    const fixture = await createFixture();
    let aiCalls = 0;

    try {
      const service = createService({
        ask: async () => {
          aiCalls += 1;

          if (aiCalls === 1) {
            throw Object.assign(new Error("Simulated provider timeout"), {
              code: "UPSTREAM_TIMEOUT",
              retryable: true,
            });
          }

          return successfulAIResult;
        },
      });

      await assert.rejects(
        service.ask(fixture),
        (error) => error.code === "UPSTREAM_TIMEOUT",
      );

      const failedMessage = await Message.findOne({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "user",
        idempotencyKey: fixture.idempotencyKey,
      });

      assert.ok(failedMessage);
      assert.equal(failedMessage.status, "FAILED");
      assert.equal(failedMessage.errorCode, "UPSTREAM_TIMEOUT");

      const retryResult = await service.ask(fixture);

      assert.equal(retryResult.userMessage._id.toString(), failedMessage._id.toString());
      assert.equal(retryResult.userMessage.status, "COMPLETED");
      assert.equal(retryResult.replayed, false);
      assert.equal(aiCalls, 2);

      assert.equal(
        await Message.countDocuments({
          userId: fixture.userId,
          conversationId: fixture.conversationId,
          role: "user",
          idempotencyKey: fixture.idempotencyKey,
        }),
        1,
      );

      assert.equal(
        await Message.countDocuments({
          userId: fixture.userId,
          conversationId: fixture.conversationId,
          role: "assistant",
          replyToMessageId: failedMessage._id,
        }),
        1,
      );
    } finally {
      await cleanupFixture(fixture);
    }
  });

  await t.test("PENDING learner message recovers an existing assistant reply", async () => {
    const fixture = await createFixture();

    try {
      const userMessage = await Message.create({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "user",
        content: fixture.question,
        idempotencyKey: fixture.idempotencyKey,
        status: "PENDING",
      });

      const assistantMessage = await Message.create({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "assistant",
        content: successfulAIResult.answer,
        sources: [],
        status: "COMPLETED",
        replyToMessageId: userMessage._id,
      });

      let aiCalls = 0;

      const service = createService({
        ask: async () => {
          aiCalls += 1;
          return successfulAIResult;
        },
      });

      const result = await service.ask(fixture);

      assert.equal(result.replayed, true);
      assert.equal(result.userMessage.status, "COMPLETED");
      assert.equal(result.userMessage._id.toString(), userMessage._id.toString());
      assert.equal(result.assistantMessage._id.toString(), assistantMessage._id.toString());
      assert.equal(aiCalls, 0);
    } finally {
      await cleanupFixture(fixture);
    }
  });

  await t.test("MongoDB unique indexes reject duplicate learner and assistant messages", async () => {
    const fixture = await createFixture();

    try {
      const learnerMessageData = {
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "user",
        content: fixture.question,
        idempotencyKey: fixture.idempotencyKey,
        status: "PENDING",
      };

      const learnerAttempts = await Promise.allSettled([
        Message.create(learnerMessageData),
        Message.create(learnerMessageData),
      ]);

      assert.equal(
        learnerAttempts.filter((result) => result.status === "fulfilled").length,
        1,
      );

      const learnerFailure = learnerAttempts.find(
        (result) => result.status === "rejected",
      );

      assert.equal(learnerFailure.reason.code, 11000);

      const learnerMessage = await Message.findOne({
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "user",
        idempotencyKey: fixture.idempotencyKey,
      });

      const assistantMessageData = {
        userId: fixture.userId,
        conversationId: fixture.conversationId,
        role: "assistant",
        content: successfulAIResult.answer,
        sources: [],
        status: "COMPLETED",
        replyToMessageId: learnerMessage._id,
      };

      const assistantAttempts = await Promise.allSettled([
        Message.create(assistantMessageData),
        Message.create(assistantMessageData),
      ]);

      assert.equal(
        assistantAttempts.filter((result) => result.status === "fulfilled").length,
        1,
      );

      const assistantFailure = assistantAttempts.find(
        (result) => result.status === "rejected",
      );

      assert.equal(assistantFailure.reason.code, 11000);

      assert.equal(
        await Message.countDocuments({
          replyToMessageId: learnerMessage._id,
          role: "assistant",
        }),
        1,
      );
    } finally {
      await cleanupFixture(fixture);
    }
  });
});
