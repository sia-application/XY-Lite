import { FieldValue, type Firestore, type WriteBatch } from "firebase-admin/firestore";
import { uploadsPlaylistId, type Subscription } from "./youtube.js";

const BATCH_LIMIT = 400;

export interface SubscriptionDiff {
  added: Subscription[];
  kept: Subscription[];
  removed: string[];
}

/** 保存済みの登録チャンネル ID と、YouTube 上の最新一覧の差分。latest は YouTube の並び順。 */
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
  // まだないチャンネルと、誰も登録しなくなって削除待ちのチャンネルは、最初から取り込み直す
  const newChannelIds = new Set(
    addedChannelSnaps.filter((s) => !s.exists || (s.get("subscriberCount") ?? 0) <= 0).map((s) => s.id),
  );
  const position = new Map(latest.map((sub, i) => [sub.channelId, i] as const));

  const writer = new ChunkedWriter(db);
  for (const sub of diff.added) {
    writer.add((b) =>
      b.set(subsRef.doc(sub.channelId), {
        channelTitle: sub.title,
        thumbnailUrl: sub.thumbnailUrl,
        position: position.get(sub.channelId) ?? 0,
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
          ...(newChannelIds.has(sub.channelId)
            ? {
                backfillStatus: "pending",
                backfillCursor: FieldValue.delete(),
                backfillError: FieldValue.delete(),
                backfillErrorAt: FieldValue.delete(),
                backfillErrorCount: FieldValue.delete(),
                backfillResumeAt: FieldValue.delete(),
                backfillEnqueuedAt: FieldValue.delete(),
                cleanupEnqueuedAt: FieldValue.delete(),
                videoCount: 0,
              }
            : {}),
        },
        { merge: true },
      ),
    );
  }
  for (const sub of diff.kept) {
    writer.add((b) =>
      b.set(
        subsRef.doc(sub.channelId),
        { channelTitle: sub.title, thumbnailUrl: sub.thumbnailUrl, position: position.get(sub.channelId) ?? 0 },
        { merge: true },
      ),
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
  // 誰も登録しなくなったチャンネルの削除は、動画が多いと時間がかかるためタスクキューで行う（cleanup.ts）
  return diff;
}
