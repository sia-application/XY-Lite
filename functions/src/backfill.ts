import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { isRetryable, QuotaExceededError } from "./errors.js";
import {
  BACKFILL_DAILY_UNITS,
  exhaustBackfillUnits,
  nextQuotaReset,
  releaseBackfillUnits,
  reserveBackfillUnits,
} from "./quota.js";
import { uploadsPlaylistId, type UploadsPage } from "./youtube.js";

/** 取り込みタスクの中身。cursor は「このタスクが続きを始める位置」（最初は null）。 */
export interface BackfillTask {
  channelId: string;
  cursor: string | null;
}

export interface BackfillDeps {
  db: Firestore;
  fetchPage: (playlistId: string, pageToken: string | undefined) => Promise<UploadsPage>;
  enqueue: (task: BackfillTask, scheduleTime?: Date) => Promise<void>;
  now?: () => Date;
  /** 1 回のタスクで取り込む最大ページ数（1 ページ 50 本）。 */
  maxPages?: number;
  dailyLimit?: number;
}

export type BackfillStatus = "pending" | "running" | "waiting_quota" | "done" | "error";
export type BackfillOutcome = "skipped" | "continued" | "done" | "waiting_quota" | "error";

const ACTIVE: ReadonlySet<string> = new Set(["pending", "running", "waiting_quota"]);
const LEASE_MS = 10 * 60 * 1000;
export const MAX_PAGES_PER_TASK = 20;

function channelRef(db: Firestore, channelId: string) {
  return db.collection("channels").doc(channelId);
}

/**
 * このタスクが取り込みを進めてよいか確かめ、よければ「取り込み中」にして 10 分間の占有をつける。
 * 古いタスク（続きの位置が違う）、削除されたチャンネルは null。別のタスクが占有中なら、その期限を返す。
 */
async function claim(
  db: Firestore,
  task: BackfillTask,
  now: Date,
): Promise<{ playlistId: string } | { leasedUntil: Date } | null> {
  const ref = channelRef(db, task.channelId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || (snap.get("subscriberCount") ?? 0) <= 0) return null;
    if (!ACTIVE.has(snap.get("backfillStatus"))) return null;
    if ((snap.get("backfillCursor") ?? null) !== task.cursor) return null;
    const lease = snap.get("backfillLeaseUntil") as Timestamp | undefined;
    if (lease && lease.toMillis() > now.getTime()) return { leasedUntil: lease.toDate() };
    tx.update(ref, {
      backfillStatus: "running",
      backfillLeaseUntil: Timestamp.fromMillis(now.getTime() + LEASE_MS),
      backfillResumeAt: FieldValue.delete(),
    });
    return { playlistId: String(snap.get("uploadsPlaylistId") ?? uploadsPlaylistId(task.channelId)) };
  });
}

async function stillSubscribed(db: Firestore, channelId: string): Promise<boolean> {
  const snap = await channelRef(db, channelId).get();
  return snap.exists && (snap.get("subscriberCount") ?? 0) > 0;
}

/** 失敗として記録する（再試行しても直らないとき）。 */
export async function markBackfillError(db: Firestore, channelId: string, message: string): Promise<void> {
  const ref = channelRef(db, channelId);
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) return;
    tx.update(ref, {
      backfillStatus: "error",
      backfillError: message.slice(0, 200),
      backfillLeaseUntil: FieldValue.delete(),
    });
  });
}

/**
 * 1 チャンネルの過去動画の取り込みを、最大 maxPages ページ進める。
 * 続きがあれば次のタスクを、上限に達したら翌日の再開タスクを登録する。
 * 進み具合が何もないまま一時的な失敗が起きたときだけ例外を投げ、Cloud Tasks に再試行させる。
 */
