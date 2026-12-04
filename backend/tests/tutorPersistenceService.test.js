import test from "node:test";
import assert from "node:assert/strict";

import {
  createTutorPersistenceService,
  TutorPersistenceError,
} from "../src/services/tutorPersistenceService.js";

const createHarness = () => {
  const conversations = new Map();
  const messages = new Map();

  let nextMessageId = 1;
  let aiCallCount = 0;
  const findOneAndUpdateCalls = [];
  let aiHandler = async () => ({
    answer: "A grounded answer. [[chunk:chunk-1]]",
    sources: [
      {
        chunkId: "chunk-1",
        sequence: 1,
        startOffset: 0,
        endOffset: 20,
      },
    ],
    grounded: true,
    model: { provider: "openai", name: "gpt-6-luna" },
    retrieval: { candidateCount: 1, selectedCount: 1 },
  });

  const clone = (value) => (value ? structuredClone(value) : null);

  const matches = (document, filter = {}) => {
    if (!document) return false;

    return Object.entries(filter).every(([key, expected]) => {
      const actual = document[key];

      if (
        expected &&
        typeof expected === "object" &&
        !Array.isArray(expected)
      ) {
        if ("$in" in expected) {
          return expected.$in.includes(actual);
        }

        if ("$ne" in expected) {
          return actual !== expected.$ne;
        }

        return false;
      }

      return String(actual) === String(expected);
    });
  };

  const applyUpdate = (document, update) => {
    if (update.$set) {
      Object.assign(document, clone(update.$set));
    }

    if (update.$unset) {
      for (const key of Object.keys(update.$unset)) {
        delete document[key];
      }
    }

    return document;
  };

  const Conversation = {
    async findOne(filter) {
      const conversation = conversations.get(String(filter._id));

      return matches(conversation, filter) ? clone(conversation) : null;
    },

    async updateOne(filter, update) {
      const conversation = conversations.get(String(filter._id));

      if (!matches(conversation, filter)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }

      applyUpdate(conversation, update);

      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  const Message = {
    async create(data) {
      if (data.role === "user" && data.idempotencyKey) {
        const duplicate = [...messages.values()].some(
          (message) =>
            message.role === "user" &&
            String(message.userId) === String(data.userId) &&
            String(message.conversationId) === String(data.conversationId) &&
            message.idempotencyKey === data.idempotencyKey,
        );

        if (duplicate) {
          const error = new Error("Duplicate idempotency key");
          error.code = 11000;
          throw error;
        }
      }

      if (data.role === "assistant" && data.replyToMessageId) {
        const duplicate = [...messages.values()].some(
          (message) =>
            message.role === "assistant" &&
            String(message.replyToMessageId) === String(data.replyToMessageId),
        );

        if (duplicate) {
          const error = new Error("Duplicate assistant reply");
          error.code = 11000;
          throw error;
        }
      }

      const document = {
        _id: `message-${nextMessageId++}`,
        ...clone(data),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      messages.set(String(document._id), document);

      return clone(document);
    },

    async findOne(filter) {
      const document = [...messages.values()].find((message) =>
        matches(message, filter),
      );

      return clone(document);
    },

    async findById(id) {
      return clone(messages.get(String(id)));
    },

    async findOneAndUpdate(filter, update) {
      findOneAndUpdateCalls.push(clone(filter));

      const document = [...messages.values()].find((message) =>
        matches(message, filter),
      );

      if (!document) return null;

      applyUpdate(document, update);
      document.updatedAt = new Date();

      return clone(document);
    },

    async updateOne(filter, update) {
      const document = [...messages.values()].find((message) =>
        matches(message, filter),
      );

      if (!document) {
        return { matchedCount: 0, modifiedCount: 0 };
      }

      applyUpdate(document, update);
      document.updatedAt = new Date();

      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  const aiOrchestrator = {
    async ask(args) {
      aiCallCount += 1;
      return aiHandler(args);
    },
  };

  const service = createTutorPersistenceService({
    Conversation,
    Message,
    aiOrchestrator,
  });

  const seedConversation = ({
    _id = "conversation-1",
    userId = "user-1",
    materialId = "material-1",
    status = "ACTIVE",
  } = {}) => {
    const conversation = {
      _id,
      userId,
      materialId,
      status,
      title: "New conversation",
      lastMessageAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    conversations.set(String(_id), conversation);

    return clone(conversation);
  };

  const setAIHandler = (handler) => {
    aiHandler = handler;
  };

  const getMessages = () => [...messages.values()].map(clone);

  const getMessagesByRole = (role) =>
    getMessages().filter((message) => message.role === role);

  const getAIcallCount = () => aiCallCount;

  const getFindOneAndUpdateCalls = () =>
    findOneAndUpdateCalls.map((filter) => clone(filter));

  return {
    service,
    seedConversation,
    setAIHandler,
    getMessages,
    getMessagesByRole,
    getAIcallCount,
    getFindOneAndUpdateCalls,
    conversations,

    // Helpers used by recovery tests
    setMessageStatus: (id, status) => {
      const message = messages.get(String(id));
      if (message) message.status = status;
    },

    insertMessage: async (data) => Message.create(data),
  };
};

const validRequest = {
  userId: "user-1",
  materialId: "material-1",
  conversationId: "conversation-1",
  question: "What is retrieval augmented generation?",
  idempotencyKey: "request-key-001",
};

const createSuccessfulAIResult = () => ({
  answer: "RAG combines retrieval with generation. [[chunk:chunk-1]]",
  sources: [
    {
      chunkId: "chunk-1",
      sequence: 1,
      startOffset: 0,
      endOffset: 50,
    },
  ],
  grounded: true,
  model: {
    provider: "openai",
    name: "gpt-6-luna",
  },
  retrieval: {
    candidateCount: 5,
    selectedCount: 1,
  },
});

const createServiceError = (code, retryable = false) => {
  const error = new Error("Internal provider detail");
  error.code = code;
  error.retryable = retryable;
  return error;
};

test("creates one PENDING learner message before calling the AI", async () => {
  const harness = createHarness();
  harness.seedConversation();

  let messageCountWhenAIStarts = 0;
  let learnerStatusWhenAIStarts = null;

  harness.setAIHandler(async () => {
    const learnerMessages = harness.getMessagesByRole("user");

    messageCountWhenAIStarts = learnerMessages.length;
    learnerStatusWhenAIStarts = learnerMessages[0]?.status;

    return createSuccessfulAIResult();
  });

  await harness.service.ask(validRequest);

  assert.equal(messageCountWhenAIStarts, 1);
  assert.equal(learnerStatusWhenAIStarts, "PENDING");
  assert.equal(harness.getMessagesByRole("user").length, 1);
  assert.equal(harness.getAIcallCount(), 1);
});

test("persists assistant response and marks learner message COMPLETED", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => createSuccessfulAIResult());

  const result = await harness.service.ask(validRequest);

  const userMessages = harness.getMessagesByRole("user");
  const assistantMessages = harness.getMessagesByRole("assistant");

  assert.equal(userMessages.length, 1);
  assert.equal(assistantMessages.length, 1);

  assert.equal(userMessages[0].status, "COMPLETED");
  assert.equal(assistantMessages[0].status, "COMPLETED");

  assert.equal(assistantMessages[0].replyToMessageId, userMessages[0]._id);

  assert.equal(result.replayed, false);
  assert.equal(result.grounded, true);
  assert.equal(
    result.assistantMessage.content,
    createSuccessfulAIResult().answer,
  );
  assert.equal(harness.getAIcallCount(), 1);
});

test("preserves learner question and marks it FAILED when AI generation fails", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => {
    throw createServiceError("PROVIDER_UNAVAILABLE", true);
  });

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.ok(error instanceof TutorPersistenceError);
    assert.equal(error.code, "PROVIDER_UNAVAILABLE");
    assert.equal(error.retryable, true);
    assert.equal(error.message.includes("Internal provider detail"), false);
    return true;
  });

  const userMessages = harness.getMessagesByRole("user");
  const assistantMessages = harness.getMessagesByRole("assistant");

  assert.equal(userMessages.length, 1);
  assert.equal(userMessages[0].content, validRequest.question);
  assert.equal(userMessages[0].status, "FAILED");
  assert.equal(userMessages[0].errorCode, "PROVIDER_UNAVAILABLE");
  assert.equal(assistantMessages.length, 0);
});

