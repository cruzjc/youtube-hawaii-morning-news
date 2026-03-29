import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { buildApp, createContext, type AppContext } from "../src/server/app";
import { AppDatabase } from "../src/server/db";
import { loadConfig } from "../src/server/lib/config";
import { encryptJson } from "../src/server/lib/crypto";
import type { AppConfig } from "../src/server/lib/config";
import type { OAuthTokens, RunItem, Source, VideoCandidate } from "../src/server/types";
import {
  parseChannelReferenceFromSource,
  type ConnectedChannel,
  type OAuthSetup,
  type YouTubeService
} from "../src/server/youtube/service";

class FakeYouTubeService implements YouTubeService {
  public createdPlaylists = 0;
  public playlistAdds: string[][] = [];
  public reusedPlaylists = 0;
  public lastAuthState: string | null = null;
  public testedTokens: Array<OAuthTokens | undefined> = [];
  public fetchedTokens: Array<OAuthTokens | undefined> = [];
  private readonly playlistsByTitle = new Map<string, string>();
  public readonly channel: ConnectedChannel = {
    channelId: "connected-channel",
    channelTitle: "Connected Channel"
  };

  constructor(
    private readonly candidatesBySource = new Map<number, VideoCandidate[]>(),
    private readonly failuresBySource = new Map<number, Error>()
  ) {}

  getAuthUrl(state?: string): string {
    this.lastAuthState = state ?? null;
    return state ? `https://example.com/oauth?state=${encodeURIComponent(state)}` : "https://example.com/oauth";
  }

  getOAuthSetup(): OAuthSetup {
    return {
      appBaseUrl: "http://127.0.0.1:3000",
      redirectUri: "http://127.0.0.1:3000/api/youtube/oauth/callback",
      scopes: ["https://www.googleapis.com/auth/youtube"],
      warnings: [],
      canStartOAuth: true
    };
  }

  async exchangeCode(): Promise<{ tokens: OAuthTokens; channel: ConnectedChannel }> {
    return {
      tokens: {
        access_token: "access",
        refresh_token: "refresh"
      },
      channel: this.channel
    };
  }

  async resolveChannel(source: Source): Promise<string> {
    return source.channelId ?? "resolved-channel";
  }

  async testSource(source: Source, _windowStartIso: string, _windowEndIso: string, tokens?: OAuthTokens): Promise<VideoCandidate[]> {
    this.testedTokens.push(tokens);
    const failure = this.failuresBySource.get(source.id);
    if (failure) {
      throw failure;
    }

    return this.candidatesBySource.get(source.id) ?? [];
  }

  async fetchSourceCandidates(
    source: Source,
    _windowStartIso: string,
    _windowEndIso: string,
    _limit: number,
    tokens?: OAuthTokens
  ): Promise<VideoCandidate[]> {
    this.fetchedTokens.push(tokens);
    const failure = this.failuresBySource.get(source.id);
    if (failure) {
      throw failure;
    }

    return this.candidatesBySource.get(source.id) ?? [];
  }

  async upsertPlaylist(input: { title: string }): Promise<{ id: string; url: string }> {
    const existing = this.playlistsByTitle.get(input.title);
    if (existing) {
      this.reusedPlaylists += 1;
      return {
        id: existing,
        url: `https://example.com/playlists/${existing}`
      };
    }

    this.createdPlaylists += 1;
    const id = `playlist-${this.createdPlaylists}`;
    this.playlistsByTitle.set(input.title, id);
    return {
      id,
      url: `https://example.com/playlists/${id}`
    };
  }

  async addVideosToPlaylist(input: { videoIds: string[] }): Promise<void> {
    this.playlistAdds.push(input.videoIds);
  }

  async getConnectedChannel(): Promise<ConnectedChannel> {
    return this.channel;
  }
}

function makeConfig(root: string): AppConfig {
  return {
    port: 3000,
    host: "127.0.0.1",
    appBaseUrl: "http://127.0.0.1:3000",
    dataDir: root,
    dbPath: join(root, "test.db"),
    googleClientId: "client",
    googleClientSecret: "secret",
    tokenEncryptionKey: Buffer.alloc(32, 7)
  };
}

