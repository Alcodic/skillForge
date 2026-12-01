import test from "node:test";
import assert from "node:assert/strict";

import { createQdrantService } from "../src/services/qdrantService.js";

const config = {
  url: "http://localhost:6333",
  apiKey: undefined,
  collectionName: "skillforge_chunks_v1",
  vectorSize: 1024,
  distance: "Cosine",
};

const queryVector = Array(1024).fill(0.1);

const filter = {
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
};

test("queries the configured collection with the supplied vector and filter", async () => {
  let receivedCollection;
  let receivedArguments;

  const expectedPoints = [
    {
      id: "point-1",
      score: 0.95,
      payload: {
        chunkId: "chunk-1",
        userId: "user-123",
        materialId: "material-456",
        text: "Example chunk",
      },
    },
  ];

  const client = {
    query: async (collectionName, args) => {
      receivedCollection = collectionName;
      receivedArguments = args;

      return { points: expectedPoints };
    },
  };

  const qdrantService = createQdrantService({ client, config });

  const result = await qdrantService.queryChunks({
    queryVector,
    filter,
    limit: 5,
  });

  assert.equal(receivedCollection, "skillforge_chunks_v1");

  assert.deepEqual(receivedArguments, {
    query: queryVector,
    filter,
    limit: 5,
    with_payload: true,
    with_vector: false,
  });

  assert.deepEqual(result, expectedPoints);
});

test("returns an empty array when Qdrant returns no points", async () => {
  const client = {
    query: async () => ({ points: [] }),
  };

  const qdrantService = createQdrantService({ client, config });

  const result = await qdrantService.queryChunks({
    queryVector,
    filter,
    limit: 5,
  });

  assert.deepEqual(result, []);
});

test("propagates the original Qdrant query error", async () => {
  const qdrantError = new Error("Qdrant query failed");

  const client = {
    query: async () => {
      throw qdrantError;
    },
  };

  const qdrantService = createQdrantService({ client, config });

  await assert.rejects(
    qdrantService.queryChunks({
      queryVector,
      filter,
      limit: 5,
    }),
    (error) => error === qdrantError,
  );
});
