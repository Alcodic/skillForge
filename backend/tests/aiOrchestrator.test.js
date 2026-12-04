import test from "node:test";
import assert from "node:assert/strict";

import { createAIOrchestrator } from "../src/services/aiOrchestrator.js";

const USER_ID = "507f1f77bcf86cd799439011";
const MATERIAL_ID = "507f191e810c19729de860ea";

const createMaterial = (overrides = {}) => ({
  _id: MATERIAL_ID,
  userId: USER_ID,
  processingStatus: "READY",
  ...overrides,
});

const createDependencies = (overrides = {}) => {
  const calls = [];

  const dependencies = {
    materialAccessService: {
      getReadyMaterial: async (input) => {
        calls.push({ stage: "authorization", input });
        return createMaterial();
      },
    },

    queryEmbeddingService: async (question) => {
      calls.push({ stage: "embedding", question });

      return {
        embedding: [0.1, 0.2, 0.3],
        model: "test-embedding-model",
      };
    },

    retrievalService: async (input) => {
      calls.push({ stage: "retrieval", input });

      return [
        {
          chunkId: "chunk-1",
          text: "Promises represent the eventual completion of an operation.",
          sequence: 0,
          startOffset: 0,
          endOffset: 62,
        },
      ];
    },

    promptContextBuilder: (input) => {
      calls.push({ stage: "context", input });

      return {
        systemPrompt: "You are a learning tutor.",
        userPrompt: "Explain JavaScript promises.",
        sources: [
          {
            chunkId: "chunk-1",
            sequence: 0,
            startOffset: 0,
            endOffset: 62,
          },
        ],
        contextCharacters: 62,
      };
    },

    llmService: {
      generate: async (input) => {
        calls.push({ stage: "llm", input });

        return {
          text: "A promise represents the eventual result of an asynchronous operation.",
          model: {
            provider: "openai",
            name: "gpt-6-luna",
          },
        };
      },
    },

    groundedResponseValidator: ({ answer, sources }) => ({
      answer,
      sources,
      grounded: sources.length > 0,
    }),

    ...overrides,
  };

  return { dependencies, calls };
};

const createValidRequest = () => ({
  userId: USER_ID,
  materialId: MATERIAL_ID,
  question: "Explain JavaScript promises.",
});

test("createAIOrchestrator rejects missing or invalid dependencies", () => {
  assert.throws(
    () => createAIOrchestrator(),
    /materialAccessService\.getReadyMaterial must be a function/,
  );

  assert.throws(
    () =>
      createAIOrchestrator({
        materialAccessService: {
          getReadyMaterial: () => {},
        },
      }),
    /queryEmbeddingService must be a function/,
  );
});

test("ask rejects invalid request inputs before calling dependencies", async () => {
  const { dependencies, calls } = createDependencies();
  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask({
      ...createValidRequest(),
      userId: "",
    }),
    /userId must be a non-empty string/,
  );

  await assert.rejects(
    orchestrator.ask({
      ...createValidRequest(),
      materialId: "",
    }),
    /materialId must be a non-empty string/,
  );

  await assert.rejects(
    orchestrator.ask({
      ...createValidRequest(),
      question: "   ",
    }),
    /question must be a non-empty string/,
  );

  assert.equal(calls.length, 0);
});

test("ask executes the complete pipeline in the correct order", async () => {
  const { dependencies, calls } = createDependencies();
  const orchestrator = createAIOrchestrator(dependencies);

  const result = await orchestrator.ask(createValidRequest());

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval", "context", "llm"],
  );

  assert.deepEqual(result, {
    answer:
      "A promise represents the eventual result of an asynchronous operation.",
    sources: [
      {
        chunkId: "chunk-1",
        sequence: 0,
        startOffset: 0,
        endOffset: 62,
      },
    ],
    model: {
      provider: "openai",
      name: "gpt-6-luna",
    },
    retrieval: {
      retrievedChunkCount: 1,
      contextChunkCount: 1,
      contextCharacters: 62,
    },
    grounded: true,
  });
});

test("ask passes authenticated identifiers to material authorization", async () => {
  const { dependencies, calls } = createDependencies();
  const orchestrator = createAIOrchestrator(dependencies);

  await orchestrator.ask(createValidRequest());

  assert.deepEqual(calls[0], {
    stage: "authorization",
    input: {
      materialId: MATERIAL_ID,
      userId: USER_ID,
    },
  });
});

test("ask uses identifiers returned by successful authorization", async () => {
  const calls = [];

  const dependencies = createDependencies().dependencies;

  dependencies.materialAccessService.getReadyMaterial = async () => ({
    _id: MATERIAL_ID,
    userId: USER_ID,
    processingStatus: "READY",
  });

  dependencies.retrievalService = async (input) => {
    calls.push(input);
    return [];
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await orchestrator.ask(createValidRequest());

  assert.deepEqual(calls[0], {
    queryVector: [0.1, 0.2, 0.3],
    userId: USER_ID,
    materialId: MATERIAL_ID,
  });
});

test("ask stops when authorization fails", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.materialAccessService.getReadyMaterial = async () => {
    calls.push({ stage: "authorization" });

    const error = new Error("Material not found.");
    error.statusCode = 404;
    throw error;
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    (error) => error.statusCode === 404,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization"],
  );
});

