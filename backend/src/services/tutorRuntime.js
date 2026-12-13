import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import DocumentChunk from "../models/DocumentChunk.js";

import materialAccessService from "./materialAccessService.js";
import { createConfiguredEmbeddingService } from "./createConfiguredEmbeddingService.js";
import { createQueryEmbeddingService } from "./queryEmbeddingService.js";
import { createQdrantService } from "./qdrantService.js";
import { createRetrievalService } from "./retrievalService.js";
import { createPromptContextBuilder } from "./promptContextBuilder.js";
import { createGroundedResponseValidator } from "./groundedResponseValidator.js";
import { createConfiguredOpenAILLMService } from "./openaiLLMService.js";
import { createAIOrchestrator } from "./aiOrchestrator.js";
import { createTutorPersistenceService } from "./tutorPersistenceService.js";

import { getEmbeddingConfig } from "../config/embedding.js";
import { getQdrantConfig } from "../config/qdrant.js";

const createTutorRuntime = ({
  env = process.env,

  ConversationModel = Conversation,
  MessageModel = Message,
  DocumentChunkModel = DocumentChunk,

  materialAccessServiceInstance = materialAccessService,

  embedTexts,
  qdrantService: injectedQdrantService,
  llmService: injectedLLMService,
} = {}) => {
  const embeddingConfig = getEmbeddingConfig(env);
  const qdrantConfig = getQdrantConfig(env);

  if (embeddingConfig.dimensions !== qdrantConfig.vectorSize) {
    throw new Error(
      "Embedding dimensions do not match the Qdrant vector size.",
    );
  }

  const resolvedEmbedTexts =
    embedTexts ??
    createConfiguredEmbeddingService({
      env,
      inputType: "query",
    });

  const queryEmbeddingService = createQueryEmbeddingService({
    embedTexts: resolvedEmbedTexts,
  });

  const qdrantService =
    injectedQdrantService ??
    createQdrantService({
      config: qdrantConfig,
    });

  const retrievalService = createRetrievalService({
    qdrantService,
    DocumentChunk: DocumentChunkModel,
    vectorSize: qdrantConfig.vectorSize,
  });

  const promptContextBuilder = createPromptContextBuilder();

  const llmService =
    injectedLLMService ??
    createConfiguredOpenAILLMService({
      apiKey: env.OPENAI_API_KEY,
    });

  const groundedResponseValidator = createGroundedResponseValidator();

  const aiOrchestrator = createAIOrchestrator({
    materialAccessService: materialAccessServiceInstance,
    queryEmbeddingService,
    retrievalService,
    promptContextBuilder,
    llmService,
    groundedResponseValidator,
  });

  const tutorPersistenceService = createTutorPersistenceService({
    Conversation: ConversationModel,
    Message: MessageModel,
    aiOrchestrator,
  });

  return {
    tutorPersistenceService,
     aiOrchestrator,
  };
};

let tutorRuntime;

const getTutorRuntime = () => {
  if (!tutorRuntime) {
    tutorRuntime = createTutorRuntime();
  }

  return tutorRuntime;
};

export { createTutorRuntime, getTutorRuntime };
