import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { VIDEO_ID_PATTERN } from "./youtube.js";

/** お気に入りにできない動画（存在しない・登録していないチャンネルの動画）。 */
export class FavoriteNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FavoriteNotAllowedError";
  }
}

const KINDS: ReadonlySet<string> = new Set(["video", "short", "live"]);

/**
 * 動画をお気に入りに追加する、または外す（FR2.6）。
 * 追加するときは、動画の情報（チャンネル・種類・タイトル・サムネイル・公開日時）を写して users/{uid}/favorites に保存する。
 * 登録しているチャンネルの動画だけを追加できる（FR3）。外すのは、動画やチャンネルがなくなっていてもできる。
 */
export async function setFavorite(db: Firestore, uid: string, videoId: string, favorite: boolean): Promise<void> {
  const ref = db.collection("users").doc(uid).collection("favorites").doc(videoId);
  if (!favorite) {
    await ref.delete();
    return;
  }
  const video = await db.collection("videos").doc(videoId).get();
  if (!video.exists) throw new FavoriteNotAllowedError("video_not_found");
  const channelId = String(video.get("channelId") ?? "");
  const subscribed = channelId
    ? await db.collection("users").doc(uid).collection("subscriptions").doc(channelId).get()
    : null;
  if (!subscribed?.exists) throw new FavoriteNotAllowedError("not_subscribed");

  const kind = String(video.get("kind") ?? "video");
  await ref.set({
    channelId,
    kind: KINDS.has(kind) ? kind : "video",
    title: video.get("title") ?? "",
    thumbnailUrl: video.get("thumbnailUrl") ?? "",
    publishedAt: video.get("publishedAt"),
    favoritedAt: FieldValue.serverTimestamp(),
  });
}

/** 画面から送られた内容を確かめる。形式が違えば null。 */
export function parseFavoriteRequest(data: unknown): { videoId: string; favorite: boolean } | null {
  const { videoId, favorite } = (data ?? {}) as { videoId?: unknown; favorite?: unknown };
  if (typeof videoId !== "string" || !VIDEO_ID_PATTERN.test(videoId) || typeof favorite !== "boolean") return null;
  return { videoId, favorite };
}
