import { QuotaExceededError, RelinkRequiredError, UpstreamError } from "./errors.js";

const API_BASE = "https://www.googleapis.com/youtube/v3";

export interface Subscription {
  channelId: string;
  title: string;
  thumbnailUrl: string;
}

interface SubscriptionsPage {
  nextPageToken?: string;
  items?: Array<{
    snippet?: {
      title?: string;
      resourceId?: { channelId?: string };
      thumbnails?: { default?: { url?: string } };
    };
  }>;
}

async function throwForStatus(res: Response): Promise<never> {
  if (res.status === 401) throw new RelinkRequiredError();
  const body = (await res.json().catch(() => ({}))) as {
    error?: { errors?: Array<{ reason?: string }> };
  };
  const reasons = body.error?.errors?.map((e) => e.reason) ?? [];
  if (res.status === 403 && reasons.some((r) => r === "quotaExceeded" || r === "dailyLimitExceeded")) {
    throw new QuotaExceededError();
  }
  throw new UpstreamError(`YouTube API error: HTTP ${res.status} ${reasons.join(",")}`, res.status);
}

/** 自分の登録チャンネルをすべて、YouTube の登録チャンネル一覧と同じ関連性順で取得する（50 件ごとに 1 ユニット）。 */
export async function listSubscriptions(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<Subscription[]> {
  const result: Subscription[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ part: "snippet", mine: "true", maxResults: "50", order: "relevance" });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetchImpl(`${API_BASE}/subscriptions?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) await throwForStatus(res);
    const page = (await res.json()) as SubscriptionsPage;
    for (const item of page.items ?? []) {
      const channelId = item.snippet?.resourceId?.channelId;
      if (!channelId) continue;
      result.push({
        channelId,
        title: item.snippet?.title ?? "",
        thumbnailUrl: item.snippet?.thumbnails?.default?.url ?? "",
      });
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return result;
}

/** チャンネルの「アップロード動画」再生リスト ID（UC... → UU...）。 */
export function uploadsPlaylistId(channelId: string): string {
  return channelId.startsWith("UC") ? `UU${channelId.slice(2)}` : channelId;
}

export interface UploadVideo {
  videoId: string;
  title: string;
  thumbnailUrl: string;
  publishedAt: Date;
}

export interface UploadsPage {
  videos: UploadVideo[];
  nextPageToken?: string;
  /** 再生リストが見つからない（動画が 1 本もないチャンネルなど）。 */
  notFound?: boolean;
}

interface PlaylistItemsPage {
  nextPageToken?: string;
  items?: Array<{
    snippet?: {
      title?: string;
      resourceId?: { videoId?: string };
      thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
    };
    contentDetails?: { videoId?: string; videoPublishedAt?: string };
  }>;
}

/**
 * チャンネルの「アップロード動画」再生リストを 1 ページ（50 本、1 ユニット）取得する。
 * 新しい順に並んでいる。非公開・削除済みの動画（公開日時がないもの）は除く。
 */
export async function fetchUploadsPage(
  apiKey: string,
  playlistId: string,
  pageToken: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadsPage> {
  const params = new URLSearchParams({ part: "snippet,contentDetails", playlistId, maxResults: "50", key: apiKey });
  if (pageToken) params.set("pageToken", pageToken);
  const res = await fetchImpl(`${API_BASE}/playlistItems?${params.toString()}`);
  if (res.status === 404) return { videos: [], notFound: true };
  if (!res.ok) await throwForStatus(res);
  const page = (await res.json()) as PlaylistItemsPage;
  const videos: UploadVideo[] = [];
  for (const item of page.items ?? []) {
    const videoId = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
    const published = item.contentDetails?.videoPublishedAt;
    if (!videoId || !published) continue;
    const publishedAt = new Date(published);
    if (Number.isNaN(publishedAt.getTime())) continue;
    videos.push({
      videoId,
      title: item.snippet?.title ?? "",
      thumbnailUrl: item.snippet?.thumbnails?.medium?.url ?? item.snippet?.thumbnails?.default?.url ?? "",
      publishedAt,
    });
  }
  return { videos, nextPageToken: page.nextPageToken };
}
