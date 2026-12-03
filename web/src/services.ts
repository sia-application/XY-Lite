import { createContext, useContext } from "react";

export interface AppUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export interface UserProfile {
  youtubeLinked: boolean;
  lastSyncedAt: Date | null;
}

export interface SubscriptionItem {
  channelId: string;
  channelTitle: string;
  thumbnailUrl: string;
  /** YouTube の登録チャンネル一覧での並び順（関連性順。0 が先頭）。まだ同期していなければ null。 */
  position?: number | null;
}

export type SubscriptionOrder = "youtube" | "name";

const nameCollator = new Intl.Collator("ja");

/** 登録チャンネルを並べ替える。YouTube の並び順が分からないものは最後に名前順で並べる。 */
export function sortSubscriptions(items: SubscriptionItem[], order: SubscriptionOrder): SubscriptionItem[] {
  const byName = (a: SubscriptionItem, b: SubscriptionItem) => nameCollator.compare(a.channelTitle, b.channelTitle);
  if (order === "name") return [...items].sort(byName);
  const pos = (item: SubscriptionItem) => item.position ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => pos(a) - pos(b) || byName(a, b));
}

/** フィードに出す動画。 */
export interface FeedVideo {
  videoId: string;
  channelId: string;
  title: string;
  thumbnailUrl: string;
  publishedAt: Date;
}

/** 動画の種類。チャンネルごとの動画画面で、通常動画・ショート・ライブ配信（アーカイブを含む）を分けて表示する（FR2.5）。 */
export type VideoKind = "video" | "short" | "live";

/**
 * ショートの縦長カードに使うサムネイル（480×360。縦長の映像が中央にあるので、中央を切り抜いて表示する）。
 * 保存しているサムネイル（320×180）より大きく、切り抜いてもぼやけにくい。
 */
export function shortThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}

/** お気に入りの動画（FR2.6）。追加したときの動画の情報を写して保存している。 */
export interface FavoriteVideo extends FeedVideo {
  kind: VideoKind;
  /** お気に入りに追加した日時。追加した直後で、サーバーの時刻がまだ届いていなければ null。 */
  favoritedAt: Date | null;
}

/** お気に入りを追加した新しい順に並べる（追加した直後のもの＝日時がまだないものを先頭に）。 */
export function sortFavorites(items: FavoriteVideo[]): FavoriteVideo[] {
  const at = (v: FavoriteVideo) => v.favoritedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => at(b) - at(a) || (a.videoId < b.videoId ? -1 : 1));
}

/** 動画の問い合わせ 1 回分。last は続きを読むための位置（中身は Services の実装が決める）。 */
export interface VideoPage {
  videos: FeedVideo[];
  last: unknown;
}

/** 埋め込みプレーヤーのエラーコード（100: 見つからない・非公開、101 / 150: 埋め込み不可）。 */
export interface PlayerHandlers {
  onError(code: number): void;
}

export interface PlayerHandle {
  destroy(): void;
}

export type BackfillStatus = "pending" | "running" | "waiting_quota" | "done" | "error";

/** チャンネルごとの過去動画の取り込み状況。 */
export interface ChannelProgress {
  channelId: string;
  status: BackfillStatus;
  videoCount: number;
  resumeAt: Date | null;
}

export type BackendErrorKind = "relink_required" | "quota_exceeded" | "unauthenticated" | "unavailable";

/** サーバー処理の失敗。画面は kind を見てメッセージを決める。 */
export class BackendError extends Error {
  constructor(readonly kind: BackendErrorKind) {
    super(kind);
    this.name = "BackendError";
  }
}

type Unsubscribe = () => void;

/** 画面が使う外部サービス（Firebase）。テストでは偽物に差し替える。 */
export interface Services {
  onAuthChange(callback: (user: AppUser | null) => void): Unsubscribe;
  login(): Promise<void>;
  logout(): Promise<void>;
  watchProfile(uid: string, callback: (profile: UserProfile) => void, onError: (error: Error) => void): Unsubscribe;
  watchSubscriptions(
    uid: string,
    callback: (items: SubscriptionItem[]) => void,
    onError: (error: Error) => void,
  ): Unsubscribe;
  /** 指定したチャンネルの取り込み状況を監視する。届いた分を channelId ごとにまとめて渡す。 */
  watchChannels(
    channelIds: string[],
    callback: (progress: Map<string, ChannelProgress>) => void,
    onError: (error: Error) => void,
  ): Unsubscribe;
  /** 指定したチャンネルのお気に入りを監視する（並び順は呼び出し側で決める）。 */
  watchFavorites(
    uid: string,
    channelId: string,
    callback: (items: FavoriteVideo[]) => void,
    onError: (error: Error) => void,
  ): Unsubscribe;
  /** 動画がお気に入りかどうかを監視する。 */
  watchFavorite(
    uid: string,
    videoId: string,
    callback: (favorite: boolean) => void,
    onError: (error: Error) => void,
  ): Unsubscribe;
  /** 動画をお気に入りに追加する（true）・外す（false）。 */
  setFavorite(videoId: string, favorite: boolean): Promise<void>;
  /** 指定したチャンネル（30 個まで）の動画を、新しい順に after の続きから limit 本読む。kind を指定すると、その種類だけ。 */
  fetchVideos(channelIds: string[], after: unknown, limit: number, kind?: VideoKind): Promise<VideoPage>;
  /** 動画が今も見られるかサーバーに確かめてもらい、削除された動画 ID を受け取る。 */
  checkVideos(videoIds: string[]): Promise<string[]>;
  /** container の中に YouTube の埋め込みプレーヤーを作る。 */
  createPlayer(container: HTMLElement, videoId: string, handlers: PlayerHandlers): PlayerHandle;
  startYoutubeLink(): Promise<string>;
  syncSubscriptions(): Promise<number>;
  /**
   * 登録チャンネルの新着を確かめて保存してもらい、新しく保存された本数を受け取る（FR5）。
   * force は「更新」のとき（false ならサーバーが 30 分以内に確かめていれば何もしない）。
   */
  refreshFeed(force: boolean): Promise<number>;
  deleteMyData(): Promise<void>;
  navigate(url: string): void;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error("ServicesContext が設定されていません");
  return services;
}