test("retries a FAILED learner message using the same message and idempotency key", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => {
    throw createServiceError("PROVIDER_UNAVAILABLE", true);
  });

  await assert.rejects(harness.service.ask(validRequest));

  const originalUserMessage = harness.getMessagesByRole("user")[0];

  harness.setAIHandler(async () => createSuccessfulAIResult());

  const result = await harness.service.ask(validRequest);

  const userMessages = harness.getMessagesByRole("user");
  const assistantMessages = harness.getMessagesByRole("assistant");

  assert.equal(userMessages.length, 1);
  assert.equal(assistantMessages.length, 1);

  assert.equal(userMessages[0]._id, originalUserMessage._id);
  assert.equal(userMessages[0].idempotencyKey, validRequest.idempotencyKey);
  assert.equal(userMessages[0].status, "COMPLETED");
  assert.equal(userMessages[0].errorCode, undefined);

  const updateCalls = harness.getFindOneAndUpdateCalls();

  assert.equal(updateCalls.length, 1);

  assert.deepEqual(updateCalls[0], {
    _id: originalUserMessage._id,
    userId: validRequest.userId,
    conversationId: validRequest.conversationId,
    role: "user",
    status: "FAILED",
  });

  assert.equal(result.replayed, false);
  assert.equal(harness.getAIcallCount(), 2);
});

