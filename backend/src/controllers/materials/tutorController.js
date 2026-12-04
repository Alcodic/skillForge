import mongoose from "mongoose";

import Conversation from "../../models/Conversation.js";
import materialAccessService from "../../services/materialAccessService.js";
import { getTutorRuntime } from "../../services/tutorRuntime.js";

import Message from "../../models/Message.js";

const ERROR_STATUS_MAP = {
  INVALID_TUTOR_REQUEST: 400,
  CONVERSATION_NOT_FOUND: 404,
  IDEMPOTENCY_KEY_REUSED: 409,
  REQUEST_IN_PROGRESS: 409,
  REQUEST_FAILED: 503,
  PERSISTENCE_CONFLICT: 409,
  PERSISTENCE_INCONSISTENCY: 500,
  INVALID_AI_RESULT: 502,
  AI_REQUEST_FAILED: 502,
  LLM_CONFIGURATION_ERROR: 503,
  LLM_PROVIDER_UNAVAILABLE: 503,
};

const sendError = (res, error) => {
  const statusCode =
    ERROR_STATUS_MAP[error?.code] ??
    (Number.isInteger(error?.statusCode) ? error.statusCode : 500);

  const safeMessage =
    statusCode === 500
      ? "The tutor request could not be completed."
      : error?.message || "The tutor request could not be completed.";

  return res.status(statusCode).json({
    success: false,
    message: safeMessage,
    ...(typeof error?.retryable === "boolean"
      ? { retryable: error.retryable }
      : {}),
  });
};

const serializeMessage = (message) => ({
  id: message._id,
  role: message.role,
  content: message.content,
  sources: message.sources ?? [],
  status: message.status,
  createdAt: message.createdAt,
});

const createTutorController = ({
  ConversationModel = Conversation,
  MessageModel = Message,
  materialAccessServiceInstance = materialAccessService,
  getTutorPersistenceServiceInstance = () =>
    getTutorRuntime().tutorPersistenceService,
} = {}) => {
  const getConversations = async (req, res) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          success: false,
          message: "Authentication is required.",
        });
      }

      const material = await materialAccessServiceInstance.getReadyMaterial({
        materialId: req.params.id,
        userId: req.userId,
      });

      const conversations = await ConversationModel.find({
        userId: req.userId,
        materialId: material._id,
        status: "ACTIVE",
      })
        .select("_id materialId title status lastMessageAt createdAt updatedAt")
        .sort({ updatedAt: -1 })
        .lean();

      return res.status(200).json({
        success: true,
        data: {
          conversations: conversations.map((conversation) => ({
            id: conversation._id,
            materialId: conversation.materialId,
            title: conversation.title,
            status: conversation.status,
            lastMessageAt: conversation.lastMessageAt,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          })),
        },
      });
    } catch (error) {
      return sendError(res, error);
    }
  };

  const getConversationMessages = async (req, res) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          success: false,
          message: "Authentication is required.",
        });
      }

      const { conversationId } = req.params;

      if (!mongoose.isValidObjectId(conversationId)) {
        return res.status(400).json({
          success: false,
          message: "A valid conversation ID is required.",
        });
      }

      const material = await materialAccessServiceInstance.getReadyMaterial({
        materialId: req.params.id,
        userId: req.userId,
      });

      const conversation = await ConversationModel.findOne({
        _id: conversationId,
        userId: req.userId,
        materialId: material._id,
        status: "ACTIVE",
      }).select("_id");

      if (!conversation) {
        return res.status(404).json({
          success: false,
          message: "Conversation not found.",
        });
      }

      const messages = await MessageModel.find({
        conversationId,
        userId: req.userId,
        status: "COMPLETED",
      })
        .select("_id role content sources status createdAt")
        .sort({ createdAt: 1, _id: 1 })
        .lean();

      return res.status(200).json({
        success: true,
        data: {
          conversationId,
          messages: messages.map(serializeMessage),
        },
      });
    } catch (error) {
      return sendError(res, error);
    }
  };

  const createConversation = async (req, res) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          success: false,
          message: "Authentication is required.",
        });
      }

      const material = await materialAccessServiceInstance.getReadyMaterial({
        materialId: req.params.id,
        userId: req.userId,
      });

      const conversation = await ConversationModel.create({
        userId: req.userId,
        materialId: material._id,
        title: "New conversation",
        status: "ACTIVE",
      });

      return res.status(201).json({
        success: true,
        data: {
          conversation: {
            id: conversation._id,
            materialId: conversation.materialId,
            title: conversation.title,
            status: conversation.status,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          },
        },
      });
    } catch (error) {
      return sendError(res, error);
    }
  };

  const askQuestion = async (req, res) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          success: false,
          message: "Authentication is required.",
        });
      }

      const { conversationId, question } = req.body ?? {};

      if (
        typeof conversationId !== "string" ||
        !mongoose.isValidObjectId(conversationId) ||
        typeof question !== "string" ||
        !question.trim()
      ) {
        return res.status(400).json({
          success: false,
          message:
            "A valid conversationId and non-empty question are required.",
        });
      }

      if (!req.idempotencyKey) {
        return res.status(400).json({
          success: false,
          message: "Idempotency-Key header is required.",
        });
      }

      const tutorPersistenceService = getTutorPersistenceServiceInstance();

      const result = await tutorPersistenceService.ask({
        userId: req.userId,
        materialId: req.params.id,
        conversationId,
        question,
        idempotencyKey: req.idempotencyKey,
      });

      return res.status(200).json({
        success: true,
        data: {
          conversationId: result.conversationId,
          userMessage: serializeMessage(result.userMessage),
          assistantMessage: serializeMessage(result.assistantMessage),
          replayed: result.replayed,
          ...(typeof result.grounded === "boolean"
            ? { grounded: result.grounded }
            : {}),
          ...(result.model ? { model: result.model } : {}),
          ...(result.retrieval ? { retrieval: result.retrieval } : {}),
        },
      });
    } catch (error) {
      return sendError(res, error);
    }
  };

  return {
    getConversations,
    getConversationMessages,
    createConversation,
    askQuestion,
  };
};

const tutorController = createTutorController();

export { createTutorController, tutorController };
