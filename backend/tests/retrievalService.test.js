import test from "node:test";
import assert from "node:assert/strict";

import {
  createMaterialFilter,
  createRetrievalService,
} from "../src/services/retrievalService.js";

const queryVector = [0.1, 0.2, 0.3];

const userId = "user-123";
const materialId = "material-456";

const createQdrantServiceMock = (queryChunks = async () => []) => ({
  queryChunks,
});

const createCandidate = (id, score, chunkId = `chunk-${id}`) => ({
  id,
  score,
  payload: {
    chunkId,
    userId,
    materialId,
  },
});

const createDocument = ({
  chunkId,
  qdrantPointId,
  text = `Trusted text for ${chunkId}`,
  sequence = 0,
  startOffset = 0,
  endOffset = 100,
  source,
} = {}) => ({
  chunkId,
  qdrantPointId,
  text,
  sequence,
  startOffset,
  endOffset,
  ...(source !== undefined && { source }),
});

const createDocumentChunkMock = (documents = []) => {
  let receivedQuery;
  let receivedProjection;

  const DocumentChunk = {
    find(query) {
      receivedQuery = query;

      return {
        select(projection) {
          receivedProjection = projection;

          return {
            lean: async () => documents,
          };
        },
      };
    },
  };

  return {
    DocumentChunk,
    getReceivedQuery: () => receivedQuery,
    getReceivedProjection: () => receivedProjection,
  };
};

const createRetrieveChunks = ({
  candidates = [],
  documents = [],
  queryChunks,
} = {}) => {
  const qdrantService = createQdrantServiceMock(
    queryChunks ?? (async () => candidates),
  );

  const documentChunkMock = createDocumentChunkMock(documents);

  const retrieveChunks = createRetrievalService({
    qdrantService,
    DocumentChunk: documentChunkMock.DocumentChunk,
    vectorSize: 3,
  });

  return {
    retrieveChunks,
    qdrantService,
    ...documentChunkMock,
  };
};

const createMatchingDocuments = (candidates) =>
  candidates.map((candidate, index) =>
    createDocument({
      chunkId: candidate.payload.chunkId,
      qdrantPointId: String(candidate.id),
      sequence: index,
    }),
  );

test("createMaterialFilter applies both ownership constraints", () => {
  const filter = createMaterialFilter({
    userId,
    materialId,
  });

  assert.deepEqual(filter, {
    must: [
      {
        key: "userId",
        match: { value: userId },
      },
      {
        key: "materialId",
        match: { value: materialId },
      },
    ],
  });
});

test("retrieval forwards vector, ownership filter and candidate limit", async () => {
  let receivedArguments;

  const candidates = [createCandidate("point-1", 0.95)];

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
    queryChunks: async (args) => {
      receivedArguments = args;
      return candidates;
    },
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
    limit: 8,
  });

  assert.deepEqual(receivedArguments, {
    queryVector,
    filter: {
      must: [
        {
          key: "userId",
          match: { value: userId },
        },
        {
          key: "materialId",
          match: { value: materialId },
        },
      ],
    },
    limit: 10,
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].chunkId, "chunk-point-1");
  assert.equal(result[0].text, "Trusted text for chunk-point-1");
});

test("retrieval queries MongoDB using chunk IDs and both ownership constraints", async () => {
  const candidates = [
    createCandidate("point-1", 0.95),
    createCandidate("point-2", 0.85),
  ];

  const { retrieveChunks, getReceivedQuery } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
  });

  await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(getReceivedQuery(), {
    chunkId: {
      $in: ["chunk-point-1", "chunk-point-2"],
    },
    userId,
    materialId,
  });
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

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(
    result.map((chunk) => chunk.score),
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

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(
    result.map((chunk) => chunk.pointId),
    ["point-1", "point-2", "point-3"],
  );
});

test("retrieval preserves Qdrant ranking when MongoDB returns documents in a different order", async () => {
  const candidates = [
    createCandidate("point-1", 0.7),
    createCandidate("point-2", 0.95),
    createCandidate("point-3", 0.85),
  ];

  const documents = [
    createDocument({
      chunkId: "chunk-point-1",
      qdrantPointId: "point-1",
      sequence: 0,
    }),
    createDocument({
      chunkId: "chunk-point-2",
      qdrantPointId: "point-2",
      sequence: 1,
    }),
    createDocument({
      chunkId: "chunk-point-3",
      qdrantPointId: "point-3",
      sequence: 2,
    }),
  ].reverse();

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents,
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(
    result.map((chunk) => chunk.pointId),
    ["point-2", "point-3", "point-1"],
  );
});

