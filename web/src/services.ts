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
