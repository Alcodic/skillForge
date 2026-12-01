import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import Message from "../src/models/Message.js";

const createValidMessage = (overrides = {}) =>
  new Message({
    conversationId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    role: "user",
    content: "Explain React hooks.",
    status: "PENDING",
    ...overrides,
  });

const createValidSource = (overrides = {}) => ({
  chunkId: "chunk-001",
  sequence: 0,
  startOffset: 0,
  endOffset: 100,
  source: {
    pageStart: 1,
    pageEnd: 2,
  },
  ...overrides,
});

test("creates a valid user message", async () => {
  const message = createValidMessage();

  await assert.doesNotReject(() => message.validate());

  assert.equal(message.role, "user");
  assert.equal(message.status, "PENDING");
  assert.deepEqual(message.sources, []);
});

test("creates a valid assistant message with sources", async () => {
  const sources = [createValidSource()];

  const message = createValidMessage({
    role: "assistant",
    content: "React hooks let function components use React features.",
    status: "COMPLETED",
    sources,
  });

  await message.validate();

  assert.equal(message.role, "assistant");
  assert.equal(message.status, "COMPLETED");
  assert.equal(message.sources.length, 1);
  assert.equal(message.sources[0].chunkId, "chunk-001");
});

test("requires conversationId", async () => {
  const message = createValidMessage({
    conversationId: undefined,
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.conversationId?.kind === "required",
  );
});

test("requires userId", async () => {
  const message = createValidMessage({
    userId: undefined,
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.userId?.kind === "required",
  );
});

test("requires message role", async () => {
  const message = createValidMessage({
    role: undefined,
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.role?.kind === "required",
  );
});

test("rejects unsupported message roles", async () => {
  const message = createValidMessage({
    role: "system",
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.role?.kind === "enum",
  );
});

test("requires message content", async () => {
  const message = createValidMessage({
    content: undefined,
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.content?.kind === "required",
  );
});

test("rejects empty or whitespace-only message content", async () => {
  const emptyMessage = createValidMessage({
    content: "",
  });

  const whitespaceMessage = createValidMessage({
    content: "   ",
  });

  await assert.rejects(emptyMessage.validate(), (error) =>
    Boolean(error.errors.content),
  );

  await assert.rejects(whitespaceMessage.validate(), (error) =>
    Boolean(error.errors.content),
  );
});

test("preserves the original message content without trimming", async () => {
  const originalContent = "  Explain React hooks.  ";

  const message = createValidMessage({
    content: originalContent,
  });

  await message.validate();

  assert.equal(message.content, originalContent);
});

test("requires message status", async () => {
  const message = createValidMessage({
    status: undefined,
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.status?.kind === "required",
  );
});

test("accepts all supported message statuses", async () => {
  for (const status of ["PENDING", "COMPLETED", "FAILED"]) {
    const message = createValidMessage({ status });

    await assert.doesNotReject(() => message.validate());
  }
});

test("rejects unsupported message statuses", async () => {
  const message = createValidMessage({
    status: "PROCESSING",
  });

  await assert.rejects(
    message.validate(),
    (error) => error.errors.status?.kind === "enum",
  );
});

test("defaults sources to an empty array", () => {
  const message = createValidMessage();

  assert.deepEqual(message.sources, []);
});

test("validates required source metadata", async () => {
  const message = createValidMessage({
    sources: [
      {
        chunkId: "chunk-001",
        sequence: 0,
        startOffset: 0,
        endOffset: 100,
      },
    ],
  });

  await assert.doesNotReject(() => message.validate());
});

test("rejects a source missing its chunk ID", async () => {
  const source = createValidSource();
  delete source.chunkId;

  const message = createValidMessage({
    sources: [source],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.chunkId"]),
  );
});

test("rejects a source with a negative sequence", async () => {
  const message = createValidMessage({
    sources: [
      createValidSource({
        sequence: -1,
      }),
    ],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.sequence"]),
  );
});

test("rejects a source with a non-integer sequence", async () => {
  const message = createValidMessage({
    sources: [
      createValidSource({
        sequence: 1.5,
      }),
    ],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.sequence"]),
  );
});

test("rejects a source with an invalid offset range", async () => {
  const message = createValidMessage({
    sources: [
      createValidSource({
        startOffset: 100,
        endOffset: 50,
      }),
    ],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.endOffset"]),
  );
});

test("rejects an invalid source page range", async () => {
  const message = createValidMessage({
    sources: [
      createValidSource({
        source: {
          pageStart: 5,
          pageEnd: 2,
        },
      }),
    ],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.source.pageEnd"]),
  );
});

test("rejects invalid source page numbers", async () => {
  const message = createValidMessage({
    sources: [
      createValidSource({
        source: {
          pageStart: 0,
          pageEnd: 2,
        },
      }),
    ],
  });

  await assert.rejects(message.validate(), (error) =>
    Boolean(error.errors["sources.0.source.pageStart"]),
  );
});

test("does not create MongoDB IDs for embedded source records", () => {
  const message = createValidMessage({
    sources: [createValidSource()],
  });

  assert.equal(message.sources[0]._id, undefined);
});

test("enables automatic timestamps", () => {
  assert.equal(Message.schema.options.timestamps, true);
});

test("defines the conversation chronological index", () => {
  const indexes = Message.schema.indexes();

  assert.ok(
    indexes.some(
      ([fields]) => fields.conversationId === 1 && fields.createdAt === 1,
    ),
  );
});

test("defines the ownership-scoped message index", () => {
  const indexes = Message.schema.indexes();

  assert.ok(
    indexes.some(
      ([fields]) =>
        fields.userId === 1 &&
        fields.conversationId === 1 &&
        fields.createdAt === 1,
    ),
  );
});