test("retrieval excludes candidates below the minimum similarity score", async () => {
  const candidates = [
    createCandidate("point-1", 0.65),
    createCandidate("point-2", 0.36),
    createCandidate("point-3", 0.42),
    createCandidate("point-4", 0.2),
  ];

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments([candidates[0], candidates[2]]),
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(
    result.map((chunk) => chunk.score),
    [0.65, 0.42],
  );
});

test("retrieval includes candidates exactly at the minimum similarity score", async () => {
  const candidates = [
    createCandidate("point-1", 0.37),
    createCandidate("point-2", 0.36),
  ];

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments([candidates[0]]),
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].score, 0.37);
});

test("retrieval returns empty without querying MongoDB when no candidate meets the threshold", async () => {
  const candidates = [
    createCandidate("point-1", 0.32),
    createCandidate("point-2", 0.21),
    createCandidate("point-3", 0.15),
  ];

  const { retrieveChunks, getReceivedQuery } = createRetrieveChunks({
    candidates,
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(result, []);
  assert.equal(getReceivedQuery(), undefined);
});

test("retrieval supports an explicitly configured minimum similarity score", async () => {
  const candidates = [
    createCandidate("point-1", 0.55),
    createCandidate("point-2", 0.45),
  ];

  const documentChunkMock = createDocumentChunkMock(
    createMatchingDocuments([candidates[0]]),
  );

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => candidates),
    DocumentChunk: documentChunkMock.DocumentChunk,
    vectorSize: 3,
    minimumScore: 0.5,
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].score, 0.55);
});

test("retrieval rejects a non-finite minimum similarity score", () => {
  assert.throws(
    () =>
      createRetrievalService({
        qdrantService: createQdrantServiceMock(),
        DocumentChunk: createDocumentChunkMock().DocumentChunk,
        vectorSize: 3,
        minimumScore: NaN,
      }),
    /minimumScore must be a finite number/,
  );
});

test("retrieval returns trusted MongoDB chunk content and metadata", async () => {
  const candidate = {
    ...createCandidate("point-1", 0.95),
    payload: {
      ...createCandidate("point-1", 0.95).payload,
      text: "Untrusted Qdrant text",
      source: { pageStart: 999 },
    },
  };

  const source = {
    pageStart: 2,
    pageEnd: 3,
  };

  const { retrieveChunks } = createRetrieveChunks({
    candidates: [candidate],
    documents: [
      createDocument({
        chunkId: "chunk-point-1",
        qdrantPointId: "point-1",
        text: "Authoritative MongoDB text",
        sequence: 4,
        startOffset: 100,
        endOffset: 250,
        source,
      }),
    ],
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(result, [
    {
      chunkId: "chunk-point-1",
      pointId: "point-1",
      score: 0.95,
      text: "Authoritative MongoDB text",
      sequence: 4,
      startOffset: 100,
      endOffset: 250,
      source,
    },
  ]);
});

test("retrieval omits source when MongoDB metadata has no source", async () => {
  const candidate = createCandidate("point-1", 0.95);

  const { retrieveChunks } = createRetrieveChunks({
    candidates: [candidate],
    documents: [
      createDocument({
        chunkId: "chunk-point-1",
        qdrantPointId: "point-1",
      }),
    ],
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.equal(Object.hasOwn(result[0], "source"), false);
});

test("retrieval returns fewer than five candidates when fewer are available", async () => {
  const candidates = [
    createCandidate("point-1", 0.95),
    createCandidate("point-2", 0.85),
  ];

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((chunk) => chunk.chunkId),
    ["chunk-point-1", "chunk-point-2"],
  );
});

test("retrieval returns an empty result without querying MongoDB when no points match", async () => {
  const { retrieveChunks, getReceivedQuery } = createRetrieveChunks();

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
  });

  assert.deepEqual(result, []);
  assert.equal(getReceivedQuery(), undefined);
});

test("retrieval rejects a non-array Qdrant response", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    queryChunks: async () => null,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    /Qdrant retrieval results must be an array/,
  );
});

