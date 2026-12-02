import test from "node:test";
import assert from "node:assert/strict";

import {
  createOpenAILLMService,
  createConfiguredOpenAILLMService,
  LLMServiceError,
} from "../src/services/openaiLLMService.js";

const validInput = {
  systemPrompt: "You are a grounded learning tutor.",
  userPrompt: "Explain this concept using the supplied material.",
};

const createMockClient = (implementation) => ({
  responses: {
    create: implementation,
  },
});

test("generates a response using the configured Responses API parameters", async () => {
  let receivedRequest;

  const client = createMockClient(async (request) => {
    receivedRequest = request;

    return {
      output_text: "A grounded answer.",
      model: "gpt-6-luna",
    };
  });

  const service = createOpenAILLMService({ client });

  const result = await service.generate(validInput);

  assert.equal(result.text, "A grounded answer.");
  assert.deepEqual(result.model, {
    provider: "openai",
    name: "gpt-6-luna",
  });

  assert.equal(receivedRequest.model, "gpt-6-luna");
  assert.equal(receivedRequest.reasoning.effort, "medium");
  assert.equal(receivedRequest.max_output_tokens, 4000);
  assert.equal(receivedRequest.input.length, 2);
  assert.equal(receivedRequest.input[0].role, "system");
  assert.equal(receivedRequest.input[1].role, "user");
});

test("supports an explicitly configured model", async () => {
  const client = createMockClient(async () => ({
    output_text: "Answer.",
    model: "custom-model",
  }));

  const service = createOpenAILLMService({
    client,
    model: "custom-model",
  });

  const result = await service.generate(validInput);

  assert.equal(result.model.name, "custom-model");
});

test("rejects invalid prompts before calling the provider", async () => {
  let providerCalled = false;

  const client = createMockClient(async () => {
    providerCalled = true;
  });

  const service = createOpenAILLMService({ client });

  await assert.rejects(
    service.generate({
      systemPrompt: "",
      userPrompt: "Question",
    }),
    (error) => {
      assert.equal(error.code, "LLM_INVALID_INPUT");
      assert.equal(error.retryable, false);
      return true;
    },
  );

  assert.equal(providerCalled, false);
});

test("classifies provider timeouts as retryable", async () => {
  const client = createMockClient(async () => {
    const error = new Error("Sensitive provider details");
    error.name = "APIConnectionTimeoutError";
    throw error;
  });

  const service = createOpenAILLMService({ client });

  await assert.rejects(service.generate(validInput), (error) => {
    assert.equal(error.code, "LLM_TIMEOUT");
    assert.equal(error.retryable, true);
    assert.equal(error.message.includes("Sensitive"), false);
    return true;
  });
});

test("classifies rate limits as retryable", async () => {
  const client = createMockClient(async () => {
    const error = new Error("Rate limit details");
    error.status = 429;
    throw error;
  });

  const service = createOpenAILLMService({ client });

  await assert.rejects(service.generate(validInput), (error) => {
    assert.equal(error.code, "LLM_RATE_LIMITED");
    assert.equal(error.retryable, true);
    return true;
  });
});

test("classifies provider server errors as retryable", async () => {
  const client = createMockClient(async () => {
    const error = new Error("Internal provider details");
    error.status = 503;
    throw error;
  });

  const service = createOpenAILLMService({ client });

  await assert.rejects(service.generate(validInput), (error) => {
    assert.equal(error.code, "LLM_PROVIDER_UNAVAILABLE");
    assert.equal(error.retryable, true);
    return true;
  });
});

test("classifies provider client errors as non-retryable", async () => {
  const client = createMockClient(async () => {
    const error = new Error("Invalid request details");
    error.status = 400;
    throw error;
  });

  const service = createOpenAILLMService({ client });

  await assert.rejects(service.generate(validInput), (error) => {
    assert.equal(error.code, "LLM_PROVIDER_REJECTED");
    assert.equal(error.retryable, false);
    assert.equal(error.message.includes("Invalid request details"), false);
    return true;
  });
});

test("rejects malformed or empty provider responses", async () => {
  const client = createMockClient(async () => ({
    output_text: "   ",
    model: "gpt-6-luna",
  }));

  const service = createOpenAILLMService({ client });

  await assert.rejects(service.generate(validInput), (error) => {
    assert.equal(error.code, "LLM_INVALID_RESPONSE");
    assert.equal(error.retryable, false);
    return true;
  });
});

test("rejects a missing API key in the runtime factory", () => {
  assert.throws(
    () => createConfiguredOpenAILLMService({ apiKey: "" }),
    (error) => {
      assert.ok(error instanceof LLMServiceError);
      assert.equal(error.code, "LLM_CONFIGURATION_ERROR");
      assert.equal(error.retryable, false);
      return true;
    },
  );
});
