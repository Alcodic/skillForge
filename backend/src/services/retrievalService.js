const DEFAULT_MINIMUM_SCORE = 0.37;

const createValidationError = (message) => new TypeError(message);

const createMetadataError = (message) => {
  const error = new Error(message);
  error.name = "RetrievalMetadataError";
  error.code = "RETRIEVAL_METADATA_MISMATCH";
  return error;
};

const validateIdentifier = (value, fieldName) => {
  if (typeof value !== "string" || !value.trim()) {
    throw createValidationError(`${fieldName} must be a non-empty string.`);
  }
};

export const createMaterialFilter = ({ userId, materialId }) => {
  validateIdentifier(userId, "userId");
  validateIdentifier(materialId, "materialId");

  return {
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
  };
};

const validateCandidate = (candidate, index) => {
  if (!candidate || typeof candidate !== "object") {
    throw createValidationError(
      `Retrieval candidate at index ${index} must be an object.`,
    );
  }

  if (typeof candidate.id !== "string" && !Number.isInteger(candidate.id)) {
    throw createValidationError(
      `Retrieval candidate at index ${index} must have a valid point ID.`,
    );
  }

  if (
    typeof candidate.score !== "number" ||
    !Number.isFinite(candidate.score)
  ) {
    throw createValidationError(
      `Retrieval candidate at index ${index} must have a finite score.`,
    );
  }

  if (
    !candidate.payload ||
    typeof candidate.payload !== "object" ||
    Array.isArray(candidate.payload)
  ) {
    throw createValidationError(
      `Retrieval candidate at index ${index} must have a valid payload.`,
    );
  }

  if (
    typeof candidate.payload.chunkId !== "string" ||
    !candidate.payload.chunkId.trim()
  ) {
    throw createValidationError(
      `Retrieval candidate at index ${index} must have a valid chunkId.`,
    );
  }
};

const mapRetrievedChunks = async ({
  rankedCandidates,
  DocumentChunk,
  userId,
  materialId,
}) => {
  if (rankedCandidates.length === 0) {
    return [];
  }

  const chunkIds = rankedCandidates.map(
    (candidate) => candidate.payload.chunkId,
  );

  const documents = await DocumentChunk.find({
    chunkId: { $in: chunkIds },
    userId,
    materialId,
  })
    .select("chunkId text sequence startOffset endOffset source qdrantPointId")
    .lean();

  if (!Array.isArray(documents)) {
    throw createMetadataError(
      "MongoDB chunk lookup returned an invalid result.",
    );
  }

  const documentsByChunkId = new Map(
    documents.map((document) => [document.chunkId, document]),
  );

  return rankedCandidates.map((candidate) => {
    const chunkId = candidate.payload.chunkId;
    const document = documentsByChunkId.get(chunkId);

    if (!document) {
      throw createMetadataError(
        `Trusted MongoDB metadata was not found for chunk ${chunkId}.`,
      );
    }

    if (
      typeof document.qdrantPointId !== "string" ||
      document.qdrantPointId !== String(candidate.id)
    ) {
      throw createMetadataError(
        `Qdrant point reference does not match MongoDB metadata for chunk ${chunkId}.`,
      );
    }

    return {
      chunkId: document.chunkId,
      pointId: candidate.id,
      score: candidate.score,
      text: document.text,
      sequence: document.sequence,
      startOffset: document.startOffset,
      endOffset: document.endOffset,
      ...(document.source !== undefined && {
        source: document.source,
      }),
    };
  });
};

export const createRetrievalService = ({
  qdrantService,
  DocumentChunk,
  vectorSize = 1024,
  minimumScore = DEFAULT_MINIMUM_SCORE,
} = {}) => {
  if (!qdrantService || typeof qdrantService.queryChunks !== "function") {
    throw new TypeError("qdrantService.queryChunks must be a function.");
  }

  if (!DocumentChunk || typeof DocumentChunk.find !== "function") {
    throw new TypeError("DocumentChunk.find must be a function.");
  }

  if (!Number.isInteger(vectorSize) || vectorSize <= 0) {
    throw new TypeError("vectorSize must be a positive integer.");
  }

  if (typeof minimumScore !== "number" || !Number.isFinite(minimumScore)) {
    throw new TypeError("minimumScore must be a finite number.");
  }

  return async ({
    queryVector,
    userId,
    materialId,
    limit = 5,
    candidateLimit,
  } = {}) => {
    validateIdentifier(userId, "userId");
    validateIdentifier(materialId, "materialId");

    if (
      !Array.isArray(queryVector) ||
      queryVector.length !== vectorSize ||
      !queryVector.every(
        (value) => typeof value === "number" && Number.isFinite(value),
      )
    ) {
      throw createValidationError(
        `queryVector must contain exactly ${vectorSize} finite numbers.`,
      );
    }

    if (!Number.isInteger(limit) || limit <= 0) {
      throw createValidationError("limit must be a positive integer.");
    }

    const resolvedCandidateLimit = candidateLimit ?? Math.max(10, limit);

    if (
      !Number.isInteger(resolvedCandidateLimit) ||
      resolvedCandidateLimit <= 0
    ) {
      throw createValidationError("candidateLimit must be a positive integer.");
    }

    if (resolvedCandidateLimit < limit) {
      throw createValidationError(
        "candidateLimit cannot be smaller than limit.",
      );
    }

    const filter = createMaterialFilter({ userId, materialId });

    const candidates = await qdrantService.queryChunks({
      queryVector,
      filter,
      limit: resolvedCandidateLimit,
    });

    if (!Array.isArray(candidates)) {
      throw createValidationError("Qdrant retrieval results must be an array.");
    }

    candidates.forEach(validateCandidate);

    const rankedCandidates = candidates
      .filter((candidate) => candidate.score >= minimumScore)
      .map((candidate, index) => ({ candidate, index }))
      .sort((a, b) => {
        const scoreDifference = b.candidate.score - a.candidate.score;
        return scoreDifference || a.index - b.index;
      })
      .map(({ candidate }) => candidate)
      .slice(0, limit);

    return mapRetrievedChunks({
      rankedCandidates,
      DocumentChunk,
      userId,
      materialId,
    });
  };
};
