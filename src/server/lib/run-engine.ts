import { decryptJson } from "./crypto";
import { computeRunWindow } from "./time";
import type { AppDatabase } from "../db";
import type { AppConfig } from "./config";
import type {
  AppSettings,
  OAuthTokens,
  Run,
  RunDecision,
  RunItem,
  Source,
  Topic,
  VideoCandidate
} from "../types";
import type { YouTubeService } from "../youtube/service";

function formatPlaylistDate(windowEndIso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Pacific/Honolulu",
    month: "long",
    day: "numeric",
    year: "numeric"
  }).format(new Date(windowEndIso));
}

function renderPlaylistTitle(baseName: string, windowEndIso: string): string {
  return `${baseName.trim()} - ${formatPlaylistDate(windowEndIso)}`;
}

function renderPlaylistDescription(topicName: string, windowStartIso: string, windowEndIso: string, sourceCount: number): string {
  return [
    `Auto-curated YouTube playlist for ${topicName}.`,
    `Window: ${windowStartIso} to ${windowEndIso}`,
    `Sources scanned: ${sourceCount}`
  ].join("\n");
}

function withinContentPolicy(candidate: VideoCandidate): boolean {
  return candidate.liveBroadcastContent === "none";
}

function errorMessage(value: unknown): string {
  if (value instanceof Error && value.message) {
    return value.message;
  }

  return "Unexpected error.";
}

function dedupeCandidates(candidates: VideoCandidate[]): { published: VideoCandidate[]; skipped: Array<VideoCandidate & { decision: RunDecision }> } {
  const seen = new Set<string>();
  const published: VideoCandidate[] = [];
  const skipped: Array<VideoCandidate & { decision: RunDecision }> = [];

  for (const candidate of candidates) {
    if (!withinContentPolicy(candidate)) {
      skipped.push({ ...candidate, decision: "skipped_filter" });
      continue;
    }

    if (seen.has(candidate.videoId)) {
      skipped.push({ ...candidate, decision: "skipped_duplicate" });
      continue;
    }

    seen.add(candidate.videoId);
    published.push(candidate);
  }

  return { published, skipped };
}

export class RunInProgressError extends Error {
  constructor() {
    super("A playlist run is already in progress.");
  }
}

export class RunEngine {
  private running = false;

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly youtube: YouTubeService
  ) {}

  isRunning(): boolean {
    return this.running;
  }

  async executeRuns(options?: { topicId?: number | null }): Promise<Run[]> {
    if (this.running) {
      throw new RunInProgressError();
    }

    this.running = true;

    try {
      const topics = this.resolveTopics(options?.topicId);
      if (topics.length === 0) {
        return [];
      }

      const runs: Run[] = [];
      for (const topic of topics) {
        runs.push(await this.executeTopicRun(topic));
      }

      return runs;
    } finally {
      this.running = false;
    }
  }

  async testSource(source: Source): Promise<VideoCandidate[]> {
    const settings = this.db.getSettings();
    const window = computeRunWindow(settings.runTimeHst);
    const connection = this.db.getConnection();
    const tokens = connection ? decryptJson<OAuthTokens>(connection.encryptedTokens, this.config.tokenEncryptionKey) : undefined;
    return this.youtube.testSource(source, window.windowStartIso, window.windowEndIso, tokens);
  }

  getRunSummary() {
    const settings = this.db.getSettings();
    const window = computeRunWindow(settings.runTimeHst);
    return {
      settings,
      nextRunIso: window.nextRunIso,
      runs: this.db.listRuns(),
      sources: this.db.listSources(),
      topics: this.db.listTopics(),
      connection: this.db.getConnection()
    };
  }

  private resolveTopics(topicId?: number | null): Topic[] {
    if (topicId != null) {
      const topic = this.db.getTopic(topicId);
      if (!topic) {
        throw new Error("Topic not found.");
      }

      return [topic];
    }

    return this.db.listTopics().filter((topic) => topic.enabled);
  }

  private async executeTopicRun(topic: Topic): Promise<Run> {
    const settings = this.db.getSettings();
    const window = computeRunWindow(settings.runTimeHst);
    const run = this.db.createRun({
      runKey: window.runKey,
      topicId: topic.id,
      topicName: topic.name
    });

    try {
      const connection = this.db.getConnection();
      if (!connection) {
        throw new Error("No YouTube account is connected.");
      }

      const tokens = decryptJson<OAuthTokens>(connection.encryptedTokens, this.config.tokenEncryptionKey);
      const sources = this.db
        .listSources()
        .filter((source) => source.enabled && source.topicId === topic.id);

      if (sources.length === 0) {
        return this.db.completeRun({
          id: run.id,
          status: "skipped",
          errorSummary: "No enabled sources configured for this topic."
        }) as Run;
      }

      const candidates = await this.collectCandidates(settings, sources, window.windowStartIso, window.windowEndIso, tokens);
      const { published, skipped } = dedupeCandidates(candidates);

      const playlistTitle = renderPlaylistTitle(topic.name, window.windowEndIso);
      const playlist = await this.youtube.upsertPlaylist({
        tokens,
        title: playlistTitle,
        description: renderPlaylistDescription(topic.name, window.windowStartIso, window.windowEndIso, sources.length),
        privacyStatus: settings.playlistVisibility
      });

      await this.youtube.addVideosToPlaylist({
        tokens,
        playlistId: playlist.id,
        videoIds: published.map((item) => item.videoId)
      });

      this.db.insertRunItems([
        ...published.map<Omit<RunItem, "id">>((item, index) => ({
          runId: run.id,
          videoId: item.videoId,
          title: item.title,
          sourceId: item.sourceId,
          sourceKind: item.sourceKind,
          publishedAt: item.publishedAt,
          playlistPosition: index,
          decision: "published",
          channelTitle: item.channelTitle
        })),
        ...skipped.map<Omit<RunItem, "id">>((item) => ({
          runId: run.id,
          videoId: item.videoId,
          title: item.title,
          sourceId: item.sourceId,
          sourceKind: item.sourceKind,
          publishedAt: item.publishedAt,
          playlistPosition: null,
          decision: item.decision,
          channelTitle: item.channelTitle
        }))
      ]);

      return this.db.completeRun({
        id: run.id,
        status: "success",
        playlistId: playlist.id,
        playlistTitle,
        playlistUrl: playlist.url
      }) as Run;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown run failure";
      return this.db.completeRun({
        id: run.id,
        status: "failed",
        errorSummary: message
      }) as Run;
    }
  }

  private async collectCandidates(
    settings: AppSettings,
    sources: Source[],
    windowStartIso: string,
    windowEndIso: string,
    tokens: OAuthTokens
  ): Promise<VideoCandidate[]> {
    const perSourceDefault = settings.maxItemsPerSource ?? 15;
    const results = await Promise.all(
      sources.map(async (source) => {
        try {
          const limit = source.maxItems ?? perSourceDefault;
          return {
            source,
            candidates: await this.youtube.fetchSourceCandidates(source, windowStartIso, windowEndIso, limit, tokens)
          };
        } catch (error) {
          return {
            source,
            error
          };
        }
      })
    );

    const failures = results.filter((result): result is { source: Source; error: unknown } => "error" in result);
    if (failures.length === sources.length && failures.length > 0) {
      const summary = failures.map((failure) => `${failure.source.name}: ${errorMessage(failure.error)}`).join(" | ");
      throw new Error(`All enabled sources failed: ${summary}`);
    }

    return results
      .filter((result): result is { source: Source; candidates: VideoCandidate[] } => "candidates" in result)
      .flatMap((result) => result.candidates)
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  }
}
