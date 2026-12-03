import { Timestamp, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { REENQUEUE_INTERVAL_MS } from "./backfill.js";

/** 誰も登録していないチャンネルの削除タスク。過去動画の取り込みと同じキューで動く。 */
export interface CleanupTask {
  channelId: string;
  action: "delete";
}

export interface CleanupDeps {
  db: Firestore;
  enqueue: (task: CleanupTask, scheduleTime?: Date) => Promise<void>;
  now?: () => Date;
  /** 1 回のタスクで削除する最大本数。 */
  maxDeletes?: number;
}

export type CleanupOutcome = "skipped" | "continued" | "waiting" | "deleted";

export const MAX_DELETES_PER_TASK = 2000;
const BATCH_SIZE = 400;

function isOrphan(snap: DocumentSnapshot): boolean {
  return !snap.exists || (snap.get("subscriberCount") ?? 0) <= 0;
}

/**
 * 誰も登録していないチャンネルの動画を最大 maxDeletes 本削除し、残っていれば続きのタスクを登録する。
 * 動画がなくなったらチャンネル自体も削除する。途中で誰かが登録し直したら、そこで止める。
 */
export async function runCleanupStep(deps: CleanupDeps, channelId: string): Promise<CleanupOutcome> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const ref = db.collection("channels").doc(channelId);
  const task: CleanupTask = { channelId, action: "delete" };

  const snap = await ref.get();
  if (!isOrphan(snap)) return "skipped";

  // 取り込みのタスクが動いている間は、それが終わるのを待つ（終わったあとに動画が書き込まれないように）
  const lease = snap.get("backfillLeaseUntil") as Timestamp | undefined;
  if (lease && lease.toMillis() > now.getTime()) {
    await deps.enqueue(task, new Date(lease.toMillis() + 5_000));
    return "waiting";
  }

  const maxDeletes = deps.maxDeletes ?? MAX_DELETES_PER_TASK;
  let deleted = 0;
  while (deleted < maxDeletes) {
    if (deleted > 0 && !isOrphan(await ref.get())) return "skipped";
    const videos = await db
      .collection("videos")
      .where("channelId", "==", channelId)
      .select()
      .limit(Math.min(BATCH_SIZE, maxDeletes - deleted))
      .get();
    if (videos.empty) break;
    const batch = db.batch();
    for (const video of videos.docs) batch.delete(video.ref);
    await batch.commit();
    deleted += videos.size;
  }

  if (deleted >= maxDeletes) {
    await deps.enqueue(task);
    return "continued";
  }

  return db.runTransaction(async (tx) => {
    const latest = await tx.get(ref);
    if (!isOrphan(latest)) return "skipped" as const;
    if (latest.exists) tx.delete(ref);
    return "deleted" as const;
  });
}

/** 誰も登録していないチャンネルに削除タスクを登録する。15 分以内に登録したチャンネルは飛ばす。 */
export async function enqueueOrphanCleanups(
  db: Firestore,
  enqueue: (task: CleanupTask) => Promise<void>,
  now: Date = new Date(),
): Promise<number> {
  const orphans = await db.collection("channels").where("subscriberCount", "<=", 0).select("cleanupEnqueuedAt").get();
  const due = orphans.docs.filter((d) => {
    const at = d.get("cleanupEnqueuedAt") as Timestamp | undefined;
    return !at || now.getTime() - at.toMillis() >= REENQUEUE_INTERVAL_MS;
  });
  await Promise.all(due.map((d) => enqueue({ channelId: d.id, action: "delete" })));
  const batch = db.batch();
  for (const d of due) batch.update(d.ref, { cleanupEnqueuedAt: Timestamp.fromDate(now) });
  if (due.length > 0) await batch.commit();
  return due.length;
}