test("returns the existing completed answer for a duplicate request without calling AI again", async () => {
  const harness = createHarness();
  harness.seedConversation();

  await harness.service.ask(validRequest);

  const result = await harness.service.ask(validRequest);

  assert.equal(result.replayed, true);
  assert.equal(harness.getMessagesByRole("user").length, 1);
  assert.equal(harness.getMessagesByRole("assistant").length, 1);
  assert.equal(harness.getAIcallCount(), 1);
});

test("rejects duplicate request while the original learner message is PENDING", async () => {
  const harness = createHarness();
  harness.seedConversation();

  let releaseAI;

  harness.setAIHandler(
    () =>
      new Promise((resolve) => {
        releaseAI = resolve;
      }),
  );

  const firstRequest = harness.service.ask(validRequest);

  // Wait until the first request has created its PENDING message.
  while (harness.getMessagesByRole("user").length === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.equal(error.code, "REQUEST_IN_PROGRESS");
    assert.equal(error.retryable, true);
    return true;
  });

  assert.equal(harness.getMessagesByRole("user").length, 1);
  assert.equal(harness.getAIcallCount(), 1);

  releaseAI(createSuccessfulAIResult());

  await firstRequest;
});

test("rejects reuse of an idempotency key with a different question", async () => {
  const harness = createHarness();
  harness.seedConversation();

  await harness.service.ask(validRequest);

  await assert.rejects(
    harness.service.ask({
      ...validRequest,
      question: "A different question",
    }),
    (error) => {
      assert.equal(error.code, "IDEMPOTENCY_KEY_REUSED");
      return true;
    },
  );

  assert.equal(harness.getMessagesByRole("user").length, 1);
  assert.equal(harness.getMessagesByRole("assistant").length, 1);
  assert.equal(harness.getAIcallCount(), 1);
});

test("rejects a conversation not owned by the authenticated user", async () => {
  const harness = createHarness();

  harness.seedConversation({
    userId: "another-user",
  });

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.equal(error.code, "CONVERSATION_NOT_FOUND");
    return true;
  });

  assert.equal(harness.getMessages().length, 0);
  assert.equal(harness.getAIcallCount(), 0);
});

