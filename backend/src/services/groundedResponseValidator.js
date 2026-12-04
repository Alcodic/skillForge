export const INSUFFICIENT_EVIDENCE_MESSAGE =
  "I couldn't find enough supporting information in this learning material to answer that question reliably. Try asking a more specific question or referring to a relevant section.";

export class GroundedResponseValidationError extends Error {
  constructor(message, code = "INVALID_GROUNDED_RESPONSE") {
    super(message);
    this.name = "GroundedResponseValidationError";
    this.code = code;
  }
}

const validateSource = (source) => {
  if (
    !source ||
    typeof source !== "object" ||
    typeof source.chunkId !== "string" ||
    !source.chunkId.trim()
  ) {
    throw new GroundedResponseValidationError(
      "Trusted source contains an invalid chunk ID.",
      "INVALID_TRUSTED_SOURCE",
    );
  }

  if (
    !Number.isInteger(source.sequence) ||
    source.sequence < 0 ||
    !Number.isInteger(source.startOffset) ||
    source.startOffset < 0 ||
    !Number.isInteger(source.endOffset) ||
    source.endOffset < source.startOffset
  ) {
    throw new GroundedResponseValidationError(
      "Trusted source contains invalid chunk position metadata.",
      "INVALID_SOURCE_METADATA",
    );
  }

  if (source.source !== undefined && source.source !== null) {
    const { pageStart, pageEnd } = source.source;

    if (
      (pageStart !== undefined &&
        (!Number.isInteger(pageStart) || pageStart < 1)) ||
      (pageEnd !== undefined && (!Number.isInteger(pageEnd) || pageEnd < 1)) ||
      (pageStart !== undefined && pageEnd !== undefined && pageEnd < pageStart)
    ) {
      throw new GroundedResponseValidationError(
        "Trusted source contains an invalid page range.",
        "INVALID_SOURCE_PAGE_RANGE",
      );
    }
  }

  return source;
};

// Internal citation markers are used for validation and source mapping.
// They must never appear in the learner-facing answer.
const removeCitationMarkers = (answer) =>
  answer
    .replace(/\[\[chunk:[^\]\s]+\]\]/g, "")
    .replace(/[ \t]+([,.;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

export const createGroundedResponseValidator = () => {
  return ({ answer, sources } = {}) => {
    if (typeof answer !== "string" || !answer.trim()) {
      throw new GroundedResponseValidationError(
        "Answer must be a non-empty string.",
        "INVALID_ANSWER",
      );
    }

    if (!Array.isArray(sources)) {
      throw new GroundedResponseValidationError(
        "Trusted sources must be an array.",
        "INVALID_SOURCES",
      );
    }

    if (sources.length === 0) {
      return {
        answer: INSUFFICIENT_EVIDENCE_MESSAGE,
        sources: [],
        grounded: false,
      };
    }

    const sourceMap = new Map();

    for (const source of sources) {
      const validatedSource = validateSource(source);

      if (sourceMap.has(validatedSource.chunkId)) {
        throw new GroundedResponseValidationError(
          "Trusted sources contain duplicate chunk IDs.",
          "DUPLICATE_TRUSTED_SOURCE",
        );
      }

      sourceMap.set(validatedSource.chunkId, validatedSource);
    }

    const citationPattern = /\[\[chunk:([^\]\s]+)\]\]/g;
    const citedChunkIds = [];
    const seenChunkIds = new Set();

    let match;

    while ((match = citationPattern.exec(answer)) !== null) {
      const chunkId = match[1];

      if (!sourceMap.has(chunkId)) {
        throw new GroundedResponseValidationError(
          `Answer contains an unknown citation: ${chunkId}`,
          "UNKNOWN_CITATION",
        );
      }

      if (!seenChunkIds.has(chunkId)) {
        seenChunkIds.add(chunkId);
        citedChunkIds.push(chunkId);
      }
    }

    if (answer.includes("[[chunk:")) {
      const validMarkersRemoved = answer.replace(citationPattern, "");

      if (validMarkersRemoved.includes("[[chunk:")) {
        throw new GroundedResponseValidationError(
          "Answer contains a malformed citation marker.",
          "MALFORMED_CITATION",
        );
      }
    }

    if (citedChunkIds.length === 0) {
      throw new GroundedResponseValidationError(
        "Grounded answer must include at least one valid citation.",
        "MISSING_CITATIONS",
      );
    }

    // Validate first, then remove internal citation syntax.
    // Trusted source metadata remains available separately.
    const cleanedAnswer = removeCitationMarkers(answer);

    if (!cleanedAnswer) {
      throw new GroundedResponseValidationError(
        "Answer contains citations but no learner-facing text.",
        "INVALID_ANSWER",
      );
    }

    return {
      answer: cleanedAnswer,
      sources: citedChunkIds.map((chunkId) => sourceMap.get(chunkId)),
      grounded: true,
    };
  };
};
