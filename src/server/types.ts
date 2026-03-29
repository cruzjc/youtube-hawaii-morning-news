export type SourceKind = "channel" | "search";
export type PlaylistVisibility = "private" | "public" | "unlisted";
export type RunStatus = "running" | "success" | "failed" | "skipped";
export type RunDecision = "published" | "skipped_duplicate" | "skipped_filter" | "candidate";

export interface Topic {
  id: number;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Source {
  id: number;
  topicId: number;
  kind: SourceKind;
  name: string;
  enabled: boolean;
  channelId: string | null;
  channelUrl: string | null;
  query: string | null;
  maxItems: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppSettings {
  runTimeHst: string;
  playlistVisibility: PlaylistVisibility;
  maxItemsPerSource: number | null;
  timezone: string;
}

export interface YouTubeConnection {
  connected: boolean;
  channelTitle: string | null;
  channelId: string | null;
  connectedAt: string | null;
  tokenStatus: "missing" | "configured" | "invalid";
}

export interface Run {
  id: number;
  runKey: string;
  topicId: number | null;
  topicName: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: RunStatus;
  playlistId: string | null;
  playlistTitle: string | null;
  playlistUrl: string | null;
  errorSummary: string | null;
}

export interface RunItem {
  id: number;
  runId: number;
  videoId: string;
  title: string;
  sourceId: number;
  sourceKind: SourceKind;
  publishedAt: string;
  playlistPosition: number | null;
  decision: RunDecision;
  channelTitle: string | null;
}

export interface VideoCandidate {
  videoId: string;
  title: string;
  publishedAt: string;
  channelId: string;
  channelTitle: string;
  description: string;
  durationSeconds: number | null;
  liveBroadcastContent: "none" | "live" | "upcoming";
  sourceId: number;
  sourceKind: SourceKind;
}

export interface OAuthTokens {
  access_token?: string | null;
  refresh_token?: string | null;
  scope?: string | null;
  token_type?: string | null;
  expiry_date?: number | null;
}

export interface StoredConnection {
  channelId: string;
  channelTitle: string;
  encryptedTokens: string;
  connectedAt: string;
  updatedAt: string;
}

export interface RunWindow {
  runKey: string;
  windowStartIso: string;
  windowEndIso: string;
  playlistDateLabel: string;
  nextRunIso: string;
}
