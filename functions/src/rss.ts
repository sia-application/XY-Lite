import { UpstreamError } from "./errors.js";
import { VIDEO_ID_PATTERN } from "./youtube.js";

const RSS_BASE = "https://www.youtube.com/feeds/videos.xml";
/** 1 件の RSS を待つ時間。 */
export const RSS_TIMEOUT_MS = 10_000;
/** YouTube に「アクセスが多すぎる」（429）と断られたとき、読み直すまでに待つ時間（この 1〜2 倍のどこか）。 */
export const RSS_RETRY_DELAY_MS = 3_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** RSS の 1 件（新しい順に最大 15 件）。 */
export interface RssEntry {
  videoId: string;
  title: string;
  publishedAt: Date;
}

/** チャンネルのアップロード動画すべての RSS。 */
export function channelFeedUrl(channelId: string): string {
  return `${RSS_BASE}?channel_id=${encodeURIComponent(channelId)}`;
}

/** 再生リスト（ショート `UUSH…`・ライブ配信 `UULV…`）の RSS。 */
export function playlistFeedUrl(playlistId: string): string {
  return `${RSS_BASE}?playlist_id=${encodeURIComponent(playlistId)}`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML の文字参照（&amp; &#39; &#x27; など）を元の文字に戻す。 */
export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[ref.toLowerCase()] ?? match;
  });
}

function tag(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? match[1] : null;
}

/**
 * YouTube の RSS（Atom）から動画を取り出す。必要な項目（動画 ID・タイトル・公開日時）だけを読む。
 * 項目が欠けた entry・動画 ID の形式が違う entry は飛ばす。feed でなければ（HTML など）例外。
 */
export function parseFeed(xml: string): RssEntry[] {
  if (!/<feed[\s>]/.test(xml)) throw new UpstreamError("RSS: not a feed");
  const entries: RssEntry[] = [];
  for (const [, body] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const videoId = tag(body, "yt:videoId");
    const published = tag(body, "published");
    if (!videoId || !VIDEO_ID_PATTERN.test(videoId) || !published) continue;
    const publishedAt = new Date(published);
    if (Number.isNaN(publishedAt.getTime())) continue;
    entries.push({ videoId, title: decodeXml(tag(body, "title") ?? ""), publishedAt });
  }
  return entries;
}

/**
 * RSS を取得する。見つからない（404）ときは null（再生リストがない＝その種類の動画がないチャンネル）。
 * 「アクセスが多すぎる」（429）なら少し待って 1 回だけ読み直す（2026-12-04 の本番で 414 チャンネル中 21 件が 429 になったため）。
 * そのほかの失敗（500・時間切れ・形式違い・2 回目の 429）は UpstreamError。
 */
export async function fetchFeed(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = RSS_TIMEOUT_MS,
  retryDelayMs = RSS_RETRY_DELAY_MS,
): Promise<RssEntry[] | null> {
  let res: Response;
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new UpstreamError(`RSS: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.status !== 429 || attempt >= 2) break;
    // 同時に断られたほかの読み直しと重ならないよう、待つ時間をばらつかせる
    await wait(retryDelayMs * (1 + Math.random()));
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new UpstreamError(`RSS: HTTP ${res.status}`, res.status);
  return parseFeed(await res.text());
}
