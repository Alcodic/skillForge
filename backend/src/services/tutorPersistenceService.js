const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;

export class TutorPersistenceError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = "TutorPersistenceError";
    this.code = code;
    this.retryable = retryable;
  }
}

const isDuplicateKeyError = (error) => error?.code === 11000;

const toSafeErrorCode = (error) => {
  const code = error?.code;

  if (typeof code === "string" && SAFE_ERROR_CODE_PATTERN.test(code)) {
    return code;
  }

  return "AI_REQUEST_FAILED";
};

const buildReplayResult = (userMessage, assistantMessage) => ({
  conversationId: userMessage.conversationId,
  userMessage,
  assistantMessage,
  replayed: true,
});

export const createTutorPersistenceService = ({
  Conversation,
  Message,
  aiOrchestrator,
}) => {
  if (!Conversation || !Message || !aiOrchestrator?.ask) {
    throw new Error("Tutor persistence dependencies are required.");
  }

  // Always scope assistant replies to the learner and conversation.
  const findAssistantReply = ({ userMessageId, userId, conversationId }) =>
    Message.findOne({
      replyToMessageId: userMessageId,
      userId,
      conversationId,
      role: "assistant",
    });

  const findExistingUserMessage = ({
    userId,
    conversationId,
    idempotencyKey,
  }) =>
    Message.findOne({
      userId,
      conversationId,
      role: "user",
      idempotencyKey,
    });

  const verifyConversation = async ({ userId, materialId, conversationId }) => {
    const conversation = await Conversation.findOne({
      _id: conversationId,
      userId,
      materialId,
      status: "ACTIVE",
    });

    if (!conversation) {
      throw new TutorPersistenceError(
        "CONVERSATION_NOT_FOUND",
        "The requested conversation was not found.",
      );
    }

    return conversation;
  };

  // Mark the learner message completed and verify its ownership-scoped persisted state.
  const completeUserMessage = async ({
    userMessageId,
    userId,
    conversationId,
  }) => {
    await Message.updateOne(
      {
        _id: userMessageId,
        userId,
        conversationId,
        role: "user",
        status: { $in: ["PENDING", "FAILED"] },
      },
      {
        $set: { status: "COMPLETED" },
        $unset: { errorCode: 1 },
      },
    );

    const refreshedUserMessage = await Message.findOne({
      _id: userMessageId,
      userId,
      conversationId,
      role: "user",
      status: "COMPLETED",
    });

    if (!refreshedUserMessage) {
      throw new TutorPersistenceError(
        "PERSISTENCE_INCONSISTENCY",
        "The completed response could not be safely recovered.",
      );
    }

    return refreshedUserMessage;
  };

  const replayOrReportExisting = async (userMessage) => {
    if (userMessage.status === "COMPLETED") {
      const assistantMessage = await findAssistantReply({
        userMessageId: userMessage._id,
        userId: userMessage.userId,
        conversationId: userMessage.conversationId,
      });

      if (!assistantMessage) {
        throw new TutorPersistenceError(
          "PERSISTENCE_INCONSISTENCY",
          "The completed response could not be recovered.",
        );
      }

      return buildReplayResult(userMessage, assistantMessage);
    }

    if (userMessage.status === "PENDING") {
      // Recover the narrow crash window where the assistant reply
      // was saved but the learner message was not yet marked complete.
      const assistantMessage = await findAssistantReply({
        userMessageId: userMessage._id,
        userId: userMessage.userId,
        conversationId: userMessage.conversationId,
      });

      if (assistantMessage) {
        const refreshedUserMessage = await completeUserMessage({
          userMessageId: userMessage._id,
          userId: userMessage.userId,
          conversationId: userMessage.conversationId,
        });

        return buildReplayResult(refreshedUserMessage, assistantMessage);
      }

      throw new TutorPersistenceError(
        "REQUEST_IN_PROGRESS",
        "This question is already being processed.",
        { retryable: true },
      );
    }

    throw new TutorPersistenceError(
      "REQUEST_FAILED",
      "The previous attempt failed. Retry using the same idempotency key.",
      { retryable: true },
    );
  };

  const ask = async ({
    userId,
    materialId,
    conversationId,
    question,
    idempotencyKey,
  }) => {
    if (
      !userId ||
      !materialId ||
      !conversationId ||
      typeof question !== "string" ||
      !question.trim() ||
      typeof idempotencyKey !== "string" ||
      !idempotencyKey.trim() ||
      idempotencyKey.trim().length > 128
    ) {
      throw new TutorPersistenceError(
        "INVALID_TUTOR_REQUEST",
        "The tutor request is invalid.",
      );
    }

    const normalizedKey = idempotencyKey.trim();

    await verifyConversation({
      userId,
      materialId,
      conversationId,
    });

    let userMessage = await findExistingUserMessage({
      userId,
      conversationId,
      idempotencyKey: normalizedKey,
    });

    if (userMessage) {
      if (userMessage.content !== question) {
        throw new TutorPersistenceError(
          "IDEMPOTENCY_KEY_REUSED",
          "This idempotency key was already used for a different question.",
        );
      }

      // Recover an assistant reply that may already have been persisted.
      const existingAssistant = await findAssistantReply({
        userMessageId: userMessage._id,
        userId: userMessage.userId,
        conversationId: userMessage.conversationId,
      });

      if (existingAssistant) {
        const refreshedUserMessage = await completeUserMessage({
          userMessageId: userMessage._id,
          userId: userMessage.userId,
          conversationId: userMessage.conversationId,
        });

        return buildReplayResult(refreshedUserMessage, existingAssistant);
      }

      if (userMessage.status === "FAILED") {
        // Compare-and-set: only one concurrent retry can reclaim
        // this failed learner message.
        userMessage = await Message.findOneAndUpdate(
          {
            _id: userMessage._id,
            userId,
            conversationId,
            role: "user",
            status: "FAILED",
          },
          {
            $set: { status: "PENDING" },
            $unset: { errorCode: 1 },
          },
          { returnDocument: "after" },
        );

        if (!userMessage) {
          const latestMessage = await findExistingUserMessage({
            userId,
            conversationId,
            idempotencyKey: normalizedKey,
          });

          if (!latestMessage) {
            throw new TutorPersistenceError(
              "PERSISTENCE_CONFLICT",
              "The previous request could not be recovered safely.",
            );
          }

          return replayOrReportExisting(latestMessage);
        }
      } else {
        return replayOrReportExisting(userMessage);
      }
    } else {
      try {
        userMessage = await Message.create({
          conversationId,
          userId,
          role: "user",
          content: question,
          idempotencyKey: normalizedKey,
          status: "PENDING",
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }

        // A concurrent request won the unique idempotency-key race.
        const existingMessage = await findExistingUserMessage({
          userId,
          conversationId,
          idempotencyKey: normalizedKey,
        });

        if (!existingMessage) {
          throw new TutorPersistenceError(
            "PERSISTENCE_CONFLICT",
            "The request could not be safely recovered.",
          );
        }

        if (existingMessage.content !== question) {
          throw new TutorPersistenceError(
            "IDEMPOTENCY_KEY_REUSED",
            "This idempotency key was already used for a different question.",
          );
        }

        return replayOrReportExisting(existingMessage);
      }
    }

    try {
      const result = await aiOrchestrator.ask({
        userId,
        materialId,
        question,
      });

      if (
        !result ||
        typeof result.answer !== "string" ||
        !result.answer.trim() ||
        !Array.isArray(result.sources) ||
        typeof result.grounded !== "boolean"
      ) {
        throw new TutorPersistenceError(
          "INVALID_AI_RESULT",
          "The AI response could not be safely processed.",
        );
      }

      // aiOrchestrator returns only after grounded-response validation.
      // The unique replyToMessageId index prevents duplicate assistant replies.
      let assistantMessage;

      try {
        assistantMessage = await Message.create({
          conversationId,
          userId,
          role: "assistant",
          content: result.answer,
          sources: result.sources,
          status: "COMPLETED",
          replyToMessageId: userMessage._id,
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }

        // Recover the existing assistant reply instead of creating another.
        assistantMessage = await findAssistantReply({
          userMessageId: userMessage._id,
          userId: userMessage.userId,
          conversationId: userMessage.conversationId,
        });

        if (!assistantMessage) {
          throw new TutorPersistenceError(
            "PERSISTENCE_CONFLICT",
            "The response could not be safely recovered.",
          );
        }
      }

      const completedUserMessage = await completeUserMessage({
        userMessageId: userMessage._id,
        userId: userMessage.userId,
        conversationId: userMessage.conversationId,
      });

      await Conversation.updateOne(
        { _id: conversationId, userId, materialId },
        {
          $set: { lastMessageAt: new Date() },
        },
      );

      return {
        conversationId,
        userMessage: completedUserMessage,
        assistantMessage,
        replayed: false,
        grounded: result.grounded,
        model: result.model,
        retrieval: result.retrieval,
      };
    } catch (error) {
      const safeCode = toSafeErrorCode(error);

      console.error("[Tutor] Request failed", {
        errorName: error?.name ?? "UnknownError",
        errorCode: safeCode,
        errorStack:
          process.env.NODE_ENV !== "production" ? error?.stack : undefined,
        providerStatus: error?.status ?? null,
        retryable: error?.retryable ?? false,
      });

      await Message.updateOne(
        {
          _id: userMessage._id,
          userId,
          conversationId,
          role: "user",

          status: "PENDING",
        },
        {
          $set: {
            status: "FAILED",
            errorCode: safeCode,
          },
        },
      );

      if (error instanceof TutorPersistenceError) {
        throw error;
      }

      throw new TutorPersistenceError(
        safeCode,
        "The tutor could not complete this request. You can retry safely.",
        { retryable: error?.retryable === true },
      );
    }
  };

  return { ask };
};
