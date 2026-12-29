import mongoose from "mongoose";

import LearningMaterial from "../models/LearningMaterial.js";
import MaterialDeletionOperation from "../models/MaterialDeletionOperation.js";

import { createMaterialDeletionAuthorizationService } from "./materialDeletionAuthorizationService.js";

import { createDeletionOperationAccessService } from "./deletionOperationAccessService.js";

const isMaterialDeletionDuplicate = (error) => {
  const keyPattern = error?.keyPattern;

  return (
    error?.code === 11000 &&
    keyPattern?.materialId === 1 &&
    keyPattern?.userId === 1 &&
    Object.keys(keyPattern).length === 2
  );
};

const validateDependency = (
  dependency,
  name,
  requiredMethods,
  { allowFunction = false } = {},
) => {
  const isObject = dependency !== null && typeof dependency === "object";

  const isAllowedFunction = allowFunction && typeof dependency === "function";

  if (!isObject && !isAllowedFunction) {
    throw new TypeError(`${name} must be an object.`);
  }

  for (const method of requiredMethods) {
    if (typeof dependency[method] !== "function") {
      throw new TypeError(`${name} must provide a ${method}() method.`);
    }
  }
};

export const createMaterialDeletionOrchestrationService = ({
  learningMaterialModel = LearningMaterial,
  deletionOperationModel = MaterialDeletionOperation,
  materialDeletionAuthorization,
  deletionOperationAccess,
  mongooseInstance = mongoose,
} = {}) => {
  validateDependency(
    learningMaterialModel,
    "learningMaterialModel",
    ["findOne", "updateOne"],
    { allowFunction: true },
  );

  validateDependency(
    deletionOperationModel,
    "deletionOperationModel",
    ["findOne", "create"],
    { allowFunction: true },
  );

  validateDependency(mongooseInstance, "mongooseInstance", [
    "startSession",
    "isValidObjectId",
  ]);

  const resolvedMaterialDeletionAuthorization =
    materialDeletionAuthorization === undefined
      ? createMaterialDeletionAuthorizationService({
          learningMaterialModel,
        })
      : materialDeletionAuthorization;

  const resolvedDeletionOperationAccess =
    deletionOperationAccess === undefined
      ? createDeletionOperationAccessService({
          deletionOperationModel,
        })
      : deletionOperationAccess;

  validateDependency(
    resolvedMaterialDeletionAuthorization,
    "materialDeletionAuthorization",
    ["getDeletableMaterial"],
  );

  validateDependency(
    resolvedDeletionOperationAccess,
    "deletionOperationAccess",
    ["getOwnedDeletionOperation"],
  );

  const requestMaterialDeletion = async ({ materialId, userId } = {}) => {
    // 1. Validate identifiers before querying MongoDB.
    if (!mongooseInstance.isValidObjectId(materialId)) {
      const error = new Error("Invalid material ID.");
      error.statusCode = 400;
      throw error;
    }

    if (!mongooseInstance.isValidObjectId(userId)) {
      const error = new Error("Unauthenticated.");
      error.statusCode = 401;
      throw error;
    }

    // 2. Check whether a deletion operation already exists.
    const existingOperation = await deletionOperationModel.findOne({
      materialId,
      userId,
    });

    // 3. Return the existing operation without starting another deletion.
    if (existingOperation) {
      return existingOperation;
    }

    // 4. Continue with the existing authorization and transaction flow.
    const material =
      await resolvedMaterialDeletionAuthorization.getDeletableMaterial({
        materialId,
        userId,
      });

    // 5. Start a MongoDB session.
    const session = await mongooseInstance.startSession();

    let preserveOriginalError = false;

    try {
      validateDependency(session, "mongooseSession", [
        "withTransaction",
        "endSession",
      ]);

      const transactionResult = await session.withTransaction(async () => {
        // Create the durable deletion operation.
        const [createdOperation] = await deletionOperationModel.create(
          [
            {
              materialId: material._id,
              userId: material.userId,
              storageReference: material.storageReference,
            },
          ],
          { session },
        );

        if (!createdOperation) {
          throw new Error("Deletion operation could not be created.");
        }

        // Atomically claim the material.
        const claimResult = await learningMaterialModel.updateOne(
          {
            _id: material._id,
            userId: material.userId,
            processingStatus: {
              $in: ["QUEUED", "PROCESSING", "READY", "FAILED"],
            },
            deletionClaimedAt: null,
          },
          {
            $set: {
              deletionClaimedAt: new Date(),
            },
          },
          { session },
        );

        if (claimResult.matchedCount !== 1) {
          throw new Error("Material could not be claimed for deletion.");
        }

        return createdOperation;
      });

      if (!transactionResult) {
        throw new Error("Material deletion transaction was not completed.");
      }

      return transactionResult;
    } catch (error) {
      preserveOriginalError = true;

      if (!isMaterialDeletionDuplicate(error)) {
        throw error;
      }

      let existingOperation;

      try {
        existingOperation = await deletionOperationModel.findOne({
          materialId,
          userId,
        });
      } catch (recoveryError) {
        throw recoveryError;
      }

      if (existingOperation) {
        // The duplicate-key conflict was successfully recovered.
        // A subsequent session cleanup failure must not be hidden.
        preserveOriginalError = false;
        return existingOperation;
      }

      throw error;
    } finally {
      try {
        await session.endSession();
      } catch (cleanupError) {
        if (!preserveOriginalError) {
          throw cleanupError;
        }
      }
    }
  };

  const getDeletionOperation = async ({ operationId, userId } = {}) => {
    return resolvedDeletionOperationAccess.getOwnedDeletionOperation({
      operationId,
      userId,
    });
  };

  const retryMaterialDeletion = async ({ operationId, userId } = {}) => {
    // 1. Retrieve the operation and verify ownership.
    const operation =
      await resolvedDeletionOperationAccess.getOwnedDeletionOperation({
        operationId,
        userId,
      });

    // 2. Manual retry is permitted only when recovery is required.
    if (operation.status !== "RETRY_REQUIRED") {
      const error = new Error(
        `Material deletion cannot be retried in its current state: ${operation.status}.`,
      );
      error.statusCode = 409;
      throw error;
    }

    // 3. The operation is already durably eligible for recovery.
    // The future recovery scheduler will discover it.
    // Do not modify task progress or worker lease ownership here.
    return operation;
  };

  return {
    requestMaterialDeletion,
    getDeletionOperation,
    retryMaterialDeletion,
  };
};

const materialDeletionOrchestrationService =
  createMaterialDeletionOrchestrationService();

export default materialDeletionOrchestrationService;
