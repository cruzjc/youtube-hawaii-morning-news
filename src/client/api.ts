import type { AppSettings, DashboardResponse, Run, RunItem, Source, Topic, YouTubeConnection, YouTubeOAuthSetup } from "./types";

function extractErrorMessage(payload: unknown, status: number): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload;
  }

  if (!payload || typeof payload !== "object") {
    return `Request failed with ${status}`;
  }

  const message = "message" in payload ? payload.message : undefined;
  if (typeof message === "string" && message.trim()) {
    return message;
  }

  const error = "error" in payload ? payload.error : undefined;
  if (typeof error === "string" && error.trim()) {
    return error;
  }

  if (error && typeof error === "object") {
    return JSON.stringify(error);
  }

  return `Request failed with ${status}`;
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(input, {
    ...init,
    headers
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(payload, response.status));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export const api = {
  getDashboard: () => request<DashboardResponse>("api/dashboard"),
  getTopics: () => request<Topic[]>("api/topics"),
  createTopic: (payload: Partial<Topic>) =>
    request<Topic>("api/topics", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateTopic: (id: number, payload: Partial<Topic>) =>
    request<Topic>(`api/topics/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteTopic: (id: number) =>
    request<void>(`api/topics/${id}`, {
      method: "DELETE"
    }),
  getSources: () => request<Source[]>("api/sources"),
  createSource: (payload: Partial<Source>) =>
    request<Source>("api/sources", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateSource: (id: number, payload: Partial<Source>) =>
    request<Source>(`api/sources/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteSource: (id: number) =>
    request<void>(`api/sources/${id}`, {
      method: "DELETE"
    }),
  testSource: (id: number) =>
    request<{ candidates: Array<{ videoId: string; title: string; publishedAt: string; channelTitle: string }> }>(
      `api/sources/${id}/test`,
      {
        method: "POST"
      }
    ),
  getSettings: () => request<AppSettings>("api/settings"),
  updateSettings: (payload: Partial<AppSettings>) =>
    request<AppSettings>("api/settings", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  getConnection: () => request<YouTubeConnection>("api/youtube/connection"),
  getOAuthSetup: () => request<YouTubeOAuthSetup>("api/youtube/oauth/setup"),
  startOAuth: () => request<{ url: string }>("api/youtube/oauth/start", { method: "POST" }),
  deleteConnection: () =>
    request<void>("api/youtube/connection", {
      method: "DELETE"
    }),
  executeRun: (topicId?: number) =>
    request<{ runs: Run[] }>("api/runs/execute", {
      method: "POST",
      body: topicId ? JSON.stringify({ topicId }) : undefined
    }),
  getRuns: () => request<Run[]>("api/runs"),
  getRun: (id: number) => request<Run & { items: RunItem[] }>(`api/runs/${id}`)
};
