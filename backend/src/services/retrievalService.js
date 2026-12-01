const createValidationError = (message) => new TypeError(message);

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
};

export const createRetrievalService = ({
  qdrantService,
  vectorSize = 1024,
} = {}) => {
  if (!qdrantService || typeof qdrantService.queryChunks !== "function") {
    throw new TypeError("qdrantService.queryChunks must be a function.");
  }

  if (!Number.isInteger(vectorSize) || vectorSize <= 0) {
    throw new TypeError("vectorSize must be a positive integer.");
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
      .map((candidate, index) => ({ candidate, index }))
      .sort((a, b) => {
        const scoreDifference = b.candidate.score - a.candidate.score;

        return scoreDifference || a.index - b.index;
      })
      .map(({ candidate }) => candidate);

    return rankedCandidates.slice(0, limit);
  };
};