export async function runBackfillStep(deps: BackfillDeps, task: BackfillTask): Promise<BackfillOutcome> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const ref = channelRef(db, task.channelId);
  const claimed = await claim(db, task, now);
  if (!claimed) return "skipped";
  if ("leasedUntil" in claimed) {
    // 登録し直されたチャンネルなどで、古いタスクがまだ動いている。終わってからもう一度試す
    await deps.enqueue(task, new Date(claimed.leasedUntil.getTime() + 5_000));
    return "skipped";
  }

  const waitForQuota = async (cursor: string | null): Promise<BackfillOutcome> => {
    const resumeAt = nextQuotaReset(now);
    await ref.update({
      backfillStatus: "waiting_quota",
      backfillResumeAt: Timestamp.fromDate(resumeAt),
      backfillLeaseUntil: FieldValue.delete(),
    });
    await deps.enqueue({ channelId: task.channelId, cursor }, resumeAt);
    return "waiting_quota";
  };

  const granted = await reserveBackfillUnits(
    db,
    now,
    deps.maxPages ?? MAX_PAGES_PER_TASK,
    deps.dailyLimit ?? BACKFILL_DAILY_UNITS,
  );
  if (granted === 0) return waitForQuota(task.cursor);

  let cursor = task.cursor;
  let used = 0;
  const release = () => releaseBackfillUnits(db, now, granted - used);

  while (used < granted) {
    if (used > 0 && !(await stillSubscribed(db, task.channelId))) {
      await release();
      return "skipped";
    }

    let page: UploadsPage;
    try {
      page = await deps.fetchPage(claimed.playlistId, cursor ?? undefined);
    } catch (error) {
      if (error instanceof QuotaExceededError) {
        await exhaustBackfillUnits(db, now, deps.dailyLimit ?? BACKFILL_DAILY_UNITS);
        return waitForQuota(cursor);
      }
      await release();
      if (!isRetryable(error)) {
        console.error(`backfill failed for ${task.channelId}`, error);
        await markBackfillError(db, task.channelId, error instanceof Error ? error.message : String(error));
        return "error";
      }
      await ref.update({ backfillLeaseUntil: FieldValue.delete() });
      if (cursor === task.cursor) throw error;
      // 途中まで進んでいるので、このタスクを再試行させず、進んだ位置からの続きを登録する。
      console.warn(`backfill interrupted for ${task.channelId}; continuing later`, error);
      await deps.enqueue({ channelId: task.channelId, cursor });
      return "continued";
    }
    used += 1;

    const finished = page.notFound === true || !page.nextPageToken;
    const batch = db.batch();
    for (const video of page.videos) {
      batch.set(db.collection("videos").doc(video.videoId), {
        channelId: task.channelId,
        title: video.title,
        thumbnailUrl: video.thumbnailUrl,
        publishedAt: Timestamp.fromDate(video.publishedAt),
      });
    }
    batch.update(ref, {
      videoCount: FieldValue.increment(page.videos.length),
      ...(finished
        ? {
            backfillStatus: "done",
            backfillCursor: FieldValue.delete(),
            backfillLeaseUntil: FieldValue.delete(),
            backfillCompletedAt: FieldValue.serverTimestamp(),
          }
        : { backfillCursor: page.nextPageToken }),
    });
    await batch.commit();

    if (finished) {
      await release();
      return "done";
    }
    cursor = page.nextPageToken ?? null;
  }

  await ref.update({ backfillLeaseUntil: FieldValue.delete() });
  try {
    await deps.enqueue({ channelId: task.channelId, cursor });
  } catch (error) {
    console.error(`failed to enqueue the next backfill task for ${task.channelId}`, error);
    await markBackfillError(db, task.channelId, "続きのタスクを登録できませんでした");
    return "error";
  }
  return "continued";
}

/** 取り込み待ちのチャンネルすべてに、最初のタスクを登録する（重複して登録しても安全）。 */
export async function enqueuePendingBackfills(
  db: Firestore,
  enqueue: (task: BackfillTask) => Promise<void>,
): Promise<number> {
  const pending = await db.collection("channels").where("backfillStatus", "==", "pending").select().get();
  await Promise.all(pending.docs.map((d) => enqueue({ channelId: d.id, cursor: null })));
  return pending.size;
}
