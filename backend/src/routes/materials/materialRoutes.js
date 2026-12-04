import express from "express";

import { getReaderContent } from "../../controllers/materials/readerController.js";
import { tutorController } from "../../controllers/materials/tutorController.js";

import {
  getMaterials,
  getMaterialById,
  uploadMaterial,
  processMaterial,
} from "../../controllers/materials/materialController.js";

import { authMiddleware } from "../../middleware/authMiddleware.js";
import { uploadSingleFile } from "../../middleware/uploadMiddleware.js";
import { uploadErrorMiddleware } from "../../middleware/uploadErrorMiddleware.js";
import { validatePdfIntegrity } from "../../middleware/fileIntegrityMiddleware.js";
import { idempotencyMiddleware } from "../../middleware/idempotencyMiddleware.js";

const createMaterialRouter = ({
  tutorControllerInstance = tutorController,
  authMiddlewareInstance = authMiddleware,
  idempotencyMiddlewareInstance = idempotencyMiddleware,
} = {}) => {
  const router = express.Router();

  router.get("/", authMiddlewareInstance, getMaterials);

  router.post(
    "/:id/tutor/conversations",
    authMiddlewareInstance,
    tutorControllerInstance.createConversation,
  );

  router.post(
    "/:id/tutor/ask",
    authMiddlewareInstance,
    idempotencyMiddlewareInstance,
    tutorControllerInstance.askQuestion,
  );

  router.get(
    "/:id/tutor/conversations",
    authMiddlewareInstance,
    tutorControllerInstance.getConversations,
  );

  router.get(
    "/:id/tutor/conversations/:conversationId/messages",
    authMiddlewareInstance,
    tutorControllerInstance.getConversationMessages,
  );

  router.get("/:id", authMiddlewareInstance, getMaterialById);

  router.get("/:id/reader", authMiddlewareInstance, getReaderContent);

  router.post(
    "/",
    authMiddlewareInstance,
    idempotencyMiddlewareInstance,
    uploadSingleFile,
    validatePdfIntegrity,
    uploadMaterial,
    uploadErrorMiddleware,
  );

  router.post("/:id/process", authMiddlewareInstance, processMaterial);

  return router;
};

const router = createMaterialRouter();

export { createMaterialRouter };
export default router;
