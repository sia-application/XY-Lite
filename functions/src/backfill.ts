import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { isRetryable, QuotaExceededError } from "./errors.js";
import {
  BACKFILL_DAILY_UNITS,
  exhaustBackfillUnits,
  nextQuotaReset,
  releaseBackfillUnits,
  reserveBackfillUnits,
} from "./quota.js";
import { livePlaylistId, shortsPlaylistId, uploadsPlaylistId, type UploadsPage } from "./youtube.js";

/**
 * 取り込みタスクの中身。cursor は「このタスクが続きを始める位置」（最初は null）。
 * 「shorts:」「live:」で始まる cursor は、ショート・ライブ配信の再生リストを読む段階の位置（FR2.5）。
 */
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
/**
 * 取り込みの方式の版。3 から、動画ごとに種類（kind: video / short / live）を記録する（FR2.5）。
 * これより古い方式で取り込んだチャンネルは、最初から取り込み直す（resetLegacyBackfills）。
 */
export const BACKFILL_VERSION = 3;
/** 動画の種類。通常動画（アップロード動画のうちショート・ライブ配信でないもの）、ショート、ライブ配信。 */
export type VideoKind = "video" | "short" | "live";
/** ショート・ライブ配信の再生リストを読む段階の cursor の頭。 */
export const SHORTS_CURSOR_PREFIX = "shorts:";
export const LIVE_CURSOR_PREFIX = "live:";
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
      // 最初から取り込むときに、今の方式で取り込んだことを記録する
      ...(task.cursor === null ? { backfillVersion: BACKFILL_VERSION } : {}),
    });
    return { playlistId: String(snap.get("uploadsPlaylistId") ?? uploadsPlaylistId(task.channelId)) };
  });
}

async function stillSubscribed(db: Firestore, channelId: string): Promise<boolean> {
  const snap = await channelRef(db, channelId).get();
  return snap.exists && (snap.get("subscriberCount") ?? 0) > 0;
}

/** 失敗として記録する（再試行しても直らないとき）。時刻と回数は、時間をおいたやり直し（retryFailedBackfills）に使う。 */
export async function markBackfillError(
  db: Firestore,
  channelId: string,
  message: string,
  now: Date = new Date(),
): Promise<void> {
  const ref = channelRef(db, channelId);
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) return;
    tx.update(ref, {
      backfillStatus: "error",
      backfillError: message.slice(0, 200),
      backfillErrorAt: Timestamp.fromDate(now),
      backfillErrorCount: FieldValue.increment(1),
      backfillLeaseUntil: FieldValue.delete(),
    });
  });
}

/**
 * 取り込みの段階。アップロード動画をすべて読んで通常動画として保存したあと、
 * ショート、ライブ配信の再生リストを順に読み、そこにある動画の種類を保存し直す。
 */
const STAGES = [
  { kind: "video", prefix: "", playlist: (uploadsId: string) => uploadsId },
  { kind: "short", prefix: SHORTS_CURSOR_PREFIX, playlist: shortsPlaylistId },
  { kind: "live", prefix: LIVE_CURSOR_PREFIX, playlist: livePlaylistId },
] as const satisfies ReadonlyArray<{ kind: VideoKind; prefix: string; playlist: (uploadsId: string) => string }>;

/** cursor から、今の段階（何番目の再生リストか）とページトークンを決める。 */
function readPosition(cursor: string | null): { stage: number; pageToken: string | undefined } {
  for (let stage = STAGES.length - 1; stage > 0; stage -= 1) {
    const { prefix } = STAGES[stage];
    if (cursor?.startsWith(prefix)) return { stage, pageToken: cursor.slice(prefix.length) || undefined };
  }
  return { stage: 0, pageToken: cursor ?? undefined };
}

