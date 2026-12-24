import mongoose from "mongoose";

import MaterialDeletionOperation from "../models/MaterialDeletionOperation.js";

export const createDeletionOperationAccessService = ({
  deletionOperationModel = MaterialDeletionOperation,
} = {}) => {
  const getOwnedDeletionOperation = async ({ operationId, userId }) => {
    // 1. Validate operation ID (UUID v4).
    const isValidOperationId =
      typeof operationId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        operationId,
      );

    if (!isValidOperationId) {
      const error = new Error("Invalid deletion operation ID.");
      error.statusCode = 400;
      throw error;
    }

    // 2. Validate authenticated user ID.
    if (typeof userId !== "string" || !mongoose.isValidObjectId(userId)) {
      const error = new Error("Unauthenticated.");
      error.statusCode = 401;
      throw error;
    }

    // 3. Enforce ownership directly in the database query.
    const operation = await deletionOperationModel.findOne({
      operationId,
      userId,
    });

    // 4. Do not disclose foreign-owned operations.
    if (!operation) {
      const error = new Error("Deletion operation not found.");
      error.statusCode = 404;
      throw error;
    }

    return operation;
  };

  return {
    getOwnedDeletionOperation,
  };
};

const deletionOperationAccessService = createDeletionOperationAccessService();

export default deletionOperationAccessService;
