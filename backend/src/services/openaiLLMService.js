import OpenAI from "openai";

const DEFAULT_MODEL = "gpt-6-luna";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 4_000;
const DEFAULT_REASONING_EFFORT = "medium";

export class LLMServiceError extends Error {
  constructor({ code, message, retryable }) {
    super(message);
    this.name = "LLMServiceError";
    this.code = code;
    this.retryable = retryable;
  }
}

const classifyProviderError = (error) => {
  const status = error?.status;
  const errorName = error?.name ?? "";
  const errorCode = error?.code ?? "";

  const isTimeout =
    status === 408 ||
    errorName.toLowerCase().includes("timeout") ||
    ["ETIMEDOUT", "ECONNABORTED"].includes(errorCode);

  if (isTimeout) {
    return {
      code: "LLM_TIMEOUT",
      message: "The AI service request timed out. Please retry.",
      retryable: true,
    };
  }

  const isConnectionFailure =
    errorName === "APIConnectionError" ||
    ["ECONNRESET", "ECONNREFUSED", "EAI_AGAIN"].includes(errorCode);

  if (isConnectionFailure) {
    return {
      code: "LLM_CONNECTION_ERROR",
      message: "The AI service is temporarily unavailable. Please retry.",
      retryable: true,
    };
  }

  if (status === 429) {
    return {
      code: "LLM_RATE_LIMITED",
      message: "The AI service is temporarily busy. Please retry later.",
      retryable: true,
    };
  }

  if (status === 409 || (status >= 500 && status <= 599)) {
    return {
      code: "LLM_PROVIDER_UNAVAILABLE",
      message: "The AI service is temporarily unavailable. Please retry.",
      retryable: true,
    };
  }

  return {
    code: "LLM_PROVIDER_REJECTED",
    message: "The AI service could not process this request.",
    retryable: false,
  };
};

export const createOpenAILLMService = ({
  client,
  model = DEFAULT_MODEL,
  reasoningEffort = DEFAULT_REASONING_EFFORT,
  maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
} = {}) => {
  if (!client || typeof client.responses?.create !== "function") {
    throw new TypeError("A valid OpenAI Responses API client is required.");
  }

  if (typeof model !== "string" || !model.trim()) {
    throw new TypeError("A valid LLM model name is required.");
  }

  return {
    async generate({ systemPrompt, userPrompt }) {
      if (
        typeof systemPrompt !== "string" ||
        !systemPrompt.trim() ||
        typeof userPrompt !== "string" ||
        !userPrompt.trim()
      ) {
        throw new LLMServiceError({
          code: "LLM_INVALID_INPUT",
          message: "The AI request is invalid.",
          retryable: false,
        });
      }

      let response;

      try {
        response = await client.responses.create({
          model,
          reasoning: {
            effort: reasoningEffort,
          },
          max_output_tokens: maxOutputTokens,
          input: [
            {
              role: "system",
              content: systemPrompt,
            },
            {
              role: "user",
              content: userPrompt,
            },
          ],
        });
      } catch (error) {
        // Detailed provider diagnostics are development-only.
        if (process.env.NODE_ENV !== "production") {
          console.error("[OpenAI diagnostic]", {
            errorName: error?.name,
            errorMessage: error?.message,
            errorCode: error?.code,
            errorStatus: error?.status,
            causeName: error?.cause?.name,
            causeMessage: error?.cause?.message,
            causeCode: error?.cause?.code,
          });
        }

        const classification = classifyProviderError(error);

        throw new LLMServiceError(classification);
      }

      if (
        typeof response?.output_text !== "string" ||
        !response.output_text.trim()
      ) {
        throw new LLMServiceError({
          code: "LLM_INVALID_RESPONSE",
          message: "The AI service returned an invalid response.",
          retryable: false,
        });
      }

      return {
        text: response.output_text.trim(),
        model: {
          provider: "openai",
          name:
            typeof response.model === "string" && response.model.trim()
              ? response.model
              : model,
        },
      };
    },
  };
};

/**
 * Runtime factory.
 *
 * SDK-level automatic retries are disabled. The SDK enforces the
 * configured request timeout. Application-level retry ownership
 * will be handled separately by the tutor service.
 */
export const createConfiguredOpenAILLMService = ({
  apiKey = process.env.OPENAI_API_KEY,
  model = DEFAULT_MODEL,
} = {}) => {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new LLMServiceError({
      code: "LLM_CONFIGURATION_ERROR",
      message: "The AI service is not configured.",
      retryable: false,
    });
  }

  const client = new OpenAI({
    apiKey,
    timeout: DEFAULT_TIMEOUT_MS,
    maxRetries: 0,
  });

  return createOpenAILLMService({
    client,
    model,
  });
};
