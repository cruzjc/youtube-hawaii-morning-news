import { google, youtube_v3 } from "googleapis";
import type { Credentials, OAuth2Client } from "google-auth-library";
import type { OAuthTokens, PlaylistVisibility, Source, VideoCandidate } from "../types";

const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube"];
const YOUTUBE_CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{20,}$/;

function parseISODurationToSeconds(duration: string | undefined): number | null {
  if (!duration) {
    return null;
  }

  const match = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) {
    return null;
  }

  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  return hours * 3600 + minutes * 60 + seconds;
}

function buildOAuthClient(clientId: string, clientSecret: string, redirectUri: string): OAuth2Client {
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

function toVideoCandidate(source: Source, item: youtube_v3.Schema$Video): VideoCandidate | null {
  const snippet = item.snippet;
  const details = item.contentDetails;
  const status = item.status;

  if (!item.id) {
    return null;
  }

  if (status?.privacyStatus && status.privacyStatus !== "public") {
    return null;
  }

  if (!snippet?.publishedAt || !snippet.channelId || !snippet.channelTitle || !snippet.title) {
    return null;
  }

  return {
    videoId: item.id,
    title: snippet.title,
    publishedAt: snippet.publishedAt,
    channelId: snippet.channelId,
    channelTitle: snippet.channelTitle,
    description: snippet.description ?? "",
    durationSeconds: parseISODurationToSeconds(details?.duration ?? undefined),
    liveBroadcastContent: (snippet.liveBroadcastContent as VideoCandidate["liveBroadcastContent"]) ?? "none",
    sourceId: source.id,
    sourceKind: source.kind
  };
}

function toGoogleCredentials(tokens: OAuthTokens): Credentials {
  return Object.fromEntries(Object.entries(tokens).filter(([, value]) => value != null)) as Credentials;
}

export interface ParsedChannelReference {
  kind: "id" | "handle" | "username";
  value: string;
  label: string;
}

function parseChannelIdentifier(value: string | null | undefined): ParsedChannelReference | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }

  if (YOUTUBE_CHANNEL_ID_PATTERN.test(trimmed)) {
    return {
      kind: "id",
      value: trimmed,
      label: trimmed
    };
  }

  const handleMatch = trimmed.match(/(^|\/)(@[A-Za-z0-9._-]+)(?=$|[/?#])/);
  if (handleMatch?.[2]) {
    return {
      kind: "handle",
      value: handleMatch[2].slice(1),
      label: handleMatch[2]
    };
  }

  return null;
}

export function parseChannelReferenceFromSource(source: Source): ParsedChannelReference | null {
  const directReference = parseChannelIdentifier(source.channelId);
  if (directReference) {
    return directReference;
  }

  const channelUrl = source.channelUrl?.trim();
  if (!channelUrl) {
    return null;
  }

  const directIdMatch = channelUrl.match(/\/channel\/([A-Za-z0-9_-]+)/i);
  if (directIdMatch?.[1]) {
    return {
      kind: "id",
      value: directIdMatch[1],
      label: directIdMatch[1]
    };
  }

  const handleReference = parseChannelIdentifier(channelUrl);
  if (handleReference) {
    return handleReference;
  }

  const usernameMatch = channelUrl.match(/\/user\/([^/?#]+)/i);
  if (usernameMatch?.[1]) {
    return {
      kind: "username",
      value: usernameMatch[1],
      label: usernameMatch[1]
    };
  }

  return null;
}

export interface ConnectedChannel {
  channelId: string;
  channelTitle: string;
}

export interface OAuthSetup {
  appBaseUrl: string;
  redirectUri: string;
  scopes: string[];
  warnings: string[];
  canStartOAuth: boolean;
}

export interface YouTubeService {
  getAuthUrl(state?: string): string;
  getOAuthSetup(): OAuthSetup;
  exchangeCode(code: string): Promise<{ tokens: OAuthTokens; channel: ConnectedChannel }>;
  resolveChannel(source: Source, tokens?: OAuthTokens): Promise<string>;
  testSource(source: Source, windowStartIso: string, windowEndIso: string, tokens?: OAuthTokens): Promise<VideoCandidate[]>;
  fetchSourceCandidates(
    source: Source,
    windowStartIso: string,
    windowEndIso: string,
    limit: number,
    tokens?: OAuthTokens
  ): Promise<VideoCandidate[]>;
  upsertPlaylist(input: {
    tokens: OAuthTokens;
    title: string;
    description: string;
    privacyStatus: PlaylistVisibility;
  }): Promise<{ id: string; url: string }>;
  addVideosToPlaylist(input: { tokens: OAuthTokens; playlistId: string; videoIds: string[] }): Promise<void>;
  getConnectedChannel(tokens: OAuthTokens): Promise<ConnectedChannel>;
}

export interface YouTubeServiceOptions {
  clientId: string;
  clientSecret: string;
  appBaseUrl: string;
}

export class GoogleYouTubeService implements YouTubeService {
  private readonly options: YouTubeServiceOptions;

  constructor(options: YouTubeServiceOptions) {
    this.options = options;
  }

  getAuthUrl(state?: string): string {
    const client = buildOAuthClient(
      this.options.clientId,
      this.options.clientSecret,
      this.getRedirectUri()
    );

    return client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      state,
      scope: YOUTUBE_SCOPES
    });
  }

  getOAuthSetup(): OAuthSetup {
    const warnings = this.getOAuthWarnings();
    return {
      appBaseUrl: this.options.appBaseUrl,
      redirectUri: this.getRedirectUri(),
      scopes: [...YOUTUBE_SCOPES],
      warnings,
      canStartOAuth: warnings.length === 0
    };
  }

  async exchangeCode(code: string): Promise<{ tokens: OAuthTokens; channel: ConnectedChannel }> {
    const client = buildOAuthClient(
      this.options.clientId,
      this.options.clientSecret,
      this.getRedirectUri()
    );
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);
    const channel = await this.getConnectedChannel(tokens);

    return { tokens, channel };
  }

  async getConnectedChannel(tokens: OAuthTokens): Promise<ConnectedChannel> {
    const youtube = await this.getAuthedYoutube(tokens);
    const response = await youtube.channels.list({
      mine: true,
      part: ["snippet"]
    });

    const item = response.data.items?.[0];
    if (!item?.id || !item.snippet?.title) {
      throw new Error("Unable to resolve the connected YouTube channel.");
    }

    return {
      channelId: item.id,
      channelTitle: item.snippet.title
    };
  }

  async resolveChannel(source: Source, tokens?: OAuthTokens): Promise<string> {
    const reference = this.getChannelReference(source);
    if (reference.kind === "id") {
      return reference.value;
    }

    const youtube = await this.getReadableYoutube(tokens);
    return this.resolveChannelReference(youtube, reference);
  }

  async testSource(
    source: Source,
    windowStartIso: string,
    windowEndIso: string,
    tokens?: OAuthTokens
  ): Promise<VideoCandidate[]> {
    return this.fetchSourceCandidates(source, windowStartIso, windowEndIso, 10, tokens);
  }

  async fetchSourceCandidates(
    source: Source,
    windowStartIso: string,
    windowEndIso: string,
    limit: number,
    tokens?: OAuthTokens
  ): Promise<VideoCandidate[]> {
    if (source.kind === "channel") {
      const youtube = await this.getReadableYoutube(tokens);
      const channelId = await this.resolveChannelReference(youtube, this.getChannelReference(source));
      return this.fetchChannelCandidates(youtube, source, channelId, windowStartIso, windowEndIso, limit);
    }

    const youtube = await this.getReadableYoutube(tokens);
    return this.fetchSearchCandidates(youtube, source, windowStartIso, windowEndIso, limit);
  }

  async upsertPlaylist(input: {
    tokens: OAuthTokens;
    title: string;
    description: string;
    privacyStatus: PlaylistVisibility;
  }): Promise<{ id: string; url: string }> {
    const youtube = await this.getAuthedYoutube(input.tokens);
    const existing = await this.findPlaylistByTitle(youtube, input.title);
    if (existing?.id) {
      await this.clearPlaylist(youtube, existing.id);
      await youtube.playlists.update({
        part: ["snippet", "status"],
        requestBody: {
          id: existing.id,
          snippet: {
            title: input.title,
            description: input.description
          },
          status: {
            privacyStatus: input.privacyStatus
          }
        }
      });

      return {
        id: existing.id,
        url: `https://www.youtube.com/playlist?list=${existing.id}`
      };
    }

    const response = await youtube.playlists.insert({
      part: ["snippet", "status"],
      requestBody: {
        snippet: {
          title: input.title,
          description: input.description
        },
        status: {
          privacyStatus: input.privacyStatus
        }
      }
    });

    const playlistId = response.data.id;
    if (!playlistId) {
      throw new Error("YouTube did not return a playlist ID.");
    }

    return {
      id: playlistId,
      url: `https://www.youtube.com/playlist?list=${playlistId}`
    };
  }

  async addVideosToPlaylist(input: { tokens: OAuthTokens; playlistId: string; videoIds: string[] }): Promise<void> {
    const youtube = await this.getAuthedYoutube(input.tokens);

    for (const videoId of input.videoIds) {
      await youtube.playlistItems.insert({
        part: ["snippet"],
        requestBody: {
          snippet: {
            playlistId: input.playlistId,
            resourceId: {
              kind: "youtube#video",
              videoId
            }
          }
        }
      });
    }
  }

  private async fetchChannelCandidates(
    youtube: youtube_v3.Youtube,
    source: Source,
    channelId: string,
    windowStartIso: string,
    windowEndIso: string,
    limit: number
  ): Promise<VideoCandidate[]> {
    const searchResponse = await youtube.search.list({
      part: ["snippet"],
      channelId,
      maxResults: Math.min(limit, 50),
      order: "date",
      publishedAfter: windowStartIso,
      type: ["video"]
    });
    const ids = (searchResponse.data.items ?? [])
      .map((item) => item.id?.videoId)
      .filter((videoId): videoId is string => Boolean(videoId));

    return this.hydrateCandidates(youtube, source, ids, windowStartIso, windowEndIso);
  }

  private async fetchSearchCandidates(
    youtube: youtube_v3.Youtube,
    source: Source,
    windowStartIso: string,
    windowEndIso: string,
    limit: number
  ): Promise<VideoCandidate[]> {
    const searchResponse = await youtube.search.list({
      part: ["snippet"],
      q: source.query ?? "",
      maxResults: Math.min(limit, 50),
      order: "date",
      publishedAfter: windowStartIso,
      type: ["video"]
    });
    const ids = (searchResponse.data.items ?? [])
      .map((item) => item.id?.videoId)
      .filter((videoId): videoId is string => Boolean(videoId));

    return this.hydrateCandidates(youtube, source, ids, windowStartIso, windowEndIso);
  }

  private async hydrateCandidates(
    youtube: youtube_v3.Youtube,
    source: Source,
    ids: string[],
    windowStartIso: string,
    windowEndIso: string
  ): Promise<VideoCandidate[]> {
    if (ids.length === 0) {
      return [];
    }

    const videoResponse = await youtube.videos.list({
      part: ["snippet", "contentDetails", "status"],
      id: ids
    });

    const windowStart = new Date(windowStartIso).getTime();
    const windowEnd = new Date(windowEndIso).getTime();

    return (videoResponse.data.items ?? [])
      .map((item) => toVideoCandidate(source, item))
      .filter((item): item is VideoCandidate => Boolean(item))
      .filter((item) => {
        const published = new Date(item.publishedAt).getTime();
        return published >= windowStart && published <= windowEnd;
      })
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  }

  private getChannelReference(source: Source): ParsedChannelReference {
    const reference = parseChannelReferenceFromSource(source);
    if (reference) {
      return reference;
    }

    throw new Error("Channel sources require a direct channel ID, @handle, or a supported YouTube channel URL.");
  }

  private async resolveChannelReference(youtube: youtube_v3.Youtube, reference: ParsedChannelReference): Promise<string> {
    if (reference.kind === "id") {
      return reference.value;
    }

    const response =
      reference.kind === "handle"
        ? await youtube.channels.list({
            part: ["id"],
            forHandle: reference.value
          })
        : await youtube.channels.list({
            part: ["id"],
            forUsername: reference.value
          });

    const channelId = response.data.items?.[0]?.id;
    if (channelId) {
      return channelId;
    }

    throw new Error(
      reference.kind === "handle"
        ? `Unable to resolve YouTube handle ${reference.label}.`
        : `Unable to resolve YouTube username ${reference.label}.`
    );
  }

  private async getAuthedYoutube(tokens: OAuthTokens) {
    const client = buildOAuthClient(
      this.options.clientId,
      this.options.clientSecret,
      this.getRedirectUri()
    );
    client.setCredentials(toGoogleCredentials(tokens));
    return google.youtube({
      version: "v3",
      auth: client
    });
  }

  private async getReadableYoutube(tokens?: OAuthTokens) {
    if (!tokens?.access_token && !tokens?.refresh_token) {
      throw new Error("Connect a YouTube account before testing sources or running curation.");
    }

    return this.getAuthedYoutube(tokens);
  }

  private async findPlaylistByTitle(youtube: youtube_v3.Youtube, title: string) {
    let pageToken: string | undefined;

    do {
      const response = await youtube.playlists.list({
        mine: true,
        part: ["snippet"],
        maxResults: 50,
        pageToken
      });
      const match = response.data.items?.find((item) => item.snippet?.title === title);
      if (match?.id) {
        return match;
      }
      pageToken = response.data.nextPageToken ?? undefined;
    } while (pageToken);

    return null;
  }

  private async clearPlaylist(youtube: youtube_v3.Youtube, playlistId: string): Promise<void> {
    do {
      const response = await youtube.playlistItems.list({
        playlistId,
        part: ["id"],
        maxResults: 50
      });

      const itemIds = (response.data.items ?? [])
        .map((item) => item.id)
        .filter((itemId): itemId is string => Boolean(itemId));

      if (itemIds.length === 0) {
        return;
      }

      for (const itemId of itemIds) {
        await youtube.playlistItems.delete({
          id: itemId
        });
      }
    } while (true);
  }

  private getRedirectUri(): string {
    return `${this.options.appBaseUrl.replace(/\/+$/, "")}/api/youtube/oauth/callback`;
  }

  private getOAuthWarnings(): string[] {
    const warnings: string[] = [];
    const appUrl = new URL(this.options.appBaseUrl);
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

    if (this.options.clientId === "replace-me" || this.options.clientSecret === "replace-me") {
      warnings.push("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to real Google OAuth credentials.");
    }

    if (appUrl.protocol !== "https:" && !loopbackHosts.has(appUrl.hostname)) {
      warnings.push("Google OAuth requires APP_BASE_URL to use HTTPS unless the host is localhost.");
    }

    return warnings;
  }
}
