import test from "node:test";
import assert from "node:assert/strict";

import Message from "../src/models/Message.js";

test("defines the optional idempotency key with a maximum length", () => {
  const path = Message.schema.path("idempotencyKey");

  assert.ok(path);
  assert.equal(path.options.maxlength, 128);
});

test("defines the assistant reply reference", () => {
  const path = Message.schema.path("replyToMessageId");

  assert.ok(path);
  assert.equal(path.options.ref, "Message");
});

test("defines a constrained safe error code", () => {
  const path = Message.schema.path("errorCode");

  assert.ok(path);
  assert.equal(path.options.maxlength, 64);
  assert.ok(path.options.match.test("LLM_TIMEOUT"));
  assert.equal(path.options.match.test("provider-secret"), false);
});

test("defines a unique partial index for learner idempotency keys", () => {
  const indexes = Message.schema.indexes();

  const index = indexes.find(
    ([keys, options]) =>
      keys.userId === 1 &&
      keys.conversationId === 1 &&
      keys.idempotencyKey === 1 &&
      options.unique === true,
  );

  assert.ok(index);
  assert.deepEqual(index[1].partialFilterExpression, {
    role: "user",
    idempotencyKey: { $type: "string" },
  });
});

test("defines a unique partial index for assistant replies", () => {
  const indexes = Message.schema.indexes();

  const index = indexes.find(
    ([keys, options]) => keys.replyToMessageId === 1 && options.unique === true,
  );

  assert.ok(index);
  assert.deepEqual(index[1].partialFilterExpression, {
    replyToMessageId: { $type: "objectId" },
  });
});
