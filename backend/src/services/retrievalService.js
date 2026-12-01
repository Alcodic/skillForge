// import { getQdrantConfig } from "../config/qdrant.js";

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

export const createRetrievalService = ({
  qdrantService,
  //   vectorSize = getQdrantConfig().vectorSize,
  vectorSize = 1024,
} = {}) => {
  if (!qdrantService || typeof qdrantService.queryChunks !== "function") {
    throw new TypeError("qdrantService.queryChunks must be a function.");
  }

  if (!Number.isInteger(vectorSize) || vectorSize <= 0) {
    throw new TypeError("vectorSize must be a positive integer.");
  }

  return async ({ queryVector, userId, materialId, limit = 5 } = {}) => {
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

    const filter = createMaterialFilter({ userId, materialId });

    return qdrantService.queryChunks({
      queryVector,
      filter,
      limit,
    });
  };
};

// export default createRetrievalService();