/**
 * 1 チャンネルの過去動画の取り込みを、最大 maxPages ページ進める。
 * まずアップロード動画の再生リストを全部読み（どれも通常動画として保存）、
 * 次にショート、ライブ配信の再生リストを読んで、そこにある動画の種類を保存し直す（FR2.5）。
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

    const position = readPosition(cursor);
    let page: UploadsPage;
    try {
      page = await deps.fetchPage(
        STAGES[position.stage].playlist(claimed.playlistId),
        position.pageToken,
      );
    } catch (error) {
      if (error instanceof QuotaExceededError) {
        await exhaustBackfillUnits(db, now, deps.dailyLimit ?? BACKFILL_DAILY_UNITS);
        return waitForQuota(cursor);
      }
      await release();
      if (!isRetryable(error)) {
        console.error(`backfill failed for ${task.channelId}`, error);
        await markBackfillError(db, task.channelId, error instanceof Error ? error.message : String(error), now);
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

    const stage = STAGES[position.stage];
    const lastPage = page.notFound === true || !page.nextPageToken;
    // アップロード動画が 1 本もない（再生リストがない）チャンネルには、ショートもライブ配信もない
    const finished =
      lastPage && (position.stage === STAGES.length - 1 || (position.stage === 0 && page.notFound === true));
    const nextCursor = lastPage
      ? (STAGES[position.stage + 1]?.prefix ?? null)
      : position.stage === 0
        ? (page.nextPageToken ?? null)
        : `${stage.prefix}${page.nextPageToken}`;
    const batch = db.batch();
    for (const video of page.videos) {
      batch.set(db.collection("videos").doc(video.videoId), {
        channelId: task.channelId,
        title: video.title,
        thumbnailUrl: video.thumbnailUrl,
        publishedAt: Timestamp.fromDate(video.publishedAt),
        kind: stage.kind,
      });
    }
    batch.update(ref, {
      // ショート・ライブ配信はアップロード動画の段階で数え済み
      ...(position.stage === 0 ? { videoCount: FieldValue.increment(page.videos.length) } : {}),
      ...(finished
        ? {
            backfillStatus: "done",
            backfillCursor: FieldValue.delete(),
            backfillLeaseUntil: FieldValue.delete(),
            backfillCompletedAt: FieldValue.serverTimestamp(),
            backfillErrorAt: FieldValue.delete(),
            backfillErrorCount: FieldValue.delete(),
          }
        : { backfillCursor: nextCursor }),
    });
    await batch.commit();

    if (finished) {
      await release();
      return "done";
    }
    cursor = nextCursor;
  }

  await ref.update({ backfillLeaseUntil: FieldValue.delete() });
  try {
    await deps.enqueue({ channelId: task.channelId, cursor });
  } catch (error) {
    console.error(`failed to enqueue the next backfill task for ${task.channelId}`, error);
    await markBackfillError(db, task.channelId, "続きのタスクを登録できませんでした", now);
    return "error";
  }
  return "continued";
}

/** 同じチャンネルのタスクを登録し直すまでの間隔。「更新」を何度押しても重複して登録しないため。 */
export const REENQUEUE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * 古い方式（動画の種類を記録しない）で取り込み始めたチャンネルを、取り込み待ちに戻す（FR2.5 への移行）。
 * 取り込み直すと、同じ動画が種類つきで上書きされる。動画は消さないので、一覧から消えることはない。
 * 誰も登録していないチャンネルと、別のタスクが処理中のチャンネルは飛ばす（次の同期で戻す）。
 */
