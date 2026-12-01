import test from "node:test";
import assert from "node:assert/strict";

import {
  createMaterialFilter,
  createRetrievalService,
} from "../src/services/retrievalService.js";

const queryVector = [0.1, 0.2, 0.3];

const createQdrantServiceMock = (queryChunks = async () => []) => ({
  queryChunks,
});

const createCandidate = (id, score) => ({
  id,
  score,
  payload: {
    chunkId: `chunk-${id}`,
    userId: "user-123",
    materialId: "material-456",
  },
});

test("createMaterialFilter applies both ownership constraints", () => {
  const filter = createMaterialFilter({
    userId: "user-123",
    materialId: "material-456",
  });

  assert.deepEqual(filter, {
    must: [
      {
        key: "userId",
        match: { value: "user-123" },
      },
      {
        key: "materialId",
        match: { value: "material-456" },
      },
    ],
  });
});

test("retrieval forwards vector, ownership filter and candidate limit", async () => {
  let receivedArguments;

  const expectedPoints = [createCandidate("point-1", 0.95)];

  const qdrantService = createQdrantServiceMock(async (args) => {
    receivedArguments = args;
    return expectedPoints;
  });

  const retrieveChunks = createRetrievalService({
    qdrantService,
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
    limit: 8,
  });

  assert.deepEqual(receivedArguments, {
    queryVector,
    filter: {
      must: [
        {
          key: "userId",
          match: { value: "user-123" },
        },
        {
          key: "materialId",
          match: { value: "material-456" },
        },
      ],
    },
    limit: 10,
  });

  assert.deepEqual(result, expectedPoints);
});

test("retrieval selects the top five candidates by descending score", async () => {
  const candidates = [
    createCandidate("point-1", 0.61),
    createCandidate("point-2", 0.94),
    createCandidate("point-3", 0.78),
    createCandidate("point-4", 0.99),
    createCandidate("point-5", 0.82),
    createCandidate("point-6", 0.73),
    createCandidate("point-7", 0.88),
    createCandidate("point-8", 0.69),
    createCandidate("point-9", 0.91),
    createCandidate("point-10", 0.85),
  ];

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => candidates),
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
  });

  assert.deepEqual(
    result.map((candidate) => candidate.score),
    [0.99, 0.94, 0.91, 0.88, 0.85],
  );

  assert.equal(result.length, 5);
});

test("retrieval preserves original order when candidate scores are equal", async () => {
  const candidates = [
    createCandidate("point-1", 0.9),
    createCandidate("point-2", 0.9),
    createCandidate("point-3", 0.9),
  ];

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => candidates),
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
  });

  assert.deepEqual(
    result.map((candidate) => candidate.id),
    ["point-1", "point-2", "point-3"],
  );
});

test("retrieval returns fewer than five candidates when fewer are available", async () => {
  const candidates = [
    createCandidate("point-1", 0.95),
    createCandidate("point-2", 0.85),
  ];

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => candidates),
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
  });

  assert.equal(result.length, 2);
  assert.deepEqual(result, candidates);
});

test("retrieval returns an empty result when no points match", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(),
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
  });

  assert.deepEqual(result, []);
});

test("retrieval rejects a non-array Qdrant response", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => null),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
    }),
    /Qdrant retrieval results must be an array/,
  );
});

test("retrieval rejects candidates with invalid IDs", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => [
      {
        score: 0.95,
        payload: {},
      },
    ]),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
    }),
    /must have a valid point ID/,
  );
});

test("retrieval rejects candidates with invalid scores", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => [
      {
        id: "point-1",
        score: NaN,
        payload: {},
      },
    ]),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
    }),
    /must have a finite score/,
  );
});

test("retrieval rejects candidates with invalid payloads", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => [
      {
        id: "point-1",
        score: 0.95,
        payload: null,
      },
    ]),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
    }),
    /must have a valid payload/,
  );
});

test("retrieval rejects an invalid query vector", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector: [0.1, 0.2],
      userId: "user-123",
      materialId: "material-456",
    }),
    /queryVector must contain exactly 3 finite numbers/,
  );

  await assert.rejects(
    retrieveChunks({
      queryVector: [0.1, NaN, 0.3],
      userId: "user-123",
      materialId: "material-456",
    }),
    /queryVector must contain exactly 3 finite numbers/,
  );
});

test("retrieval rejects missing ownership identifiers", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "",
      materialId: "material-456",
    }),
    /userId must be a non-empty string/,
  );

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "",
    }),
    /materialId must be a non-empty string/,
  );
});

test("retrieval rejects invalid limits", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
      limit: 0,
    }),
    /limit must be a positive integer/,
  );
});

test("retrieval rejects a candidate limit smaller than the selection limit", async () => {
  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
      limit: 5,
      candidateLimit: 4,
    }),
    /candidateLimit cannot be smaller than limit/,
  );
});

test("retrieval supports explicitly supplied candidate and selection limits", async () => {
  let receivedArguments;

  const candidates = [
    createCandidate("point-1", 0.7),
    createCandidate("point-2", 0.9),
    createCandidate("point-3", 0.8),
  ];

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async (args) => {
      receivedArguments = args;
      return candidates;
    }),
    vectorSize: 3,
  });

  const result = await retrieveChunks({
    queryVector,
    userId: "user-123",
    materialId: "material-456",
    limit: 2,
    candidateLimit: 7,
  });

  assert.equal(receivedArguments.limit, 7);
  assert.equal(result.length, 2);

  assert.deepEqual(
    result.map((candidate) => candidate.score),
    [0.9, 0.8],
  );
});

test("retrieval propagates Qdrant failures unchanged", async () => {
  const qdrantError = new Error("Qdrant connection failed");

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => {
      throw qdrantError;
    }),
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "user-123",
      materialId: "material-456",
    }),
    (error) => error === qdrantError,
  );
});

test("retrieval requires a Qdrant query dependency", () => {
  assert.throws(
    () => createRetrievalService({}),
    /qdrantService.queryChunks must be a function/,
  );
});
