export type SourceKind = "channel" | "search";
export type PlaylistVisibility = "private" | "public" | "unlisted";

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

export interface YouTubeOAuthSetup {
  appBaseUrl: string;
  redirectUri: string;
  scopes: string[];
  warnings: string[];
  canStartOAuth: boolean;
}

export interface Run {
  id: number;
  runKey: string;
  topicId: number | null;
  topicName: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "success" | "failed" | "skipped";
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
  decision: string;
  channelTitle: string | null;
}

export interface DashboardResponse {
  settings: AppSettings;
  nextRunIso: string;
  nextRunLabel: string;
  connection: YouTubeConnection;
  runs: Run[];
  topicCount: number;
  enabledTopicCount: number;
  sourceCount: number;
}