export async function resetLegacyBackfills(db: Firestore, now: Date = new Date()): Promise<number> {
  const snap = await db
    .collection("channels")
    .where("backfillStatus", "in", ["running", "waiting_quota", "done", "error"])
    .select("backfillVersion", "subscriberCount", "backfillLeaseUntil")
    .get();
  const legacy = snap.docs.filter((d) => {
    if (d.get("backfillVersion") === BACKFILL_VERSION) return false;
    if ((d.get("subscriberCount") ?? 0) <= 0) return false;
    const lease = d.get("backfillLeaseUntil") as Timestamp | undefined;
    return !lease || lease.toMillis() <= now.getTime();
  });
  for (let i = 0; i < legacy.length; i += 400) {
    const batch = db.batch();
    for (const d of legacy.slice(i, i + 400)) {
      batch.update(d.ref, {
        backfillStatus: "pending",
        backfillCursor: FieldValue.delete(),
        backfillError: FieldValue.delete(),
        backfillErrorAt: FieldValue.delete(),
        backfillErrorCount: FieldValue.delete(),
        backfillResumeAt: FieldValue.delete(),
        backfillEnqueuedAt: FieldValue.delete(),
        backfillLeaseUntil: FieldValue.delete(),
        videoCount: 0,
      });
    }
    await batch.commit();
  }
  return legacy.length;
}

/** 取り込みに失敗したチャンネルを、失敗からこの時間がたったらやり直す。 */
export const BACKFILL_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;
/** この回数失敗したチャンネルはやり直さない（登録チャンネル画面に「失敗」と出たまま）。 */
export const BACKFILL_MAX_ERRORS = 3;

/**
 * 取り込みに失敗（error）したチャンネルのうち、失敗から 24 時間たち、失敗が 3 回未満のものを取り込み待ちに戻す。
 * 続きの位置（backfillCursor）は残し、失敗したところから取り込み直す。
 * 失敗の時刻を記録していない古い失敗は、すぐに戻す。戻した数を返す（3 時間ごとの定期実行で呼ぶ）。
 */
export async function retryFailedBackfills(db: Firestore, now: Date = new Date()): Promise<number> {
  const snap = await db
    .collection("channels")
    .where("backfillStatus", "==", "error")
    .select("subscriberCount", "backfillErrorAt", "backfillErrorCount")
    .get();
  const due = snap.docs.filter((d) => {
    if ((d.get("subscriberCount") ?? 0) <= 0) return false;
    if (Number(d.get("backfillErrorCount") ?? 0) >= BACKFILL_MAX_ERRORS) return false;
    const at = d.get("backfillErrorAt") as Timestamp | undefined;
    return !at || now.getTime() - at.toMillis() >= BACKFILL_RETRY_DELAY_MS;
  });
  for (let i = 0; i < due.length; i += 400) {
    const batch = db.batch();
    for (const d of due.slice(i, i + 400)) {
      batch.update(d.ref, {
        backfillStatus: "pending",
        backfillEnqueuedAt: FieldValue.delete(),
        backfillLeaseUntil: FieldValue.delete(),
      });
    }
    await batch.commit();
  }
  return due.length;
}

/**
 * 取り込み待ちのチャンネルに、タスクを登録する。古い方式で取り込んだチャンネルも取り込み待ちに戻して登録する。
 * 続きの位置が残っているチャンネル（失敗からのやり直し）は、その位置から始める。
 * 15 分以内に登録したチャンネルは飛ばす（タスクが失われていても、15 分後の同期で登録し直される）。
 */
export async function enqueuePendingBackfills(
  db: Firestore,
  enqueue: (task: BackfillTask) => Promise<void>,
  now: Date = new Date(),
): Promise<number> {
  await resetLegacyBackfills(db, now);
  const pending = await db
    .collection("channels")
    .where("backfillStatus", "==", "pending")
    .select("backfillEnqueuedAt", "backfillCursor")
    .get();
  const due = pending.docs.filter((d) => {
    const at = d.get("backfillEnqueuedAt") as Timestamp | undefined;
    return !at || now.getTime() - at.toMillis() >= REENQUEUE_INTERVAL_MS;
  });
  await Promise.all(
    due.map((d) => {
      const cursor = d.get("backfillCursor") as unknown;
      return enqueue({ channelId: d.id, cursor: typeof cursor === "string" ? cursor : null });
    }),
  );
  const batch = db.batch();
  for (const d of due) batch.update(d.ref, { backfillEnqueuedAt: Timestamp.fromDate(now) });
  if (due.length > 0) await batch.commit();
  return due.length;
}