test("rejects a conversation belonging to a different material", async () => {
  const harness = createHarness();

  harness.seedConversation({
    materialId: "another-material",
  });

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.equal(error.code, "CONVERSATION_NOT_FOUND");
    return true;
  });

  assert.equal(harness.getMessages().length, 0);
  assert.equal(harness.getAIcallCount(), 0);
});

test("recovers an existing assistant reply when learner message is still PENDING", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => {
    throw createServiceError("PROVIDER_UNAVAILABLE", true);
  });

  await assert.rejects(harness.service.ask(validRequest));

  const userMessage = harness.getMessagesByRole("user")[0];

  await harness.insertMessage({
    conversationId: validRequest.conversationId,
    userId: validRequest.userId,
    role: "assistant",
    content: "Recovered answer. [[chunk:chunk-1]]",
    sources: createSuccessfulAIResult().sources,
    status: "COMPLETED",
    replyToMessageId: userMessage._id,
  });

  harness.setMessageStatus(userMessage._id, "PENDING");

  const aiCallsBeforeReplay = harness.getAIcallCount();

  const result = await harness.service.ask(validRequest);

  assert.equal(result.replayed, true);
  assert.equal(result.userMessage.status, "COMPLETED");
  assert.equal(result.assistantMessage.replyToMessageId, userMessage._id);
  assert.equal(harness.getMessagesByRole("user").length, 1);
  assert.equal(harness.getMessagesByRole("assistant").length, 1);
  assert.equal(harness.getAIcallCount(), aiCallsBeforeReplay);
});

test("rejects an invalid AI result and does not persist an assistant message", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => ({
    answer: "",
    sources: [],
    grounded: false,
  }));

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.equal(error.code, "INVALID_AI_RESULT");
    return true;
  });

  const userMessage = harness.getMessagesByRole("user")[0];

  assert.equal(userMessage.status, "FAILED");
  assert.equal(userMessage.errorCode, "INVALID_AI_RESULT");
  assert.equal(harness.getMessagesByRole("assistant").length, 0);
});

test("does not expose raw internal error details to the caller", async () => {
  const harness = createHarness();
  harness.seedConversation();

  harness.setAIHandler(async () => {
    throw new Error("secret provider response and internal stack");
  });

  await assert.rejects(harness.service.ask(validRequest), (error) => {
    assert.equal(error.code, "AI_REQUEST_FAILED");
    assert.equal(error.message.includes("secret provider response"), false);
    return true;
  });
});

test("validates required request fields", async () => {
  const harness = createHarness();
  harness.seedConversation();

  await assert.rejects(
    harness.service.ask({
      ...validRequest,
      idempotencyKey: " ",
    }),
    (error) => {
      assert.equal(error.code, "INVALID_TUTOR_REQUEST");
      return true;
    },
  );

  assert.equal(harness.getMessages().length, 0);
  assert.equal(harness.getAIcallCount(), 0);
});

test("rejects an idempotency key longer than 128 characters", async () => {
  const harness = createHarness();
  harness.seedConversation();

  await assert.rejects(
    harness.service.ask({
      ...validRequest,
      idempotencyKey: "a".repeat(129),
    }),
    (error) => {
      assert.equal(error.code, "INVALID_TUTOR_REQUEST");
      return true;
    },
  );

  assert.equal(harness.getMessages().length, 0);
});

test("updates conversation lastMessageAt after successful completion", async () => {
  const harness = createHarness();
  const conversation = harness.seedConversation();

  const previousTimestamp = conversation.lastMessageAt.getTime();

  await harness.service.ask(validRequest);

  const updatedConversation = harness.conversations.get(
    validRequest.conversationId,
  );

  assert.ok(updatedConversation.lastMessageAt.getTime() >= previousTimestamp);
});
