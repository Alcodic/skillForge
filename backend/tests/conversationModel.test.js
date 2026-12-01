import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import Conversation from "../src/models/Conversation.js";

const createValidConversation = (overrides = {}) =>
  new Conversation({
    userId: new mongoose.Types.ObjectId(),
    materialId: new mongoose.Types.ObjectId(),
    ...overrides,
  });

test("creates a conversation with valid required fields", async () => {
  const conversation = createValidConversation();

  await assert.doesNotReject(() => conversation.validate());

  assert.equal(conversation.status, "ACTIVE");
  assert.equal(conversation.title, "New conversation");
  assert.ok(conversation.lastMessageAt instanceof Date);
});

test("requires userId", async () => {
  const conversation = createValidConversation();
  conversation.userId = undefined;

  await assert.rejects(
    conversation.validate(),
    (error) => error.errors.userId?.kind === "required",
  );
});

test("requires materialId", async () => {
  const conversation = createValidConversation();
  conversation.materialId = undefined;

  await assert.rejects(
    conversation.validate(),
    (error) => error.errors.materialId?.kind === "required",
  );
});

test("defaults a missing conversation title", () => {
  const conversation = createValidConversation({
    title: undefined,
  });

  assert.equal(conversation.title, "New conversation");
});

test("trims conversation titles", async () => {
  const conversation = createValidConversation({
    title: "  React Fundamentals  ",
  });

  await conversation.validate();

  assert.equal(conversation.title, "React Fundamentals");
});

test("rejects an empty conversation title", async () => {
  const conversation = createValidConversation({
    title: "   ",
  });

  await assert.rejects(conversation.validate(), (error) =>
    Boolean(error.errors.title),
  );
});

test("defaults conversation status to ACTIVE", () => {
  const conversation = createValidConversation();

  assert.equal(conversation.status, "ACTIVE");
});

test("rejects unsupported conversation statuses", async () => {
  const conversation = createValidConversation({
    status: "ARCHIVED",
  });

  await assert.rejects(
    conversation.validate(),
    (error) => error.errors.status?.kind === "enum",
  );
});

test("allows an explicitly supplied lastMessageAt date", async () => {
  const lastMessageAt = new Date("2026-11-30T10:00:00.000Z");

  const conversation = createValidConversation({
    lastMessageAt,
  });

  await conversation.validate();

  assert.equal(
    conversation.lastMessageAt.toISOString(),
    lastMessageAt.toISOString(),
  );
});

test("requires lastMessageAt", async () => {
  const conversation = createValidConversation();
  conversation.lastMessageAt = undefined;

  await assert.rejects(
    conversation.validate(),
    (error) => error.errors.lastMessageAt?.kind === "required",
  );
});

test("enables automatic timestamps", () => {
  assert.equal(Conversation.schema.options.timestamps, true);
});

test("defines the user-material conversation listing index", () => {
  const indexes = Conversation.schema.indexes();

  assert.ok(
    indexes.some(
      ([fields]) =>
        fields.userId === 1 &&
        fields.materialId === 1 &&
        fields.updatedAt === -1,
    ),
  );
});
