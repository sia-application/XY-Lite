import { FieldValue, type Firestore } from "firebase-admin/firestore";

/**
 * 動画 ID が今も YouTube で見られるか確かめ、見られない（削除・非公開の）動画を Firestore から削除する。
 * 削除した動画 ID を返す。確認に失敗したら例外をそのまま投げ、何も削除しない。
 */
export async function removeUnavailableVideos(
  db: Firestore,
  videoIds: string[],
  listAvailable: (ids: string[]) => Promise<Set<string>>,
): Promise<string[]> {
  const ids = [...new Set(videoIds)];
  if (ids.length === 0) return [];
  const available = await listAvailable(ids);
  const missing = ids.filter((id) => !available.has(id));
  if (missing.length === 0) return [];

  const videoSnaps = await db.getAll(...missing.map((id) => db.collection("videos").doc(id)));
  const existing = videoSnaps.filter((s) => s.exists);
  if (existing.length === 0) return [];

  const perChannel = new Map<string, number>();
  for (const snap of existing) {
    const channelId = String(snap.get("channelId") ?? "");
    if (channelId) perChannel.set(channelId, (perChannel.get(channelId) ?? 0) + 1);
  }
  const channelSnaps = perChannel.size
    ? await db.getAll(...[...perChannel.keys()].map((id) => db.collection("channels").doc(id)))
    : [];

  const batch = db.batch();
  for (const snap of existing) batch.delete(snap.ref);
  for (const channel of channelSnaps) {
    if (channel.exists) batch.update(channel.ref, { videoCount: FieldValue.increment(-(perChannel.get(channel.id) ?? 0)) });
  }
  await batch.commit();
  return existing.map((s) => s.id);
}

/** 画面から送られた動画 ID の一覧を確かめる。形式が違う・多すぎる場合は null。 */
export function parseVideoIds(data: unknown, pattern: RegExp, max: number): string[] | null {
  const ids = (data as { videoIds?: unknown } | null)?.videoIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > max) return null;
  if (!ids.every((id) => typeof id === "string" && pattern.test(id))) return null;
  return [...new Set(ids as string[])];
}