/** 連携後に戻ってきた URL の ?link= の値を、画面に出すメッセージにする。 */
export function linkResultMessage(result: string | null): { tone: "info" | "error"; text: string } | null {
  switch (result) {
    case "ok":
      return { tone: "info", text: "YouTube と連携しました。" };
    case "sync_failed":
      return { tone: "error", text: "連携しましたが、登録チャンネルの取り込みに失敗しました。更新ボタンでもう一度お試しください。" };
    case "cancelled":
      return { tone: "error", text: "連携がキャンセルされました。" };
    case "invalid":
      return { tone: "error", text: "連携の有効期限が切れました。もう一度お試しください。" };
    case "failed":
      return { tone: "error", text: "連携に失敗しました。時間をおいてもう一度お試しください。" };
    default:
      return null;
  }
}

/** サーバー処理の失敗を、利用者向けのメッセージにする。 */
export function backendErrorMessage(error: unknown): string {
  const kind = error instanceof BackendError ? error.kind : "unavailable";
  switch (kind) {
    case "relink_required":
      return "YouTube との連携が切れています。もう一度連携してください。";
    case "quota_exceeded":
      return "YouTube の 1 日の利用上限に達しました。明日もう一度お試しください。";
    case "unauthenticated":
      return "ログインの有効期限が切れました。もう一度ログインしてください。";
    default:
      return "うまくいきませんでした。時間をおいてもう一度お試しください。";
  }
}

export interface UpdateResult {
  message: { tone: "info" | "error"; text: string };
  /** 同期か新着の確認のどちらかが成功した（フィードを読み直す）。 */
  changed: boolean;
  /** 新しく保存された動画の本数（確かめられなければ 0）。 */
  added: number;
}

/**
 * 「更新」ボタン（フィード・登録チャンネルの画面）。登録チャンネルを同期してから新着を確かめる（FR2.2, FR5）。
 * 同期が失敗しても（上限・再連携が必要など）新着は確かめる（RSS は YouTube の連携なしで読める）。
 */
export async function updateSubscriptionsAndFeed(services: Services): Promise<UpdateResult> {
  const texts: string[] = [];
  let failed = false;
  let changed = false;
  let added = 0;
  try {
    const count = await services.syncSubscriptions();
    texts.push(`登録チャンネルを更新しました（${count} 件）。`);
    changed = true;
  } catch (e) {
    texts.push(backendErrorMessage(e));
    failed = true;
  }
  try {
    added = await services.refreshFeed(true);
    texts.push(added > 0 ? `新着 ${added} 本。` : "新着はありません。");
    changed = true;
  } catch (e) {
    console.error("refreshFeed failed", e);
    texts.push("新着を確認できませんでした。");
    failed = true;
  }
  return { message: { tone: failed ? "error" : "info", text: texts.join("") }, changed, added };
}

const resumeFormat = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** チャンネルの取り込み状況を、一覧に添える短い文にする。 */
export function backfillLabel(progress: ChannelProgress | undefined): string {
  if (!progress) return "";
  const count = progress.videoCount.toLocaleString("ja-JP");
  switch (progress.status) {
    case "pending":
      return "取り込み待ち";
    case "running":
      return `取り込み中（${count} 本）`;
    case "waiting_quota":
      return progress.resumeAt
        ? `1 日の上限のため ${resumeFormat.format(progress.resumeAt)} に再開（${count} 本）`
        : `1 日の上限のため明日再開（${count} 本）`;
    case "done":
      return `${count} 本`;
    case "error":
      return "取り込みに失敗しました";
  }
}

/** 登録チャンネル全体の取り込みの進み具合。 */
export function backfillSummary(channelIds: string[], progress: Map<string, ChannelProgress>): string | null {
  if (channelIds.length === 0) return null;
  let done = 0;
  let failed = 0;
  let videos = 0;
  for (const id of channelIds) {
    const p = progress.get(id);
    if (!p) continue;
    videos += p.videoCount;
    if (p.status === "done") done += 1;
    if (p.status === "error") failed += 1;
  }
  const total = channelIds.length;
  const failedText = failed > 0 ? `、失敗 ${failed}` : "";
  if (done === total) return `過去動画の取り込みはすべて完了しています（計 ${videos.toLocaleString("ja-JP")} 本）。`;
  return `過去動画の取り込み: ${done} / ${total} チャンネル完了${failedText}（計 ${videos.toLocaleString("ja-JP")} 本）`;
}

/** 配列を size 個ずつに分ける（Firestore の in 条件の上限に合わせるため）。 */
export function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

/** 公開日時を「3 時間前」「2026/1/2」のような短い文にする。 */
export function formatPublished(publishedAt: Date, now: Date = new Date()): string {
  const minutes = Math.floor((now.getTime() - publishedAt.getTime()) / 60_000);
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes} 分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 時間前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 日前`;
  return `${publishedAt.getFullYear()}/${publishedAt.getMonth() + 1}/${publishedAt.getDate()}`;
}

/** YouTube で開くときの URL。 */
export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}
