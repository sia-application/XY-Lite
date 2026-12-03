import { FieldValue, type Firestore, type WriteBatch } from "firebase-admin/firestore";
import { uploadsPlaylistId, type Subscription } from "./youtube.js";

const BATCH_LIMIT = 400;

export interface SubscriptionDiff {
  added: Subscription[];
  kept: Subscription[];
  removed: string[];
}

/** 保存済みの登録チャンネル ID と、YouTube 上の最新一覧の差分。 */
export function diffSubscriptions(existingIds: Iterable<string>, latest: Subscription[]): SubscriptionDiff {
  const existing = new Set(existingIds);
  const latestIds = new Set<string>();
  const added: Subscription[] = [];
  const kept: Subscription[] = [];
  for (const sub of latest) {
    if (latestIds.has(sub.channelId)) continue;
    latestIds.add(sub.channelId);
    (existing.has(sub.channelId) ? kept : added).push(sub);
  }
  const removed = [...existing].filter((id) => !latestIds.has(id));
  return { added, kept, removed };
}

/** バッチの書き込み上限を超えないよう、区切りながら書き込む。 */
export class ChunkedWriter {
  private batch: WriteBatch;
  private count = 0;
  private readonly pending: Promise<unknown>[] = [];

  constructor(private readonly db: Firestore) {
    this.batch = db.batch();
  }

  add(op: (batch: WriteBatch) => void): void {
    op(this.batch);
    this.count += 1;
    if (this.count >= BATCH_LIMIT) {
      this.pending.push(this.batch.commit());
      this.batch = this.db.batch();
      this.count = 0;
    }
  }

  async flush(): Promise<void> {
    if (this.count > 0) this.pending.push(this.batch.commit());
    await Promise.all(this.pending);
  }
}

/** 誰も登録していないチャンネルと、その動画を削除する。 */
export async function deleteOrphanChannels(db: Firestore, channelIds: string[]): Promise<number> {
  let deleted = 0;
  for (const channelId of channelIds) {
    const channelRef = db.collection("channels").doc(channelId);
    const snap = await channelRef.get();
    if (!snap.exists || (snap.get("subscriberCount") ?? 0) > 0) continue;
    const videos = await db.collection("videos").where("channelId", "==", channelId).select().get();
    const writer = new ChunkedWriter(db);
    for (const video of videos.docs) writer.add((b) => b.delete(video.ref));
    writer.add((b) => b.delete(channelRef));
    await writer.flush();
    deleted += 1;
  }
  return deleted;
}

/** YouTube 上の最新一覧に合わせて、利用者の登録チャンネルとチャンネル情報を更新する。 */
export async function applySubscriptions(db: Firestore, uid: string, latest: Subscription[]): Promise<SubscriptionDiff> {
  const userRef = db.collection("users").doc(uid);
  const subsRef = userRef.collection("subscriptions");
  const existing = await subsRef.select().get();
  const diff = diffSubscriptions(
    existing.docs.map((d) => d.id),
    latest,
  );

  const channelsRef = db.collection("channels");
  const addedChannelSnaps = diff.added.length
    ? await db.getAll(...diff.added.map((s) => channelsRef.doc(s.channelId)))
    : [];
  const newChannelIds = new Set(addedChannelSnaps.filter((s) => !s.exists).map((s) => s.id));

  const writer = new ChunkedWriter(db);
  for (const sub of diff.added) {
    writer.add((b) =>
      b.set(subsRef.doc(sub.channelId), {
        channelTitle: sub.title,
        thumbnailUrl: sub.thumbnailUrl,
        subscribedAt: FieldValue.serverTimestamp(),
      }),
    );
    writer.add((b) =>
      b.set(
        channelsRef.doc(sub.channelId),
        {
          title: sub.title,
          thumbnailUrl: sub.thumbnailUrl,
          uploadsPlaylistId: uploadsPlaylistId(sub.channelId),
          subscriberCount: FieldValue.increment(1),
          ...(newChannelIds.has(sub.channelId) ? { backfillStatus: "pending" } : {}),
        },
        { merge: true },
      ),
    );
  }
  for (const sub of diff.kept) {
    writer.add((b) =>
      b.set(subsRef.doc(sub.channelId), { channelTitle: sub.title, thumbnailUrl: sub.thumbnailUrl }, { merge: true }),
    );
  }
  for (const channelId of diff.removed) {
    writer.add((b) => b.delete(subsRef.doc(channelId)));
    writer.add((b) => b.set(channelsRef.doc(channelId), { subscriberCount: FieldValue.increment(-1) }, { merge: true }));
  }
  writer.add((b) =>
    b.set(userRef, { youtubeLinked: true, lastSyncedAt: FieldValue.serverTimestamp() }, { merge: true }),
  );
  await writer.flush();

  await deleteOrphanChannels(db, diff.removed);
  return diff;
}
