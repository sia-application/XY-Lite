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
  startYoutubeLink(): Promise<string>;
  syncSubscriptions(): Promise<number>;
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
