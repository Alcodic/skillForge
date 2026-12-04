import test from "node:test";
import assert from "node:assert/strict";

import {
  createGroundedResponseValidator,
  GroundedResponseValidationError,
} from "../src/services/groundedResponseValidator.js";

const createSource = (chunkId, overrides = {}) => ({
  chunkId,
  sequence: 0,
  startOffset: 0,
  endOffset: 100,
  source: {
    pageStart: 1,
    pageEnd: 2,
  },
  ...overrides,
});

const validator = createGroundedResponseValidator();

test("accepts a valid citation and returns its trusted source", () => {
  const source = createSource("chunk-1");

  const result = validator({
    answer: "React uses components. [[chunk:chunk-1]]",
    sources: [source],
  });

  assert.equal(result.grounded, true);
  assert.equal(result.answer, "React uses components.");
  assert.doesNotMatch(result.answer, /\[\[chunk:/);
  assert.deepEqual(result.sources, [source]);
});

test("accepts multiple valid citations in answer order", () => {
  const first = createSource("chunk-1");
  const second = createSource("chunk-2");

  const result = validator({
    answer: "First fact. [[chunk:chunk-2]] Second fact. [[chunk:chunk-1]]",
    sources: [first, second],
  });

  assert.deepEqual(result.sources, [second, first]);
});

test("deduplicates repeated citations", () => {
  const source = createSource("chunk-1");

  const result = validator({
    answer: "First fact. [[chunk:chunk-1]] Another fact. [[chunk:chunk-1]]",
    sources: [source],
  });

  assert.deepEqual(result.sources, [source]);
});

test("rejects an unknown citation ID", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:unknown-chunk]]",
        sources: [createSource("chunk-1")],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "UNKNOWN_CITATION",
    },
  );
});

test("rejects an answer without citations when sources exist", () => {
  assert.throws(
    () =>
      validator({
        answer: "React uses components.",
        sources: [createSource("chunk-1")],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "MISSING_CITATIONS",
    },
  );
});

test("rejects malformed citation markers", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:chunk-1",
        sources: [createSource("chunk-1")],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "MALFORMED_CITATION",
    },
  );
});

test("rejects an empty answer", () => {
  assert.throws(() => validator({ answer: "   ", sources: [] }), {
    name: "GroundedResponseValidationError",
    code: "INVALID_ANSWER",
  });
});

test("rejects a non-array source list", () => {
  assert.throws(() => validator({ answer: "Some answer", sources: null }), {
    name: "GroundedResponseValidationError",
    code: "INVALID_SOURCES",
  });
});

test("rejects duplicate trusted chunk IDs", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:chunk-1]]",
        sources: [createSource("chunk-1"), createSource("chunk-1")],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "DUPLICATE_TRUSTED_SOURCE",
    },
  );
});

test("rejects invalid page ranges in trusted metadata", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:chunk-1]]",
        sources: [
          createSource("chunk-1", {
            source: {
              pageStart: 5,
              pageEnd: 2,
            },
          }),
        ],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "INVALID_SOURCE_PAGE_RANGE",
    },
  );
});

test("rejects invalid chunk offsets in trusted metadata", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:chunk-1]]",
        sources: [
          createSource("chunk-1", {
            startOffset: 100,
            endOffset: 50,
          }),
        ],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "INVALID_SOURCE_METADATA",
    },
  );
});

test("returns insufficient-evidence response when no sources exist", () => {
  const result = validator({
    answer: "An unsupported model-generated answer.",
    sources: [],
  });

  assert.equal(result.grounded, false);
  assert.deepEqual(result.sources, []);
  assert.notEqual(result.answer, "An unsupported model-generated answer.");
  assert.match(result.answer, /couldn't find enough supporting information/i);
});

test("accepts a source without page metadata without inventing pages", () => {
  const source = createSource("chunk-1", {
    source: undefined,
  });

  const result = validator({
    answer: "Some fact. [[chunk:chunk-1]]",
    sources: [source],
  });

  assert.equal(result.grounded, true);
  assert.equal(result.sources[0].source, undefined);
});

test("rejects a malformed trusted source", () => {
  assert.throws(
    () =>
      validator({
        answer: "Some fact. [[chunk:chunk-1]]",
        sources: [{ chunkId: "chunk-1" }],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "INVALID_SOURCE_METADATA",
    },
  );
});

test("removes internal citation markers while retaining trusted sources", () => {
  const source = createSource("chunk-1");

  const result = validator({
    answer: "React uses components. [[chunk:chunk-1]]",
    sources: [source],
  });

  assert.equal(result.answer, "React uses components.");
  assert.deepEqual(result.sources, [source]);
  assert.equal(result.grounded, true);
  assert.doesNotMatch(result.answer, /\[\[chunk:/);
});

test("removes multiple citation markers without damaging answer text", () => {
  const first = createSource("chunk-1");
  const second = createSource("chunk-2");

  const result = validator({
    answer: "First fact [[chunk:chunk-1]]. Second fact [[chunk:chunk-2]].",
    sources: [first, second],
  });

  assert.equal(result.answer, "First fact. Second fact.");
  assert.deepEqual(result.sources, [first, second]);
});

test("removes repeated citation markers but retains each source once", () => {
  const source = createSource("chunk-1");

  const result = validator({
    answer: "First fact [[chunk:chunk-1]]. Another fact [[chunk:chunk-1]].",
    sources: [source],
  });

  assert.equal(result.answer, "First fact. Another fact.");
  assert.deepEqual(result.sources, [source]);
});

test("rejects an answer containing only citation markers", () => {
  assert.throws(
    () =>
      validator({
        answer: "[[chunk:chunk-1]]",
        sources: [createSource("chunk-1")],
      }),
    {
      name: "GroundedResponseValidationError",
      code: "INVALID_ANSWER",
    },
  );
});

test("does not remove ordinary text that resembles an unrelated identifier", () => {
  const source = createSource("chunk-1");

  const result = validator({
    answer: "The internal reference is document-123. [[chunk:chunk-1]]",
    sources: [source],
  });

  assert.equal(result.answer, "The internal reference is document-123.");
});
