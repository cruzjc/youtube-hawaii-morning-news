import Database from "better-sqlite3";
import type {
  AppSettings,
  Run,
  RunItem,
  RunStatus,
  Source,
  StoredConnection,
  Topic
} from "./types";

export type TopicDeleteResult = "deleted" | "not_found" | "has_sources" | "last_topic";

function boolFromDb(value: number): boolean {
  return value === 1;
}

function normalizeLegacyPlaylistBaseName(value: string): string {
  return value.replace(/\s*[-–—]?\s*\{date\}\s*/gi, "").trim() || "Hawaii Morning News";
}

function normalizeTopicName(value: string): string {
  return value.trim();
}

export class AppDatabase {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initialize();
  }

  close(): void {
    this.db.close();
  }

  private initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        run_time_hst TEXT NOT NULL,
        playlist_visibility TEXT NOT NULL,
        playlist_name_template TEXT NOT NULL,
        max_items_per_source INTEGER,
        timezone TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        topic_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        channel_id TEXT,
        channel_url TEXT,
        query TEXT,
        max_items INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS youtube_connection (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        channel_id TEXT NOT NULL,
        channel_title TEXT NOT NULL,
        encrypted_tokens TEXT NOT NULL,
        connected_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_key TEXT NOT NULL,
        topic_id INTEGER,
        topic_name TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        playlist_id TEXT,
        playlist_title TEXT,
        playlist_url TEXT,
        error_summary TEXT
      );

      CREATE TABLE IF NOT EXISTS run_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        video_id TEXT NOT NULL,
        title TEXT NOT NULL,
        source_id INTEGER NOT NULL,
        source_kind TEXT NOT NULL,
        published_at TEXT NOT NULL,
        playlist_position INTEGER,
        decision TEXT NOT NULL,
        channel_title TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
        FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
      );
    `);

    this.db
      .prepare(`
        INSERT INTO settings (id, run_time_hst, playlist_visibility, playlist_name_template, max_items_per_source, timezone)
        VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `)
      .run("05:00", "public", "Hawaii Morning News", null, "Pacific/Honolulu");

    this.migrateTopicSchema();

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_sources_topic_id ON sources(topic_id);
      CREATE INDEX IF NOT EXISTS idx_runs_topic_started_at ON runs(topic_id, started_at DESC);
    `);
  }

  private migrateTopicSchema(): void {
    if (!this.hasColumn("sources", "topic_id")) {
      this.db.exec(`ALTER TABLE sources ADD COLUMN topic_id INTEGER`);
    }

    if (!this.hasColumn("runs", "topic_id")) {
      this.db.exec(`ALTER TABLE runs ADD COLUMN topic_id INTEGER`);
    }

    if (!this.hasColumn("runs", "topic_name")) {
      this.db.exec(`ALTER TABLE runs ADD COLUMN topic_name TEXT`);
    }

    const defaultTopicId = this.ensureDefaultTopic();
    this.db.prepare(`UPDATE sources SET topic_id = ? WHERE topic_id IS NULL`).run(defaultTopicId);
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    const rows = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    return rows.some((row) => row.name === columnName);
  }

  private getLegacyPlaylistBaseName(): string {
    const row = this.db.prepare(`SELECT playlist_name_template FROM settings WHERE id = 1`).get() as
      | {
          playlist_name_template: string;
        }
      | undefined;

    return normalizeLegacyPlaylistBaseName(row?.playlist_name_template ?? "Hawaii Morning News");
  }

  private ensureDefaultTopic(): number {
    const existing = this.db.prepare(`SELECT id FROM topics ORDER BY id ASC LIMIT 1`).get() as
      | {
          id: number;
        }
      | undefined;

    if (existing) {
      return existing.id;
    }

    const now = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO topics (name, enabled, created_at, updated_at)
        VALUES (?, 1, ?, ?)
      `)
      .run(this.getLegacyPlaylistBaseName(), now, now);

    return Number(result.lastInsertRowid);
  }

  listTopics(): Topic[] {
    const rows = this.db.prepare(`SELECT * FROM topics ORDER BY created_at ASC`).all() as Array<{
      id: number;
      name: string;
      enabled: number;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: boolFromDb(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  getTopic(id: number): Topic | null {
    const row = this.db.prepare(`SELECT * FROM topics WHERE id = ?`).get(id) as
      | {
          id: number;
          name: string;
          enabled: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      name: row.name,
      enabled: boolFromDb(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  getTopicByName(name: string): Topic | null {
    const row = this.db.prepare(`SELECT * FROM topics WHERE lower(name) = lower(?)`).get(name.trim()) as
      | {
          id: number;
          name: string;
          enabled: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      name: row.name,
      enabled: boolFromDb(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  createTopic(input: Omit<Topic, "id" | "createdAt" | "updatedAt">): Topic {
    const now = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO topics (name, enabled, created_at, updated_at)
        VALUES (@name, @enabled, @created_at, @updated_at)
      `)
      .run({
        name: normalizeTopicName(input.name),
        enabled: input.enabled ? 1 : 0,
        created_at: now,
        updated_at: now
      });

    return this.getTopic(Number(result.lastInsertRowid)) as Topic;
  }

  updateTopic(id: number, input: Partial<Omit<Topic, "id" | "createdAt" | "updatedAt">>): Topic | null {
    const current = this.getTopic(id);
    if (!current) {
      return null;
    }

    const next = {
      ...current,
      ...input,
      updatedAt: new Date().toISOString()
    };

    this.db
      .prepare(`
        UPDATE topics
        SET name = @name,
            enabled = @enabled,
            updated_at = @updated_at
        WHERE id = @id
      `)
      .run({
        id,
        name: normalizeTopicName(next.name),
        enabled: next.enabled ? 1 : 0,
        updated_at: next.updatedAt
      });

    return this.getTopic(id);
  }

  deleteTopic(id: number): TopicDeleteResult {
    const current = this.getTopic(id);
    if (!current) {
      return "not_found";
    }

    const topicCount = this.db.prepare(`SELECT COUNT(*) AS count FROM topics`).get() as { count: number };
    if (topicCount.count <= 1) {
      return "last_topic";
    }

    const sourceCount = this.db.prepare(`SELECT COUNT(*) AS count FROM sources WHERE topic_id = ?`).get(id) as { count: number };
    if (sourceCount.count > 0) {
      return "has_sources";
    }

    this.db.prepare(`DELETE FROM topics WHERE id = ?`).run(id);
    return "deleted";
  }

  getSettings(): AppSettings {
    const row = this.db.prepare(`SELECT * FROM settings WHERE id = 1`).get() as {
      run_time_hst: string;
      playlist_visibility: AppSettings["playlistVisibility"];
      max_items_per_source: number | null;
      timezone: string;
    };

    return {
      runTimeHst: row.run_time_hst,
      playlistVisibility: row.playlist_visibility,
      maxItemsPerSource: row.max_items_per_source,
      timezone: row.timezone
    };
  }

  updateSettings(input: AppSettings): AppSettings {
    this.db
      .prepare(`
        UPDATE settings
        SET run_time_hst = @run_time_hst,
            playlist_visibility = @playlist_visibility,
            max_items_per_source = @max_items_per_source,
            timezone = @timezone
        WHERE id = 1
      `)
      .run({
        run_time_hst: input.runTimeHst,
        playlist_visibility: input.playlistVisibility,
        max_items_per_source: input.maxItemsPerSource,
        timezone: input.timezone
      });

    return this.getSettings();
  }

  listSources(): Source[] {
    const rows = this.db.prepare(`SELECT * FROM sources ORDER BY created_at DESC`).all() as Array<{
      id: number;
      topic_id: number;
      kind: Source["kind"];
      name: string;
      enabled: number;
      channel_id: string | null;
      channel_url: string | null;
      query: string | null;
      max_items: number | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      topicId: row.topic_id,
      kind: row.kind,
      name: row.name,
      enabled: boolFromDb(row.enabled),
      channelId: row.channel_id,
      channelUrl: row.channel_url,
      query: row.query,
      maxItems: row.max_items,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  getSource(id: number): Source | null {
    const row = this.db.prepare(`SELECT * FROM sources WHERE id = ?`).get(id) as
      | {
          id: number;
          topic_id: number;
          kind: Source["kind"];
          name: string;
          enabled: number;
          channel_id: string | null;
          channel_url: string | null;
          query: string | null;
          max_items: number | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      topicId: row.topic_id,
      kind: row.kind,
      name: row.name,
      enabled: boolFromDb(row.enabled),
      channelId: row.channel_id,
      channelUrl: row.channel_url,
      query: row.query,
      maxItems: row.max_items,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  createSource(input: Omit<Source, "id" | "createdAt" | "updatedAt">): Source {
    const now = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO sources (topic_id, kind, name, enabled, channel_id, channel_url, query, max_items, created_at, updated_at)
        VALUES (@topic_id, @kind, @name, @enabled, @channel_id, @channel_url, @query, @max_items, @created_at, @updated_at)
      `)
      .run({
        topic_id: input.topicId,
        kind: input.kind,
        name: input.name,
        enabled: input.enabled ? 1 : 0,
        channel_id: input.channelId,
        channel_url: input.channelUrl,
        query: input.query,
        max_items: input.maxItems,
        created_at: now,
        updated_at: now
      });

    return this.getSource(Number(result.lastInsertRowid)) as Source;
  }

  updateSource(id: number, input: Partial<Omit<Source, "id" | "createdAt" | "updatedAt">>): Source | null {
    const current = this.getSource(id);
    if (!current) {
      return null;
    }

    const next = {
      ...current,
      ...input,
      updatedAt: new Date().toISOString()
    };

    this.db
      .prepare(`
        UPDATE sources
        SET topic_id = @topic_id,
            kind = @kind,
            name = @name,
            enabled = @enabled,
            channel_id = @channel_id,
            channel_url = @channel_url,
            query = @query,
            max_items = @max_items,
            updated_at = @updated_at
        WHERE id = @id
      `)
      .run({
        id,
        topic_id: next.topicId,
        kind: next.kind,
        name: next.name,
        enabled: next.enabled ? 1 : 0,
        channel_id: next.channelId,
        channel_url: next.channelUrl,
        query: next.query,
        max_items: next.maxItems,
        updated_at: next.updatedAt
      });

    return this.getSource(id);
  }

  deleteSource(id: number): boolean {
    const result = this.db.prepare(`DELETE FROM sources WHERE id = ?`).run(id);
    return result.changes > 0;
  }

  getConnection(): StoredConnection | null {
    const row = this.db.prepare(`SELECT * FROM youtube_connection WHERE id = 1`).get() as
      | {
          channel_id: string;
          channel_title: string;
          encrypted_tokens: string;
          connected_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      channelId: row.channel_id,
      channelTitle: row.channel_title,
      encryptedTokens: row.encrypted_tokens,
      connectedAt: row.connected_at,
      updatedAt: row.updated_at
    };
  }

  upsertConnection(input: StoredConnection): StoredConnection {
    this.db
      .prepare(`
        INSERT INTO youtube_connection (id, channel_id, channel_title, encrypted_tokens, connected_at, updated_at)
        VALUES (1, @channel_id, @channel_title, @encrypted_tokens, @connected_at, @updated_at)
        ON CONFLICT(id) DO UPDATE SET
          channel_id = excluded.channel_id,
          channel_title = excluded.channel_title,
          encrypted_tokens = excluded.encrypted_tokens,
          connected_at = excluded.connected_at,
          updated_at = excluded.updated_at
      `)
      .run({
        channel_id: input.channelId,
        channel_title: input.channelTitle,
        encrypted_tokens: input.encryptedTokens,
        connected_at: input.connectedAt,
        updated_at: input.updatedAt
      });

    return this.getConnection() as StoredConnection;
  }

  deleteConnection(): void {
    this.db.prepare(`DELETE FROM youtube_connection WHERE id = 1`).run();
  }

  createRun(input: { runKey: string; topicId?: number | null; topicName?: string | null }): Run {
    const startedAt = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO runs (run_key, topic_id, topic_name, started_at, finished_at, status, playlist_id, playlist_title, playlist_url, error_summary)
        VALUES (@run_key, @topic_id, @topic_name, @started_at, NULL, 'running', NULL, NULL, NULL, NULL)
      `)
      .run({
        run_key: input.runKey,
        topic_id: input.topicId ?? null,
        topic_name: input.topicName ?? null,
        started_at: startedAt
      });

    return this.getRun(Number(result.lastInsertRowid)) as Run;
  }

  completeRun(input: {
    id: number;
    status: RunStatus;
    playlistId?: string | null;
    playlistTitle?: string | null;
    playlistUrl?: string | null;
    errorSummary?: string | null;
  }): Run | null {
    this.db
      .prepare(`
        UPDATE runs
        SET finished_at = @finished_at,
            status = @status,
            playlist_id = @playlist_id,
            playlist_title = @playlist_title,
            playlist_url = @playlist_url,
            error_summary = @error_summary
        WHERE id = @id
      `)
      .run({
        id: input.id,
        finished_at: new Date().toISOString(),
        status: input.status,
        playlist_id: input.playlistId ?? null,
        playlist_title: input.playlistTitle ?? null,
        playlist_url: input.playlistUrl ?? null,
        error_summary: input.errorSummary ?? null
      });

    return this.getRun(input.id);
  }

  getRun(id: number): Run | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as
      | {
          id: number;
          run_key: string;
          topic_id: number | null;
          topic_name: string | null;
          started_at: string;
          finished_at: string | null;
          status: RunStatus;
          playlist_id: string | null;
          playlist_title: string | null;
          playlist_url: string | null;
          error_summary: string | null;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runKey: row.run_key,
      topicId: row.topic_id,
      topicName: row.topic_name,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      playlistId: row.playlist_id,
      playlistTitle: row.playlist_title,
      playlistUrl: row.playlist_url,
      errorSummary: row.error_summary
    };
  }

  listRuns(): Run[] {
    const rows = this.db.prepare(`SELECT * FROM runs ORDER BY started_at DESC LIMIT 50`).all() as Array<{
      id: number;
      run_key: string;
      topic_id: number | null;
      topic_name: string | null;
      started_at: string;
      finished_at: string | null;
      status: RunStatus;
      playlist_id: string | null;
      playlist_title: string | null;
      playlist_url: string | null;
      error_summary: string | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      runKey: row.run_key,
      topicId: row.topic_id,
      topicName: row.topic_name,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      playlistId: row.playlist_id,
      playlistTitle: row.playlist_title,
      playlistUrl: row.playlist_url,
      errorSummary: row.error_summary
    }));
  }

  listRunItems(runId: number): RunItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM run_items WHERE run_id = ? ORDER BY COALESCE(playlist_position, 999999), published_at DESC`)
      .all(runId) as Array<{
      id: number;
      run_id: number;
      video_id: string;
      title: string;
      source_id: number;
      source_kind: Source["kind"];
      published_at: string;
      playlist_position: number | null;
      decision: RunItem["decision"];
      channel_title: string | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      runId: row.run_id,
      videoId: row.video_id,
      title: row.title,
      sourceId: row.source_id,
      sourceKind: row.source_kind,
      publishedAt: row.published_at,
      playlistPosition: row.playlist_position,
      decision: row.decision,
      channelTitle: row.channel_title
    }));
  }

  findSuccessfulRun(runKey: string, topicId: number): Run | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE run_key = ? AND topic_id = ? AND status = 'success' ORDER BY started_at DESC LIMIT 1`)
      .get(runKey, topicId) as
      | {
          id: number;
          run_key: string;
          topic_id: number | null;
          topic_name: string | null;
          started_at: string;
          finished_at: string | null;
          status: RunStatus;
          playlist_id: string | null;
          playlist_title: string | null;
          playlist_url: string | null;
          error_summary: string | null;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runKey: row.run_key,
      topicId: row.topic_id,
      topicName: row.topic_name,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      playlistId: row.playlist_id,
      playlistTitle: row.playlist_title,
      playlistUrl: row.playlist_url,
      errorSummary: row.error_summary
    };
  }

  insertRunItems(items: Array<Omit<RunItem, "id">>): void {
    const insert = this.db.prepare(`
      INSERT INTO run_items (run_id, video_id, title, source_id, source_kind, published_at, playlist_position, decision, channel_title)
      VALUES (@run_id, @video_id, @title, @source_id, @source_kind, @published_at, @playlist_position, @decision, @channel_title)
    `);

    const transaction = this.db.transaction((records: Array<Omit<RunItem, "id">>) => {
      for (const item of records) {
        insert.run({
          run_id: item.runId,
          video_id: item.videoId,
          title: item.title,
          source_id: item.sourceId,
          source_kind: item.sourceKind,
          published_at: item.publishedAt,
          playlist_position: item.playlistPosition,
          decision: item.decision,
          channel_title: item.channelTitle
        });
      }
    });

    transaction(items);
  }
}