test("retrieval rejects candidates with invalid IDs", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [
      {
        score: 0.95,
        payload: {},
      },
    ],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    /must have a valid point ID/,
  );
});

test("retrieval rejects candidates with invalid scores", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [
      {
        id: "point-1",
        score: NaN,
        payload: {},
      },
    ],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    /must have a finite score/,
  );
});

test("retrieval rejects candidates with invalid payloads", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [
      {
        id: "point-1",
        score: 0.95,
        payload: null,
      },
    ],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    /must have a valid payload/,
  );
});

test("retrieval rejects candidates with missing chunk IDs", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [
      {
        id: "point-1",
        score: 0.95,
        payload: {},
      },
    ],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    /must have a valid chunkId/,
  );
});

test("retrieval rejects when MongoDB metadata is missing for a Qdrant result", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [createCandidate("point-1", 0.95)],
    documents: [],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    (error) =>
      error.name === "RetrievalMetadataError" &&
      error.code === "RETRIEVAL_METADATA_MISMATCH",
  );
});

test("retrieval rejects when MongoDB Qdrant point reference does not match", async () => {
  const { retrieveChunks } = createRetrieveChunks({
    candidates: [createCandidate("point-1", 0.95)],
    documents: [
      createDocument({
        chunkId: "chunk-point-1",
        qdrantPointId: "different-point",
      }),
    ],
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    (error) =>
      error.name === "RetrievalMetadataError" &&
      error.code === "RETRIEVAL_METADATA_MISMATCH",
  );
});

test("retrieval rejects an invalid MongoDB lookup result", async () => {
  const DocumentChunk = {
    find: () => ({
      select: () => ({
        lean: async () => null,
      }),
    }),
  };

  const retrieveChunks = createRetrievalService({
    qdrantService: createQdrantServiceMock(async () => [
      createCandidate("point-1", 0.95),
    ]),
    DocumentChunk,
    vectorSize: 3,
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
    }),
    (error) =>
      error.name === "RetrievalMetadataError" &&
      error.code === "RETRIEVAL_METADATA_MISMATCH",
  );
});

test("retrieval rejects an invalid query vector", async () => {
  const { retrieveChunks } = createRetrieveChunks();

  await assert.rejects(
    retrieveChunks({
      queryVector: [0.1, 0.2],
      userId,
      materialId,
    }),
    /queryVector must contain exactly 3 finite numbers/,
  );

  await assert.rejects(
    retrieveChunks({
      queryVector: [0.1, NaN, 0.3],
      userId,
      materialId,
    }),
    /queryVector must contain exactly 3 finite numbers/,
  );
});

test("retrieval rejects missing ownership identifiers", async () => {
  const { retrieveChunks } = createRetrieveChunks();

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId: "",
      materialId,
    }),
    /userId must be a non-empty string/,
  );

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId: "",
    }),
    /materialId must be a non-empty string/,
  );
});

test("retrieval rejects invalid limits", async () => {
  const { retrieveChunks } = createRetrieveChunks();

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
      limit: 0,
    }),
    /limit must be a positive integer/,
  );
});

test("retrieval rejects a candidate limit smaller than the selection limit", async () => {
  const { retrieveChunks } = createRetrieveChunks();

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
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

  const { retrieveChunks } = createRetrieveChunks({
    candidates,
    documents: createMatchingDocuments(candidates),
    queryChunks: async (args) => {
      receivedArguments = args;
      return candidates;
    },
  });

  const result = await retrieveChunks({
    queryVector,
    userId,
    materialId,
    limit: 2,
    candidateLimit: 7,
  });

  assert.equal(receivedArguments.limit, 7);
  assert.equal(result.length, 2);

  assert.deepEqual(
    result.map((chunk) => chunk.score),
    [0.9, 0.8],
  );
});

test("retrieval propagates Qdrant failures unchanged", async () => {
  const qdrantError = new Error("Qdrant connection failed");

  const { retrieveChunks } = createRetrieveChunks({
    queryChunks: async () => {
      throw qdrantError;
    },
  });

  await assert.rejects(
    retrieveChunks({
      queryVector,
      userId,
      materialId,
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

test("retrieval requires a DocumentChunk model dependency", () => {
  assert.throws(
    () =>
      createRetrievalService({
        qdrantService: createQdrantServiceMock(),
      }),
    /DocumentChunk.find must be a function/,
  );
});