describe("Fastify app", () => {
  let tempRoot: string;
  let context: AppContext;
  let youtube: FakeYouTubeService;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "yh-news-"));
    youtube = new FakeYouTubeService();
    context = createContext({
      config: makeConfig(tempRoot),
      youtube
    });
  });

  afterEach(async () => {
    context.scheduler.stop();
    context.db.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("seeds a default topic on a fresh database", () => {
    const topics = context.db.listTopics();
    expect(topics).toHaveLength(1);
    expect(topics[0]?.name).toBe("Hawaii Morning News");
    expect(topics[0]?.enabled).toBe(true);
  });

  it("migrates a legacy database by backfilling sources into a default topic", () => {
    const dbPath = join(tempRoot, "legacy.db");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        run_time_hst TEXT NOT NULL,
        playlist_visibility TEXT NOT NULL,
        playlist_name_template TEXT NOT NULL,
        max_items_per_source INTEGER,
        timezone TEXT NOT NULL
      );

      CREATE TABLE sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        channel_id TEXT,
        channel_url TEXT,
        query TEXT,
        max_items INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_key TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        playlist_id TEXT,
        playlist_title TEXT,
        playlist_url TEXT,
        error_summary TEXT
      );
    `);
    legacy
      .prepare(`
        INSERT INTO settings (id, run_time_hst, playlist_visibility, playlist_name_template, max_items_per_source, timezone)
        VALUES (1, '05:00', 'public', 'Morning Briefing', NULL, 'Pacific/Honolulu')
      `)
      .run();
    legacy
      .prepare(`
        INSERT INTO sources (kind, name, enabled, channel_id, channel_url, query, max_items, created_at, updated_at)
        VALUES ('search', 'Legacy Search', 1, NULL, NULL, 'hawaii morning news', 5, '2026-03-27T00:00:00.000Z', '2026-03-27T00:00:00.000Z')
      `)
      .run();
    legacy.close();

    const migrated = new AppDatabase(dbPath);
    const topics = migrated.listTopics();
    const sources = migrated.listSources();

    expect(topics).toHaveLength(1);
    expect(topics[0]?.name).toBe("Morning Briefing");
    expect(sources).toHaveLength(1);
    expect(sources[0]?.topicId).toBe(topics[0]?.id);

    migrated.close();
  });

  it("parses channel handles from IDs and URLs", () => {
    const baseSource: Source = {
      id: 1,
      topicId: 1,
      kind: "channel",
      name: "Handle source",
      enabled: true,
      channelId: "@LinusTechTips",
      channelUrl: null,
      query: null,
      maxItems: null,
      createdAt: "2026-03-27T00:00:00.000Z",
      updatedAt: "2026-03-27T00:00:00.000Z"
    };

    expect(parseChannelReferenceFromSource(baseSource)).toEqual({
      kind: "handle",
      value: "LinusTechTips",
      label: "@LinusTechTips"
    });

    expect(
      parseChannelReferenceFromSource({
        ...baseSource,
        channelId: null,
        channelUrl: "https://www.youtube.com/channel/UCXuqSBlHAE6Xw-yeJA0Tunw"
      })
    ).toEqual({
      kind: "id",
      value: "UCXuqSBlHAE6Xw-yeJA0Tunw",
      label: "UCXuqSBlHAE6Xw-yeJA0Tunw"
    });

    expect(
      parseChannelReferenceFromSource({
        ...baseSource,
        channelId: null,
        channelUrl: "https://www.youtube.com/@LinusTechTips"
      })
    ).toEqual({
      kind: "handle",
      value: "LinusTechTips",
      label: "@LinusTechTips"
    });
  });

  it("creates topics and search sources with validation", async () => {
    const { app } = buildApp(context, { serveStatic: false });
    const defaultTopic = context.db.listTopics()[0];

    expect(defaultTopic).toBeTruthy();

    const badResponse = await app.inject({
      method: "POST",
      url: "/api/sources",
      payload: {
        kind: "search",
        name: "Missing topic",
        enabled: true,
        query: "hawaii morning news"
      }
    });

    expect(badResponse.statusCode).toBe(400);

    const topicResponse = await app.inject({
      method: "POST",
      url: "/api/topics",
      payload: {
        name: "Tech Briefing",
        enabled: true
      }
    });

    expect(topicResponse.statusCode).toBe(201);

    const createResponse = await app.inject({
      method: "POST",
      url: "/api/sources",
      payload: {
        topicId: defaultTopic?.id,
        kind: "search",
        name: "Hawaii News",
        enabled: true,
        query: "hawaii morning news",
        maxItems: 5
      }
    });

    expect(createResponse.statusCode).toBe(201);
    const created = createResponse.json() as Source;
    expect(created.kind).toBe("search");
    expect(created.topicId).toBe(defaultTopic?.id);

    const listResponse = await app.inject({
      method: "GET",
      url: "/api/sources"
    });

    expect(listResponse.statusCode).toBe(200);
    const sources = listResponse.json() as Source[];
    expect(sources).toHaveLength(1);
    expect(sources[0]?.query).toBe("hawaii morning news");

    await app.close();
  });

  it("blocks topic deletion when it still has sources and preserves at least one topic", async () => {
    const { app } = buildApp(context, { serveStatic: false });
    const defaultTopic = context.db.listTopics()[0];
    const extraTopic = context.db.createTopic({
      name: "Extra Topic",
      enabled: true
    });

    context.db.createSource({
      topicId: defaultTopic?.id ?? 0,
      kind: "search",
      name: "Hawaii Search",
      enabled: true,
      channelId: null,
      channelUrl: null,
      query: "hawaii morning news",
      maxItems: null
    });

    const hasSourceResponse = await app.inject({
      method: "DELETE",
      url: `/api/topics/${defaultTopic?.id}`
    });

    expect(hasSourceResponse.statusCode).toBe(400);
    expect(hasSourceResponse.json()).toEqual({
      error: "Reassign or remove sources before deleting this topic."
    });

    const deleteExtraResponse = await app.inject({
      method: "DELETE",
      url: `/api/topics/${extraTopic.id}`
    });

    expect(deleteExtraResponse.statusCode).toBe(204);

    const lastTopicResponse = await app.inject({
      method: "DELETE",
      url: `/api/topics/${defaultTopic?.id}`
    });

    expect(lastTopicResponse.statusCode).toBe(400);
    expect(lastTopicResponse.json()).toEqual({
      error: "At least one topic must remain."
    });

    await app.close();
  });

  it("starts the YouTube OAuth flow without requiring a request body", async () => {
    const { app } = buildApp(context, { serveStatic: false });

    const response = await app.inject({
      method: "POST",
      url: "/api/youtube/oauth/start"
    });

    expect(response.statusCode).toBe(200);
    const payload = response.json() as { url: string };
    const redirect = new URL(payload.url);
    expect(redirect.origin).toBe("https://example.com");
    expect(redirect.pathname).toBe("/oauth");
    expect(redirect.searchParams.get("state")).toBeTruthy();
    expect(youtube.lastAuthState).toBeTruthy();

    await app.close();
  });

  it("returns JSON 404s for unknown API routes while preserving SPA fallback for document requests", async () => {
    const { app } = buildApp(context, { serveStatic: true });

    const apiResponse = await app.inject({
      method: "GET",
      url: "/api/does-not-exist",
      headers: {
        accept: "application/json"
      }
    });

    expect(apiResponse.statusCode).toBe(404);
    expect(apiResponse.json()).toEqual({ error: "Not found." });

    const appResponse = await app.inject({
      method: "GET",
      url: "/runs/123",
      headers: {
        accept: "text/html"
      }
    });

    expect(appResponse.statusCode).toBe(200);
    expect(appResponse.headers["content-type"]).toContain("text/html");
    expect(appResponse.body).toContain("<!doctype html>");

    await app.close();
  });

  it("blocks the YouTube OAuth flow when the app is configured with placeholder credentials or an insecure redirect URI", async () => {
    context.scheduler.stop();
    context.db.close();
    context = createContext({
      config: {
        ...makeConfig(tempRoot),
        appBaseUrl: "http://3.pi/ytnews",
        googleClientId: "replace-me",
        googleClientSecret: "replace-me"
      }
    });
    const { app } = buildApp(context, { serveStatic: false });

    const response = await app.inject({
      method: "POST",
      url: "/api/youtube/oauth/start"
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to real Google OAuth credentials.",
      warnings: [
        "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to real Google OAuth credentials.",
        "Google OAuth requires APP_BASE_URL to use HTTPS unless the host is localhost."
      ]
    });

    await app.close();
  });

  it("stores the connected account after a valid OAuth callback", async () => {
    const { app } = buildApp(context, { serveStatic: false });

    const startResponse = await app.inject({
      method: "POST",
      url: "/api/youtube/oauth/start"
    });
    const startPayload = startResponse.json() as { url: string };
    const state = new URL(startPayload.url).searchParams.get("state");

    expect(state).toBeTruthy();

    const response = await app.inject({
      method: "GET",
      url: `/api/youtube/oauth/callback?code=test-code&state=${encodeURIComponent(state ?? "")}`
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("http://127.0.0.1:3000/?connected=1");

    const connection = context.db.getConnection();
    expect(connection?.channelId).toBe(youtube.channel.channelId);
    expect(connection?.channelTitle).toBe(youtube.channel.channelTitle);

    await app.close();
  });

  it("passes stored YouTube tokens into source tests", async () => {
    const topic = context.db.listTopics()[0];
    const source = context.db.createSource({
      topicId: topic?.id ?? 0,
      kind: "channel",
      name: "Channel feed",
      enabled: true,
      channelId: "UC12345678901234567890",
      channelUrl: null,
      query: null,
      maxItems: null
    });

    context.db.upsertConnection({
      channelId: youtube.channel.channelId,
      channelTitle: youtube.channel.channelTitle,
      encryptedTokens: encryptJson({ refresh_token: "refresh-token" }, context.config.tokenEncryptionKey),
      connectedAt: "2026-03-26T12:00:00.000Z",
      updatedAt: "2026-03-26T12:00:00.000Z"
    });

    context.scheduler.stop();
    context.db.close();
    youtube = new FakeYouTubeService(
      new Map<number, VideoCandidate[]>([
        [
          source.id,
          [
            {
              videoId: "video-1",
              title: "Morning headlines",
              publishedAt: "2026-03-26T12:00:00.000Z",
              channelId: "UC12345678901234567890",
              channelTitle: "Channel One",
              description: "",
              durationSeconds: 180,
              liveBroadcastContent: "none",
              sourceId: source.id,
              sourceKind: "channel"
            }
          ]
        ]
      ])
    );
    context = createContext({
      config: makeConfig(tempRoot),
      youtube
    });

    const { app } = buildApp(context, { serveStatic: false });
    const response = await app.inject({
      method: "POST",
      url: `/api/sources/${source.id}/test`
    });

    expect(response.statusCode).toBe(200);
    expect(youtube.testedTokens[0]).toMatchObject({ refresh_token: "refresh-token" });

    await app.close();
  });

  it("rejects OAuth callbacks with an invalid state token", async () => {
    const { app } = buildApp(context, { serveStatic: false });

    const response = await app.inject({
      method: "GET",
      url: "/api/youtube/oauth/callback?code=test-code&state=invalid"
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("http://127.0.0.1:3000/?connected=0&error=invalid_state");
    expect(context.db.getConnection()).toBeNull();

    await app.close();
  });

  it("runs all enabled topics and supports per-topic manual reruns", async () => {
    const defaultTopic = context.db.listTopics()[0];
    const secondTopic = context.db.createTopic({
      name: "Tech Briefing",
      enabled: true
    });

    const first = context.db.createSource({
      topicId: defaultTopic?.id ?? 0,
      kind: "channel",
      name: "Channel feed",
      enabled: true,
      channelId: "UC123",
      channelUrl: null,
      query: null,
      maxItems: null
    });
    const second = context.db.createSource({
      topicId: defaultTopic?.id ?? 0,
      kind: "search",
      name: "Search feed",
      enabled: true,
      channelId: null,
      channelUrl: null,
      query: "hawaii news",
      maxItems: null
    });
    const third = context.db.createSource({
      topicId: secondTopic.id,
      kind: "search",
      name: "Tech feed",
      enabled: true,
      channelId: null,
      channelUrl: null,
      query: "tech news",
      maxItems: null
    });

    youtube = new FakeYouTubeService(
      new Map<number, VideoCandidate[]>([
        [
          first.id,
          [
            {
              videoId: "video-1",
              title: "Morning headlines",
              publishedAt: "2026-03-26T12:00:00.000Z",
              channelId: "UC123",
              channelTitle: "Channel One",
              description: "",
              durationSeconds: 180,
              liveBroadcastContent: "none",
              sourceId: first.id,
              sourceKind: "channel"
            },
            {
              videoId: "video-live",
              title: "Breaking live",
              publishedAt: "2026-03-26T11:00:00.000Z",
              channelId: "UC123",
              channelTitle: "Channel One",
              description: "",
              durationSeconds: 240,
              liveBroadcastContent: "live",
              sourceId: first.id,
              sourceKind: "channel"
            }
          ]
        ],
        [
          second.id,
          [
            {
              videoId: "video-1",
              title: "Morning headlines",
              publishedAt: "2026-03-26T12:00:00.000Z",
              channelId: "UC123",
              channelTitle: "Channel One",
              description: "",
              durationSeconds: 180,
              liveBroadcastContent: "none",
              sourceId: second.id,
              sourceKind: "search"
            },
            {
              videoId: "video-2",
              title: "Island update",
              publishedAt: "2026-03-26T10:00:00.000Z",
              channelId: "UC456",
              channelTitle: "Channel Two",
              description: "",
              durationSeconds: 45,
              liveBroadcastContent: "none",
              sourceId: second.id,
              sourceKind: "search"
            }
          ]
        ],
        [
          third.id,
          [
            {
              videoId: "video-3",
              title: "Tech roundup",
              publishedAt: "2026-03-26T09:00:00.000Z",
              channelId: "UC789",
              channelTitle: "Channel Three",
              description: "",
              durationSeconds: 300,
              liveBroadcastContent: "none",
              sourceId: third.id,
              sourceKind: "search"
            }
          ]
        ]
      ])
    );

    context.db.upsertConnection({
      channelId: youtube.channel.channelId,
      channelTitle: youtube.channel.channelTitle,
      encryptedTokens: encryptJson({ refresh_token: "refresh-token" }, context.config.tokenEncryptionKey),
      connectedAt: "2026-03-26T12:00:00.000Z",
      updatedAt: "2026-03-26T12:00:00.000Z"
    });

    context.scheduler.stop();
    context.db.close();
    context = createContext({
      config: makeConfig(tempRoot),
      youtube
    });
    const { app } = buildApp(context, { serveStatic: false });

    const batchResponse = await app.inject({
      method: "POST",
      url: "/api/runs/execute"
    });

    expect(batchResponse.statusCode).toBe(200);
    const batch = batchResponse.json() as { runs: Array<{ id: number; status: string; topicName: string; playlistId: string }> };
    expect(batch.runs).toHaveLength(2);
    expect(batch.runs.map((run) => run.topicName)).toEqual([defaultTopic?.name, secondTopic.name]);
    expect(batch.runs.every((run) => run.status === "success")).toBe(true);
    expect(youtube.createdPlaylists).toBe(2);
    expect(youtube.playlistAdds[0]).toEqual(["video-1", "video-2"]);
    expect(youtube.playlistAdds[1]).toEqual(["video-3"]);
    expect(youtube.fetchedTokens.every((tokens) => tokens?.refresh_token === "refresh-token")).toBe(true);

    const detailResponse = await app.inject({
      method: "GET",
      url: `/api/runs/${batch.runs[0]?.id}`
    });

    expect(detailResponse.statusCode).toBe(200);
    const detail = detailResponse.json() as { items: RunItem[]; topicName: string };
    expect(detail.topicName).toBe(defaultTopic?.name);
    expect(detail.items.filter((item) => item.decision === "published")).toHaveLength(2);
    expect(detail.items.some((item) => item.decision === "skipped_duplicate")).toBe(true);
    expect(detail.items.some((item) => item.decision === "skipped_filter")).toBe(true);

    const rerunResponse = await app.inject({
      method: "POST",
      url: "/api/runs/execute",
      payload: {
        topicId: secondTopic.id
      }
    });

    expect(rerunResponse.statusCode).toBe(200);
    const rerun = rerunResponse.json() as { runs: Array<{ id: number; topicId: number; topicName: string; playlistId: string }> };
    expect(rerun.runs).toHaveLength(1);
    expect(rerun.runs[0]?.topicId).toBe(secondTopic.id);
    expect(rerun.runs[0]?.topicName).toBe(secondTopic.name);
    expect(youtube.createdPlaylists).toBe(2);
    expect(youtube.reusedPlaylists).toBe(1);
    expect(youtube.playlistAdds[2]).toEqual(["video-3"]);

    await app.close();
  });

  it("fails a topic run when every enabled source fetch errors", async () => {
    const topic = context.db.listTopics()[0];
    const source = context.db.createSource({
      topicId: topic?.id ?? 0,
      kind: "channel",
      name: "LinusTechTips",
      enabled: true,
      channelId: "@LinusTechTips",
      channelUrl: null,
      query: null,
      maxItems: null
    });

    context.db.upsertConnection({
      channelId: youtube.channel.channelId,
      channelTitle: youtube.channel.channelTitle,
      encryptedTokens: encryptJson({ refresh_token: "refresh-token" }, context.config.tokenEncryptionKey),
      connectedAt: "2026-03-26T12:00:00.000Z",
      updatedAt: "2026-03-26T12:00:00.000Z"
    });

    context.scheduler.stop();
    context.db.close();
    youtube = new FakeYouTubeService(new Map(), new Map([[source.id, new Error("Permission denied")]]));
    context = createContext({
      config: makeConfig(tempRoot),
      youtube
    });
    const { app } = buildApp(context, { serveStatic: false });

    const runResponse = await app.inject({
      method: "POST",
      url: "/api/runs/execute",
      payload: {
        topicId: topic?.id
      }
    });

    expect(runResponse.statusCode).toBe(200);
    const payload = runResponse.json() as { runs: Array<{ status: string; errorSummary: string | null }> };
    expect(payload.runs).toHaveLength(1);
    expect(payload.runs[0]?.status).toBe("failed");
    expect(payload.runs[0]?.errorSummary).toContain("All enabled sources failed");
    expect(payload.runs[0]?.errorSummary).toContain("LinusTechTips: Permission denied");
    expect(youtube.createdPlaylists).toBe(0);
    expect(youtube.playlistAdds).toEqual([]);

    await app.close();
  });

  it("creates the parent directory for an overridden DB path", () => {
    const dataDir = join(tempRoot, "data-root");
    const dbPath = join(tempRoot, "nested", "db", "app.db");
    const originalEnv = {
      PORT: process.env.PORT,
      HOST: process.env.HOST,
      APP_BASE_URL: process.env.APP_BASE_URL,
      DATA_DIR: process.env.DATA_DIR,
      DB_PATH: process.env.DB_PATH,
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      TOKEN_ENCRYPTION_KEY_BASE64: process.env.TOKEN_ENCRYPTION_KEY_BASE64
    };

    process.env.PORT = "3000";
    process.env.HOST = "127.0.0.1";
    process.env.APP_BASE_URL = "http://127.0.0.1:3000";
    process.env.DATA_DIR = dataDir;
    process.env.DB_PATH = dbPath;
    process.env.GOOGLE_CLIENT_ID = "client";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.TOKEN_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 3).toString("base64");

    try {
      const config = loadConfig();
      expect(config.dbPath).toBe(dbPath);
      expect(config.dataDir).toBe(dataDir);
      expect(() => new AppDatabase(config.dbPath).close()).not.toThrow();
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value == null) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
});
