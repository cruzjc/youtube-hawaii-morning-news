import path from "node:path";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import cors from "@fastify/cors";
import staticPlugin from "@fastify/static";
import { loadConfig, type AppConfig } from "./lib/config";
import { encryptJson, signJson, verifySignedJson } from "./lib/crypto";
import { AppDatabase } from "./db";
import { AppScheduler } from "./lib/scheduler";
import { RunEngine, RunInProgressError } from "./lib/run-engine";
import { settingsSchema, sourceInputSchema, topicInputSchema } from "./lib/validation";
import { computeRunWindow, formatNextRun } from "./lib/time";
import { GoogleYouTubeService, type YouTubeService } from "./youtube/service";
import type { OAuthTokens, Source, YouTubeConnection } from "./types";

export interface AppContext {
  config: AppConfig;
  db: AppDatabase;
  youtube: YouTubeService;
  engine: RunEngine;
  scheduler: AppScheduler;
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

interface OAuthStatePayload {
  issuedAt: number;
  nonce: string;
}

function summarizeConnection(ctx: AppContext): YouTubeConnection {
  const record = ctx.db.getConnection();
  if (!record) {
    return {
      connected: false,
      channelTitle: null,
      channelId: null,
      connectedAt: null,
      tokenStatus: "missing"
    };
  }

  return {
    connected: true,
    channelTitle: record.channelTitle,
    channelId: record.channelId,
    connectedAt: record.connectedAt,
    tokenStatus: "configured"
  };
}

function toSourceRecord(input: Omit<Source, "id" | "createdAt" | "updatedAt">) {
  return {
    ...input,
    topicId: input.topicId,
    channelId: input.channelId ?? null,
    channelUrl: input.channelUrl ?? null,
    query: input.query ?? null,
    maxItems: input.maxItems ?? null
  };
}

function buildAppRedirect(base: string, params: Record<string, string | undefined>): string {
  const url = new URL(base);

  for (const [key, value] of Object.entries(params)) {
    if (!value) {
      continue;
    }
    url.searchParams.set(key, value);
  }

  return url.toString();
}

function createOAuthStateToken(key: Buffer): string {
  return signJson(
    {
      issuedAt: Date.now(),
      nonce: randomUUID()
    } satisfies OAuthStatePayload,
    key
  );
}

function isValidOAuthStateToken(token: string | undefined, key: Buffer): boolean {
  if (!token) {
    return false;
  }

  const parsed = verifySignedJson<OAuthStatePayload>(token, key);
  if (!parsed || typeof parsed.issuedAt !== "number" || typeof parsed.nonce !== "string") {
    return false;
  }

  const now = Date.now();
  return parsed.issuedAt <= now + 10_000 && now - parsed.issuedAt <= OAUTH_STATE_TTL_MS;
}

function errorMessage(value: unknown): string {
  if (value instanceof Error && value.message) {
    return value.message;
  }

  return "Unexpected error.";
}

export function createContext(overrides?: Partial<Pick<AppContext, "config" | "youtube">>): AppContext {
  const config = overrides?.config ?? loadConfig();
  const db = new AppDatabase(config.dbPath);
  const youtube =
    overrides?.youtube ??
    new GoogleYouTubeService({
      clientId: config.googleClientId,
      clientSecret: config.googleClientSecret,
      appBaseUrl: config.appBaseUrl
    });
  const engine = new RunEngine(db, config, youtube);
  const scheduler = new AppScheduler(engine);

  return {
    config,
    db,
    youtube,
    engine,
    scheduler
  };
}

export function buildApp(context = createContext(), options?: { serveStatic?: boolean }) {
  const app = Fastify({
    logger: true
  });

  app.register(cors, { origin: true });
  const serveStatic = options?.serveStatic ?? true;
  if (serveStatic) {
    const distRoot = path.resolve(process.cwd(), "dist/client");
    const staticRoot = existsSync(distRoot) ? distRoot : path.resolve(process.cwd(), "src/client");
    app.register(staticPlugin, {
      root: staticRoot,
      prefix: "/"
    });
  }

  app.get("/health", async () => ({
    ok: true,
    uptime: process.uptime()
  }));

  app.get("/api/dashboard", async () => {
    const settings = context.db.getSettings();
    const window = computeRunWindow(settings.runTimeHst);
    const topics = context.db.listTopics();
    return {
      settings,
      nextRunIso: window.nextRunIso,
      nextRunLabel: formatNextRun(window.nextRunIso),
      connection: summarizeConnection(context),
      runs: context.db.listRuns(),
      topicCount: topics.length,
      enabledTopicCount: topics.filter((topic) => topic.enabled).length,
      sourceCount: context.db.listSources().length
    };
  });

  app.get("/api/topics", async () => context.db.listTopics());

  app.post("/api/topics", async (request, reply) => {
    const parsed = topicInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    if (context.db.getTopicByName(parsed.data.name)) {
      return reply.code(400).send({ error: "Topic name already exists." });
    }

    const created = context.db.createTopic({
      name: parsed.data.name,
      enabled: parsed.data.enabled
    });

    return reply.code(201).send(created);
  });

  app.patch<{ Params: { id: string } }>("/api/topics/:id", async (request, reply) => {
    const parsed = topicInputSchema.partial().safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const topicId = Number(request.params.id);
    if (parsed.data.name) {
      const existing = context.db.getTopicByName(parsed.data.name);
      if (existing && existing.id !== topicId) {
        return reply.code(400).send({ error: "Topic name already exists." });
      }
    }

    const updated = context.db.updateTopic(topicId, {
      name: parsed.data.name,
      enabled: parsed.data.enabled
    });

    if (!updated) {
      return reply.code(404).send({ error: "Topic not found." });
    }

    return updated;
  });

  app.delete<{ Params: { id: string } }>("/api/topics/:id", async (request, reply) => {
    const result = context.db.deleteTopic(Number(request.params.id));
    if (result === "not_found") {
      return reply.code(404).send({ error: "Topic not found." });
    }

    if (result === "last_topic") {
      return reply.code(400).send({ error: "At least one topic must remain." });
    }

    if (result === "has_sources") {
      return reply.code(400).send({ error: "Reassign or remove sources before deleting this topic." });
    }

    return reply.code(204).send();
  });

  app.get("/api/sources", async () => context.db.listSources());

  app.post("/api/sources", async (request, reply) => {
    const parsed = sourceInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    if (!context.db.getTopic(parsed.data.topicId)) {
      return reply.code(400).send({ error: "Topic not found." });
    }

    const created = context.db.createSource(
      toSourceRecord({
        topicId: parsed.data.topicId,
        kind: parsed.data.kind,
        name: parsed.data.name,
        enabled: parsed.data.enabled,
        channelId: parsed.data.channelId ?? null,
        channelUrl: parsed.data.channelUrl ?? null,
        query: parsed.data.query ?? null,
        maxItems: parsed.data.maxItems ?? null
      })
    );

    return reply.code(201).send(created);
  });

  app.patch<{ Params: { id: string } }>("/api/sources/:id", async (request, reply) => {
    const parsed = sourceInputSchema.partial().safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const sourceId = Number(request.params.id);
    if (parsed.data.topicId != null && !context.db.getTopic(parsed.data.topicId)) {
      return reply.code(400).send({ error: "Topic not found." });
    }

    const updated = context.db.updateSource(sourceId, {
      topicId: parsed.data.topicId,
      kind: parsed.data.kind,
      name: parsed.data.name,
      enabled: parsed.data.enabled,
      channelId: parsed.data.channelId,
      channelUrl: parsed.data.channelUrl,
      query: parsed.data.query,
      maxItems: parsed.data.maxItems
    });

    if (!updated) {
      return reply.code(404).send({ error: "Source not found." });
    }

    return updated;
  });

  app.delete<{ Params: { id: string } }>("/api/sources/:id", async (request, reply) => {
    const deleted = context.db.deleteSource(Number(request.params.id));
    if (!deleted) {
      return reply.code(404).send({ error: "Source not found." });
    }

    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/test", async (request, reply) => {
    const source = context.db.getSource(Number(request.params.id));
    if (!source) {
      return reply.code(404).send({ error: "Source not found." });
    }

    const candidates = await context.engine.testSource(source);
    return {
      source,
      candidates
    };
  });

  app.get("/api/settings", async () => context.db.getSettings());

  app.patch("/api/settings", async (request, reply) => {
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const updated = context.db.updateSettings({
      runTimeHst: parsed.data.runTimeHst,
      playlistVisibility: parsed.data.playlistVisibility,
      maxItemsPerSource: parsed.data.maxItemsPerSource ?? null,
      timezone: "Pacific/Honolulu"
    });

    context.scheduler.start(updated.runTimeHst);
    return updated;
  });

  app.get("/api/youtube/connection", async () => summarizeConnection(context));

  app.get("/api/youtube/oauth/setup", async () => context.youtube.getOAuthSetup());

  app.post("/api/youtube/oauth/start", async (_, reply) => {
    const oauthSetup = context.youtube.getOAuthSetup();
    if (!oauthSetup.canStartOAuth) {
      return reply.code(400).send({
        error: oauthSetup.warnings[0] ?? "OAuth is not configured correctly.",
        warnings: oauthSetup.warnings
      });
    }

    return {
      url: context.youtube.getAuthUrl(createOAuthStateToken(context.config.tokenEncryptionKey))
    };
  });

  app.get("/api/youtube/oauth/callback", async (request, reply) => {
    const query = request.query as {
      code?: string;
      error?: string;
      error_description?: string;
      state?: string;
    };

    if (!isValidOAuthStateToken(query.state, context.config.tokenEncryptionKey)) {
      return reply.redirect(buildAppRedirect(context.config.appBaseUrl, { connected: "0", error: "invalid_state" }));
    }

    if (query.error) {
      return reply.redirect(
        buildAppRedirect(context.config.appBaseUrl, {
          connected: "0",
          error: query.error,
          reason: query.error_description
        })
      );
    }

    const code = query.code;
    if (!code) {
      return reply.redirect(buildAppRedirect(context.config.appBaseUrl, { connected: "0", error: "missing_code" }));
    }

    try {
      const result = await context.youtube.exchangeCode(code);
      const now = new Date().toISOString();
      context.db.upsertConnection({
        channelId: result.channel.channelId,
        channelTitle: result.channel.channelTitle,
        encryptedTokens: encryptJson(result.tokens, context.config.tokenEncryptionKey),
        connectedAt: now,
        updatedAt: now
      });

      return reply.redirect(buildAppRedirect(context.config.appBaseUrl, { connected: "1" }));
    } catch (error) {
      return reply.redirect(
        buildAppRedirect(context.config.appBaseUrl, {
          connected: "0",
          error: "oauth_exchange_failed",
          reason: errorMessage(error)
        })
      );
    }
  });

  app.delete("/api/youtube/connection", async (_, reply) => {
    context.db.deleteConnection();
    return reply.code(204).send();
  });

  app.post("/api/runs/execute", async (request, reply) => {
    const body = (request.body as { topicId?: unknown } | undefined) ?? undefined;
    const topicId = body?.topicId;

    if (topicId != null && (!Number.isInteger(topicId) || Number(topicId) <= 0)) {
      return reply.code(400).send({ error: "topicId must be a positive integer." });
    }

    if (typeof topicId === "number" && !context.db.getTopic(topicId)) {
      return reply.code(404).send({ error: "Topic not found." });
    }

    try {
      return {
        runs: await context.engine.executeRuns({
          topicId: typeof topicId === "number" ? topicId : undefined
        })
      };
    } catch (error) {
      if (error instanceof RunInProgressError) {
        return reply.code(409).send({ error: error.message });
      }

      throw error;
    }
  });

  app.get("/api/runs", async () => context.db.listRuns());

  app.get<{ Params: { id: string } }>("/api/runs/:id", async (request, reply) => {
    const run = context.db.getRun(Number(request.params.id));
    if (!run) {
      return reply.code(404).send({ error: "Run not found." });
    }

    return {
      ...run,
      items: context.db.listRunItems(run.id)
    };
  });

  if (serveStatic) {
    app.setNotFoundHandler(async (request, reply) => {
      const pathname = new URL(request.raw.url ?? "/", "http://localhost").pathname;
      const wantsHtml = request.headers.accept?.includes("text/html") ?? false;
      const isDocumentRequest =
        (request.method === "GET" || request.method === "HEAD") &&
        !pathname.startsWith("/api") &&
        path.posix.extname(pathname) === "" &&
        wantsHtml;

      if (isDocumentRequest) {
        return reply.type("text/html").sendFile("index.html");
      }

      return reply.code(404).send({ error: "Not found." });
    });
  }

  app.addHook("onClose", async () => {
    context.scheduler.stop();
    context.db.close();
  });

  return { app, context };
}
