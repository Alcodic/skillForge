import { INSUFFICIENT_EVIDENCE_MESSAGE } from "./groundedResponseValidator.js";

const validateDependencies = (dependencies = {}) => {
  const {
    materialAccessService,
    queryEmbeddingService,
    retrievalService,
    promptContextBuilder,
    llmService,
    groundedResponseValidator,
  } = dependencies ?? {};

  if (
    !materialAccessService ||
    typeof materialAccessService.getReadyMaterial !== "function"
  ) {
    throw new TypeError(
      "materialAccessService.getReadyMaterial must be a function.",
    );
  }

  if (typeof queryEmbeddingService !== "function") {
    throw new TypeError("queryEmbeddingService must be a function.");
  }

  if (typeof retrievalService !== "function") {
    throw new TypeError("retrievalService must be a function.");
  }

  if (typeof promptContextBuilder !== "function") {
    throw new TypeError("promptContextBuilder must be a function.");
  }

  if (!llmService || typeof llmService.generate !== "function") {
    throw new TypeError("llmService.generate must be a function.");
  }

  if (typeof groundedResponseValidator !== "function") {
    throw new TypeError("groundedResponseValidator must be a function.");
  }
};

const validateRequest = ({ userId, materialId, question }) => {
  if (typeof userId !== "string" || !userId.trim()) {
    throw new TypeError("userId must be a non-empty string.");
  }

  if (typeof materialId !== "string" || !materialId.trim()) {
    throw new TypeError("materialId must be a non-empty string.");
  }

  if (typeof question !== "string" || !question.trim()) {
    throw new TypeError("question must be a non-empty string.");
  }
};

const getAuthorizedIdentifiers = (material, { userId, materialId }) => {
  if (
    !material ||
    material._id === undefined ||
    material.userId === undefined
  ) {
    throw new Error(
      "Material authorization returned incomplete material data.",
    );
  }

  const authorizedMaterialId = String(material._id);
  const authorizedUserId = String(material.userId);

  if (authorizedMaterialId !== materialId || authorizedUserId !== userId) {
    throw new Error(
      "Material authorization returned inconsistent ownership data.",
    );
  }

  return {
    materialId: authorizedMaterialId,
    userId: authorizedUserId,
  };
};

const validatePromptContext = (promptContext) => {
  if (
    !promptContext ||
    typeof promptContext !== "object" ||
    typeof promptContext.systemPrompt !== "string" ||
    typeof promptContext.userPrompt !== "string" ||
    !Array.isArray(promptContext.sources) ||
    !Number.isInteger(promptContext.contextCharacters) ||
    promptContext.contextCharacters < 0
  ) {
    throw new Error("Prompt context builder returned an invalid result.");
  }
};

const validateLLMResult = (result) => {
  if (
    !result ||
    typeof result !== "object" ||
    typeof result.text !== "string" ||
    !result.text.trim() ||
    !result.model ||
    typeof result.model.provider !== "string" ||
    !result.model.provider.trim() ||
    typeof result.model.name !== "string" ||
    !result.model.name.trim()
  ) {
    throw new Error("LLM service returned an invalid response.");
  }
};

export const createAIOrchestrator = (dependencies) => {
  validateDependencies(dependencies);

  const {
    materialAccessService,
    queryEmbeddingService,
    retrievalService,
    promptContextBuilder,
    llmService,
    groundedResponseValidator,
  } = dependencies;

  const ask = async ({ userId, materialId, question } = {}) => {
    validateRequest({ userId, materialId, question });

    // 1. Authorize the learner and confirm the material is READY.
    const material = await materialAccessService.getReadyMaterial({
      materialId,
      userId,
    });

    // Use only identifiers confirmed by the authorization result.
    const authorizedIds = getAuthorizedIdentifiers(material, {
      userId,
      materialId,
    });

    // 2. Convert the learner's question into a query embedding.
    const queryEmbedding = await queryEmbeddingService(question);

    if (!queryEmbedding || !Array.isArray(queryEmbedding.embedding)) {
      throw new Error("Query embedding service returned an invalid result.");
    }

    // 3. Retrieve chunks within the authorized ownership scope.
    const chunks = await retrievalService({
      queryVector: queryEmbedding.embedding,
      userId: authorizedIds.userId,
      materialId: authorizedIds.materialId,
    });

    if (!Array.isArray(chunks)) {
      throw new Error("Retrieval service must return an array of chunks.");
    }

    // 4. Construct bounded context and prompts from retrieved chunks.
    const promptContext = promptContextBuilder({
      question,
      chunks,
    });

    validatePromptContext(promptContext);

    // No trusted source means there is no evidence to ground an answer.
    // Return the standard abstention response without calling the LLM.
    if (promptContext.sources.length === 0) {
      return {
        answer: INSUFFICIENT_EVIDENCE_MESSAGE,
        sources: [],
        grounded: false,
        retrieval: {
          retrievedChunkCount: chunks.length,
          contextChunkCount: 0,
          contextCharacters: promptContext.contextCharacters,
        },
      };
    }

    // 5. Generate the tutor response through the provider-independent
    //    LLM service interface.
    const llmResult = await llmService.generate({
      systemPrompt: promptContext.systemPrompt,
      userPrompt: promptContext.userPrompt,
    });

    validateLLMResult(llmResult);

    const citationPattern = /\[\[chunk:([^\]\s]+)\]\]/g;

    const generatedCitationIds = [
      ...new Set(
        [...llmResult.text.matchAll(citationPattern)].map((match) => match[1]),
      ),
    ];

    const trustedSourceIds = promptContext.sources.map(
      (source) => source.chunkId,
    );

    const unknownCitationIds = generatedCitationIds.filter(
      (chunkId) => !trustedSourceIds.includes(chunkId),
    );

    if (unknownCitationIds.length > 0) {
      console.error("[Tutor] Citation mismatch detected", {
        generatedCitationCount: generatedCitationIds.length,
        trustedSourceCount: trustedSourceIds.length,
        unknownCitationCount: unknownCitationIds.length,
      });
    }

    const validatedResponse = groundedResponseValidator({
      answer: llmResult.text,
      sources: promptContext.sources,
    });

    // 6. Normalize the response into the SkillForge application contract.
    return {
      answer: validatedResponse.answer,
      sources: validatedResponse.sources,
      grounded: validatedResponse.grounded,
      model: {
        provider: llmResult.model.provider,
        name: llmResult.model.name,
      },
      retrieval: {
        retrievedChunkCount: chunks.length,
        contextChunkCount: promptContext.sources.length,
        contextCharacters: promptContext.contextCharacters,
      },
    };
  };

  return { ask };
};