test("ask stops when authorization returns inconsistent ownership data", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.materialAccessService.getReadyMaterial = async () => ({
    _id: MATERIAL_ID,
    userId: "507f191e810c19729de860ee",
  });

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /inconsistent ownership data/,
  );

  assert.equal(calls.length, 0);
});

test("ask stops when query embedding fails", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.queryEmbeddingService = async () => {
    calls.push({ stage: "embedding" });
    throw new Error("Embedding provider unavailable.");
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /Embedding provider unavailable/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding"],
  );
});

test("ask stops when retrieval fails", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.retrievalService = async () => {
    calls.push({ stage: "retrieval" });
    throw new Error("Qdrant unavailable.");
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /Qdrant unavailable/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval"],
  );
});

test("ask returns insufficient evidence without calling the LLM when retrieval is empty", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.retrievalService = async () => {
    calls.push({ stage: "retrieval" });
    return [];
  };

  dependencies.promptContextBuilder = (input) => {
    calls.push({ stage: "context", input });

    return {
      systemPrompt: "Acknowledge insufficient reference material.",
      userPrompt: "Question with empty reference context.",
      sources: [],
      contextCharacters: 0,
    };
  };

  const orchestrator = createAIOrchestrator(dependencies);

  const result = await orchestrator.ask(createValidRequest());

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval", "context"],
  );

  assert.equal(
    result.answer,
    "I couldn't find enough supporting information in this learning material to answer that question reliably. Try asking a more specific question or referring to a relevant section.",
  );

  assert.deepEqual(result.sources, []);
  assert.equal(result.grounded, false);

  assert.deepEqual(result.retrieval, {
    retrievedChunkCount: 0,
    contextChunkCount: 0,
    contextCharacters: 0,
  });

  assert.equal("model" in result, false);
});

test("ask stops when prompt context construction fails", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.promptContextBuilder = () => {
    calls.push({ stage: "context" });
    throw new Error("Context construction failed.");
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /Context construction failed/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval", "context"],
  );
});

test("ask rejects malformed prompt context before calling the LLM", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.promptContextBuilder = () => ({
    systemPrompt: "Valid system prompt.",
    userPrompt: "Valid user prompt.",
    sources: "not-an-array",
    contextCharacters: 20,
  });

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /Prompt context builder returned an invalid result/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval"],
  );
});

test("ask propagates LLM failures without hiding them", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.llmService.generate = async () => {
    calls.push({ stage: "llm" });
    throw new Error("LLM request timed out.");
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /LLM request timed out/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval", "context", "llm"],
  );
});

test("ask rejects malformed LLM responses", async () => {
  const { dependencies, calls } = createDependencies();

  dependencies.llmService.generate = async () => {
    calls.push({ stage: "llm" });

    return {
      text: "   ",
      model: {
        provider: "openai",
        name: "gpt-6-luna",
      },
    };
  };

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask(createValidRequest()),
    /LLM service returned an invalid response/,
  );

  assert.deepEqual(
    calls.map((call) => call.stage),
    ["authorization", "embedding", "retrieval", "context", "llm"],
  );
});

test("ask passes the LLM answer and trusted sources to the response validator", async () => {
  const validationInputs = [];

  const { dependencies } = createDependencies({
    groundedResponseValidator: (input) => {
      validationInputs.push(input);

      return {
        answer: input.answer,
        sources: input.sources,
        grounded: true,
      };
    },
  });

  const orchestrator = createAIOrchestrator(dependencies);
  await orchestrator.ask({
    userId: USER_ID,
    materialId: MATERIAL_ID,
    question: "Explain JavaScript promises.",
  });

  assert.equal(validationInputs.length, 1);
  assert.equal(
    validationInputs[0].answer,
    "A promise represents the eventual result of an asynchronous operation.",
  );
  assert.deepEqual(validationInputs[0].sources, [
    {
      chunkId: "chunk-1",
      sequence: 0,
      startOffset: 0,
      endOffset: 62,
    },
  ]);
});

test("ask propagates grounded response validation failures", async () => {
  const validationError = new Error("Invalid citation.");

  const { dependencies } = createDependencies({
    groundedResponseValidator: () => {
      throw validationError;
    },
  });

  const orchestrator = createAIOrchestrator(dependencies);

  await assert.rejects(
    orchestrator.ask({
      userId: USER_ID,
      materialId: MATERIAL_ID,
      question: "Explain JavaScript promises.",
    }),
    (error) => error === validationError,
  );
});

test("ask returns validated sources instead of all prompt context sources", async () => {
  const trustedSources = [
    {
      chunkId: "chunk-1",
      sequence: 0,
      startOffset: 0,
      endOffset: 62,
    },
    {
      chunkId: "chunk-2",
      sequence: 1,
      startOffset: 63,
      endOffset: 120,
    },
  ];

  const { dependencies } = createDependencies({
    promptContextBuilder: () => ({
      systemPrompt: "You are a learning tutor.",
      userPrompt: "Explain JavaScript promises.",
      sources: trustedSources,
      contextCharacters: 119,
    }),

    groundedResponseValidator: ({ answer, sources }) => ({
      answer,
      sources: [sources[1]],
      grounded: true,
    }),
  });

  const orchestrator = createAIOrchestrator(dependencies);

  const result = await orchestrator.ask({
    userId: USER_ID,
    materialId: MATERIAL_ID,
    question: "Explain JavaScript promises.",
  });

  assert.deepEqual(result.sources, [trustedSources[1]]);
  assert.equal(result.grounded, true);
});
