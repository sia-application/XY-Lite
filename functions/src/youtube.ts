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

/** 自分の登録チャンネルをすべて取得する（50 件ごとに 1 ユニット）。 */
export async function listSubscriptions(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<Subscription[]> {
  const result: Subscription[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ part: "snippet", mine: "true", maxResults: "50" });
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
