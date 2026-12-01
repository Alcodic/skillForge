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

test("retrieval forwards vector, ownership filter and requested limit", async () => {
  let receivedArguments;

  const expectedPoints = [{ id: "point-1", score: 0.95 }];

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
    limit: 8,
  });

  assert.deepEqual(result, expectedPoints);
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
