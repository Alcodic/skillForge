const API_BASE_URL = "http://localhost:5001/api/materials";

const getAuthHeaders = () => {
  const token = localStorage.getItem("token");

  return {
    Authorization: `Bearer ${token}`,
  };
};

const getResponseData = async (response, fallbackMessage) => {
  const data = await response.json();

  if (!response.ok || !data.success) {
    throw new Error(data.message || fallbackMessage);
  }

  return data.data;
};

export async function getMaterials() {
  const response = await fetch(API_BASE_URL, {
    headers: getAuthHeaders(),
  });

  return getResponseData(response, "Failed to fetch materials");
}

export async function getMaterialById(materialId) {
  const response = await fetch(`${API_BASE_URL}/${materialId}`, {
    headers: getAuthHeaders(),
  });

  return getResponseData(response, "Failed to fetch material");
}

export async function uploadMaterial({ title, file, idempotencyKey }) {
  const formData = new FormData();

  formData.append("title", title);
  formData.append("file", file);

  const response = await fetch(API_BASE_URL, {
    method: "POST",
    headers: {
      ...getAuthHeaders(),
      "Idempotency-Key": idempotencyKey,
    },
    body: formData,
  });

  return getResponseData(response, "Failed to upload material");
}

export async function processMaterial(materialId) {
  const response = await fetch(`${API_BASE_URL}/${materialId}/process`, {
    method: "POST",
    headers: getAuthHeaders(),
  });

  return getResponseData(response, "Failed to process material");
}

export async function getMaterialReader(
  materialId,
  { limit = 20, afterSequence } = {},
) {
  const params = new URLSearchParams({
    limit: String(limit),
  });

  if (afterSequence !== undefined) {
    params.set("afterSequence", String(afterSequence));
  }

  const response = await fetch(
    `${API_BASE_URL}/${materialId}/reader?${params.toString()}`,
    {
      headers: getAuthHeaders(),
    },
  );

  return getResponseData(response, "Failed to fetch reader content");
}

export async function createTutorConversation(materialId) {
  const response = await fetch(
    `${API_BASE_URL}/${materialId}/tutor/conversations`,
    {
      method: "POST",
      headers: getAuthHeaders(),
    },
  );

  return getResponseData(response, "Failed to create tutor conversation");
}

export async function getTutorConversations(materialId) {
  const response = await fetch(
    `${API_BASE_URL}/${materialId}/tutor/conversations`,
    {
      headers: getAuthHeaders(),
    },
  );

  const data = await getResponseData(
    response,
    "Failed to fetch tutor conversations",
  );

  const conversations = Array.isArray(data) ? data : data?.conversations;

  if (!Array.isArray(conversations)) {
    throw new Error("Invalid tutor conversations response.");
  }

  return conversations;
}

export async function getTutorConversationMessages(materialId, conversationId) {
  const response = await fetch(
    `${API_BASE_URL}/${materialId}/tutor/conversations/${conversationId}/messages`,
    {
      headers: getAuthHeaders(),
    },
  );

  const data = await getResponseData(
    response,
    "Failed to restore tutor conversation",
  );

  const messages = Array.isArray(data) ? data : data?.messages;

  if (!Array.isArray(messages)) {
    throw new Error("Invalid tutor conversation messages response.");
  }

  return messages;
}

export async function askTutorQuestion(
  materialId,
  { conversationId, question, idempotencyKey },
) {
  const response = await fetch(`${API_BASE_URL}/${materialId}/tutor/ask`, {
    method: "POST",
    headers: {
      ...getAuthHeaders(),
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      conversationId,
      question,
    }),
  });

  return getResponseData(response, "Failed to get tutor response");
}
