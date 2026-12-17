import mongoose from "mongoose";

import LearningMaterial from "../models/LearningMaterial.js";

const DELETABLE_STATUSES = ["QUEUED", "PROCESSING", "READY", "FAILED"];

export const createMaterialDeletionAuthorizationService = ({
  learningMaterialModel = LearningMaterial,
} = {}) => {
  const getDeletableMaterial = async ({ materialId, userId }) => {
    // 1. Validate material ID.
    if (!mongoose.isValidObjectId(materialId)) {
      const error = new Error("Invalid material ID.");
      error.statusCode = 400;
      throw error;
    }

    // 2. Validate authenticated user ID.
    if (!mongoose.isValidObjectId(userId)) {
      const error = new Error("Unauthenticated.");
      error.statusCode = 401;
      throw error;
    }

    // 3. Enforce ownership in the database query.
    const material = await learningMaterialModel.findOne({
      _id: materialId,
      userId,
    });

    // 4. Do not disclose whether a foreign-owned material exists.
    if (!material) {
      const error = new Error("Material not found.");
      error.statusCode = 404;
      throw error;
    }

    // 5. Only approved lifecycle states are deletable.
    if (!DELETABLE_STATUSES.includes(material.processingStatus)) {
      const error = new Error(
        "Material cannot be deleted in its current state.",
      );
      error.statusCode = 409;
      throw error;
    }

    return material;
  };

  return {
    getDeletableMaterial,
  };
};

export const materialDeletionAuthorizationService =
  createMaterialDeletionAuthorizationService();
