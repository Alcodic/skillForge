import { useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useParams } from "react-router-dom";

import {
  askTutorQuestion,
  createTutorConversation,
  getMaterialById,
  getMaterialReader,
  getTutorConversationMessages,
  getTutorConversations,
} from "../api/materialsApi";

const getSourcePageLabel = (source) => {
  const { pageStart, pageEnd } = source ?? {};

  if (!Number.isInteger(pageStart) || pageStart < 1) {
    return null;
  }

  if (pageEnd === undefined || pageEnd === null || pageEnd === pageStart) {
    return `Page ${pageStart}`;
  }

  if (!Number.isInteger(pageEnd) || pageEnd < pageStart) {
    return `Page ${pageStart}`;
  }

  return `Pages ${pageStart}–${pageEnd}`;
};

function TutorPanel({ materialId, disabled = false }) {
  const queryClient = useQueryClient();

  const [question, setQuestion] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState(null);

  // Keep the latest conversation ID available to asynchronous callbacks.
  const conversationIdRef = useRef(null);

  // Prevent two submissions before React updates mutation state.
  const isSubmittingRef = useRef(false);

  // Reuse the same idempotency key when retrying the same question.
  const pendingRequestRef = useRef(null);

  const conversationsQueryKey = [
    "material",
    materialId,
    "tutor",
    "conversations",
  ];

  // Fetch existing conversations when the Tutor becomes available.
  const conversationsQuery = useQuery({
    queryKey: conversationsQueryKey,
    queryFn: () => getTutorConversations(materialId),
    enabled: Boolean(materialId && !disabled),
  });

  // Restore the most recently updated conversation directly from query data.
  // The backend returns conversations ordered by updatedAt descending.
  const conversations = conversationsQuery.data ?? [];

  const restoredConversationId =
    conversations.length > 0
      ? conversations[0].id || conversations[0]._id
      : null;

  // An explicitly selected conversation takes precedence over restoration.
  const activeConversationId = selectedConversationId || restoredConversationId;

  const messagesQueryKey = [
    "material",
    materialId,
    "tutor",
    "conversations",
    activeConversationId,
    "messages",
  ];

  // Fetch the selected conversation's persisted messages.
  const messagesQuery = useQuery({
    queryKey: messagesQueryKey,
    queryFn: () =>
      getTutorConversationMessages(materialId, activeConversationId),
    enabled: Boolean(materialId && activeConversationId && !disabled),
  });

  const messages = messagesQuery.data ?? [];

  const tutorMutation = useMutation({
    mutationFn: async ({ submittedQuestion, idempotencyKey }) => {
      let conversationId = conversationIdRef.current || activeConversationId;

      // Synchronize the ref when using an existing conversation.
      if (conversationId) {
        conversationIdRef.current = conversationId;
      }

      // Create a conversation only when no previous conversation exists.
      if (!conversationId) {
        const conversationData = await createTutorConversation(materialId);

        conversationId = conversationData.conversation.id;

        conversationIdRef.current = conversationId;
        setSelectedConversationId(conversationId);
      }

      return askTutorQuestion(materialId, {
        conversationId,
        question: submittedQuestion,
        idempotencyKey,
      });
    },

    onSuccess: (result) => {
      const conversationId = result.conversationId;

      // Keep the returned conversation ID as the active conversation.
      if (conversationId) {
        conversationIdRef.current = conversationId;
        setSelectedConversationId(conversationId);
      }

      const targetConversationId = conversationId || conversationIdRef.current;

      const targetMessagesQueryKey = [
        "material",
        materialId,
        "tutor",
        "conversations",
        targetConversationId,
        "messages",
      ];

      // Append the successful exchange to the cached history.
      // This avoids a redundant message-history request after every answer.
      queryClient.setQueryData(
        targetMessagesQueryKey,
        (currentMessages = []) => {
          const newMessages = [result.userMessage, result.assistantMessage];

          const existingIds = new Set(
            currentMessages.map((message) => message.id || message._id),
          );

          const messagesToAppend = newMessages.filter((message) => {
            const messageId = message.id || message._id;

            return !messageId || !existingIds.has(messageId);
          });

          return [...currentMessages, ...messagesToAppend];
        },
      );

      // Refresh the conversation list so its updated ordering is reflected.
      queryClient.invalidateQueries({
        queryKey: conversationsQueryKey,
      });

      setQuestion("");
      pendingRequestRef.current = null;
    },

    onSettled: () => {
      isSubmittingRef.current = false;
    },
  });

  const handleQuestionChange = (event) => {
    const nextQuestion = event.target.value;

    // A different question represents a new logical request.
    if (
      pendingRequestRef.current &&
      pendingRequestRef.current.question !== nextQuestion.trim()
    ) {
      pendingRequestRef.current = null;
    }

    setQuestion(nextQuestion);
  };

  const submitQuestion = (event) => {
    event?.preventDefault();

    const submittedQuestion = question.trim();

    if (
      !submittedQuestion ||
      disabled ||
      isSubmittingRef.current ||
      tutorMutation.isPending ||
      conversationsQuery.isLoading ||
      conversationsQuery.isError ||
      messagesQuery.isLoading ||
      messagesQuery.isError
    ) {
      return;
    }

    // Create a key for a new question, but preserve it on retry.
    if (pendingRequestRef.current?.question !== submittedQuestion) {
      pendingRequestRef.current = {
        question: submittedQuestion,
        idempotencyKey: crypto.randomUUID(),
      };
    }

    isSubmittingRef.current = true;

    tutorMutation.mutate({
      submittedQuestion,
      idempotencyKey: pendingRequestRef.current.idempotencyKey,
    });
  };

  const isRestoringConversation =
    conversationsQuery.isLoading ||
    (Boolean(activeConversationId) && messagesQuery.isLoading);

  const historyError = conversationsQuery.error || messagesQuery.error;

  return (
    <aside className="flex min-h-[650px] flex-col rounded-xl border border-border bg-card">
      <div className="border-b border-border p-5">
        <h2 className="text-lg font-semibold">AI Tutor</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Ask questions about this learning material.
        </p>
      </div>

      <div
        className="flex-1 space-y-5 overflow-y-auto p-5"
        aria-live="polite"
        aria-relevant="additions"
      >
        {isRestoringConversation && (
          <div role="status" className="rounded-lg border border-border p-3">
            <p className="text-sm text-muted-foreground">
              Restoring your previous conversation...
            </p>
          </div>
        )}

        {historyError && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-destructive/40 p-3"
          >
            <p className="text-sm text-destructive">
              {historyError.message ||
                "Unable to restore your previous conversation."}
            </p>

            <button
              type="button"
              onClick={() => {
                if (conversationsQuery.isError) {
                  conversationsQuery.refetch();
                } else {
                  messagesQuery.refetch();
                }
              }}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium"
            >
              Retry loading conversation
            </button>
          </div>
        )}

        {!isRestoringConversation &&
          !historyError &&
          messages.length === 0 &&
          !tutorMutation.isPending && (
            <div className="rounded-lg border border-dashed border-border p-4">
              <p className="text-sm font-medium">Start learning with AI</p>
              <p className="mt-2 text-sm text-muted-foreground">
                Ask a question about the material. The tutor will use the
                available material context to answer.
              </p>
            </div>
          )}

        {messages.map((message, index) => {
          const sources = Array.isArray(message.sources)
            ? message.sources.filter(
                (source) => source && typeof source === "object",
              )
            : [];

          return (
            <article
              key={message.id || message._id || `${message.role}-${index}`}
              className="space-y-2"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {message.role === "user" ? "You" : "AI Tutor"}
              </p>

              <div
                className={`rounded-lg p-3 text-sm leading-6 ${
                  message.role === "user"
                    ? "bg-muted"
                    : "border border-border bg-background"
                }`}
              >
                <p className="whitespace-pre-wrap">{message.content}</p>
              </div>

              {message.role === "assistant" && (
                <div className="space-y-2 pl-1">
                  <p className="text-xs font-semibold text-muted-foreground">
                    Sources
                  </p>

                  {sources.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {sources.map((source, sourceIndex) => {
                        const pageLabel = getSourcePageLabel(source.source);

                        const sourceLabel =
                          pageLabel ||
                          (Number.isInteger(source.sequence) &&
                          source.sequence >= 0
                            ? `Source ${source.sequence + 1}`
                            : `Source ${sourceIndex + 1}`);

                        return (
                          <span
                            key={
                              source.chunkId ||
                              `${source.sequence}-${sourceIndex}`
                            }
                            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground"
                          >
                            {sourceLabel}
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No source references were returned for this answer.
                    </p>
                  )}
                </div>
              )}
            </article>
          );
        })}

        {tutorMutation.isPending && (
          <div role="status" className="rounded-lg border border-border p-3">
            <p className="text-sm text-muted-foreground">
              AI Tutor is preparing your answer...
            </p>
          </div>
        )}

        {tutorMutation.isError && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-destructive/40 p-3"
          >
            <p className="text-sm text-destructive">
              {tutorMutation.error.message || "Unable to get a tutor response."}
            </p>

            <p className="text-xs text-muted-foreground">
              Your question has been retained. You can retry without creating a
              new request identity.
            </p>

            <button
              type="button"
              onClick={() => submitQuestion()}
              disabled={
                disabled ||
                tutorMutation.isPending ||
                conversationsQuery.isError ||
                messagesQuery.isError
              }
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        )}
      </div>

      <form onSubmit={submitQuestion} className="border-t border-border p-4">
        <textarea
          value={question}
          onChange={handleQuestionChange}
          disabled={
            disabled ||
            tutorMutation.isPending ||
            isRestoringConversation ||
            Boolean(historyError)
          }
          placeholder={
            disabled
              ? "Tutor is available when the material is ready."
              : isRestoringConversation
                ? "Restoring your conversation..."
                : "Ask a question about this material..."
          }
          rows={3}
          className="w-full resize-none rounded-lg border border-border bg-background p-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        />

        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            disabled={
              disabled ||
              tutorMutation.isPending ||
              isRestoringConversation ||
              Boolean(historyError) ||
              !question.trim()
            }
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            {tutorMutation.isPending ? "Sending..." : "Ask Tutor"}
          </button>
        </div>
      </form>
    </aside>
  );
}

function LearningEnvironment() {
  const { materialId } = useParams();

  const { data, isLoading, error } = useQuery({
    queryKey: ["material", materialId],
    queryFn: () => getMaterialById(materialId),
    enabled: Boolean(materialId),
  });

  const material = data?.material;

  const {
    data: readerData,
    isLoading: isReaderLoading,
    isError: isReaderError,
    error: readerError,
    refetch: refetchReader,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ["material", materialId, "reader"],
    queryFn: ({ pageParam }) =>
      getMaterialReader(materialId, {
        limit: 20,
        afterSequence: pageParam,
      }),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) =>
      lastPage.pagination.hasNextPage
        ? lastPage.pagination.nextCursor
        : undefined,
    enabled: Boolean(materialId && material?.processingStatus === "READY"),
  });

  if (isLoading) {
    return (
      <main className="min-h-screen bg-background px-6 py-10 text-foreground">
        <div className="mx-auto max-w-6xl">
          <p className="text-muted-foreground">Loading learning material...</p>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen bg-background px-6 py-10 text-foreground">
        <div className="mx-auto max-w-6xl">
          <h1 className="text-2xl font-semibold">Unable to load material</h1>
          <p className="mt-2 text-muted-foreground">{error.message}</p>
        </div>
      </main>
    );
  }

  const chunks = readerData?.pages.flatMap((page) => page.chunks) ?? [];

  return (
    <main className="min-h-screen bg-background px-6 py-10 text-foreground">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="rounded-xl border border-border bg-card p-6">
          <p className="text-sm text-muted-foreground">Learning Environment</p>

          <h1 className="mt-2 text-3xl font-semibold">{material.title}</h1>

          <p className="mt-2 text-muted-foreground">
            {material.originalFileName}
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <span className="rounded-lg border border-border px-3 py-2 text-sm">
              {material.fileType.toUpperCase()}
            </span>

            <span className="rounded-lg border border-border px-3 py-2 text-sm">
              {(material.fileSize / 1000000).toFixed(1)} MB
            </span>

            <span className="rounded-lg border border-border px-3 py-2 text-sm">
              {material.processingStatus}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_336px]">
          <section className="rounded-xl border border-border bg-card p-6">
            <h2 className="text-xl font-semibold">Learning Material</h2>

            {material.processingStatus !== "READY" && (
              <p className="mt-4 text-muted-foreground">
                This material is not ready for reading yet.
              </p>
            )}

            {material.processingStatus === "READY" && isReaderLoading && (
              <p className="mt-4 text-muted-foreground">
                Loading document content...
              </p>
            )}

            {material.processingStatus === "READY" && isReaderError && (
              <div className="mt-4 space-y-3">
                <p className="text-destructive">
                  Unable to load document content: {readerError.message}
                </p>

                <button
                  onClick={() => refetchReader()}
                  className="rounded-lg border border-border px-4 py-2 text-sm"
                >
                  Retry
                </button>
              </div>
            )}

            {material.processingStatus === "READY" &&
              !isReaderLoading &&
              !isReaderError &&
              chunks.length === 0 && (
                <p className="mt-4 text-muted-foreground">
                  No readable content is available in this material.
                </p>
              )}

            {chunks.length > 0 && (
              <div className="mt-6 space-y-5">
                {chunks.map((chunk) => {
                  const sourcePageLabel = getSourcePageLabel(chunk.source);

                  return (
                    <article
                      key={chunk.chunkId}
                      className="rounded-lg border border-border p-5"
                    >
                      {sourcePageLabel && (
                        <p className="mb-3 text-xs font-medium text-muted-foreground">
                          {sourcePageLabel}
                        </p>
                      )}

                      <p className="whitespace-pre-wrap leading-7 text-foreground">
                        {chunk.text}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}

            {hasNextPage && (
              <div className="mt-6">
                <button
                  onClick={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  className="rounded-lg border border-border px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isFetchingNextPage ? "Loading more content..." : "Load More"}
                </button>
              </div>
            )}
          </section>

          <TutorPanel
            key={materialId}
            materialId={materialId}
            disabled={material.processingStatus !== "READY"}
          />
        </div>
      </div>
    </main>
  );
}

export default LearningEnvironment;
