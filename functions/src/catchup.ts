import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import type { VideoKind } from "./backfill.js";
import { isRetryable, QuotaExceededError } from "./errors.js";
import {
  BACKFILL_DAILY_UNITS,
  exhaustBackfillUnits,
  nextQuotaReset,
  releaseBackfillUnits,
  reserveBackfillUnits,
} from "./quota.js";
import { livePlaylistId, shortsPlaylistId, uploadsPlaylistId, type UploadVideo, type UploadsPage } from "./youtube.js";

/**
 * 取りこぼし補完のタスク。RSS の 15 本がすべて新しかったチャンネルで、
 * before（RSS の一番古い動画の公開日時）より古い未保存の動画を API で補う。
 */
export interface CatchupTask {
  channelId: string;
  action: "catchup";
  before: string;
}

export interface CatchupDeps {
  db: Firestore;
  fetchPage: (playlistId: string, pageToken: string | undefined) => Promise<UploadsPage>;
  enqueue: (task: CatchupTask, scheduleTime?: Date) => Promise<void>;
  now?: () => Date;
  /** 1 回の補完で読む最大ページ数（1 ページ 50 本、1 ユニット）。 */
  maxPages?: number;
  dailyLimit?: number;
}

export type CatchupOutcome = "skipped" | "waiting_quota" | "done";

export const MAX_CATCHUP_PAGES = 20;

/**
 * アップロード動画の再生リストを新しい順に読み、before より古い保存済みの動画に出会うまでの未保存の動画を保存する。
 * 続けてショート・ライブ配信の再生リストを同じ範囲まで読み、保存した動画の種類を付け直す。
 * 過去動画の取り込みが終わっていないチャンネルは何もしない（取り込みで入る）。
 * 何も保存しないうちに上限に達したら上限が戻る時刻に、一時的な失敗なら Cloud Tasks の再試行でやり直す。
 * 途中まで保存したあとの失敗は、ログに残してそこで終える。
 */
export async function runCatchupStep(deps: CatchupDeps, task: CatchupTask): Promise<CatchupOutcome> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const dailyLimit = deps.dailyLimit ?? BACKFILL_DAILY_UNITS;
  const ref = db.collection("channels").doc(task.channelId);
  const before = new Date(task.before);
  const snap = await ref.get();
  if (!snap.exists || (snap.get("subscriberCount") ?? 0) <= 0 || snap.get("backfillStatus") !== "done") {
    return "skipped";
  }
  const uploadsId = String(snap.get("uploadsPlaylistId") ?? uploadsPlaylistId(task.channelId));

  const granted = await reserveBackfillUnits(db, now, deps.maxPages ?? MAX_CATCHUP_PAGES, dailyLimit);
  if (granted === 0) {
    await deps.enqueue(task, nextQuotaReset(now));
    return "waiting_quota";
  }
  let used = 0;
  // 上限に達したら今日の残りを使い切ったことにするので、確保した分は戻さない
  let quotaHit = false;
  const release = () => (quotaHit ? Promise.resolve() : releaseBackfillUnits(db, now, granted - used));
  const added = new Map<string, UploadVideo>();

  const fetchPage = async (playlistId: string, pageToken: string | undefined): Promise<UploadsPage | null> => {
    if (used >= granted) return null;
    try {
      const page = await deps.fetchPage(playlistId, pageToken);
      used += 1;
      return page;
    } catch (error) {
      if (error instanceof QuotaExceededError) {
        quotaHit = true;
        await exhaustBackfillUnits(db, now, dailyLimit);
      }
      if (added.size === 0) {
        if (error instanceof QuotaExceededError) {
          await deps.enqueue(task, nextQuotaReset(now));
          throw new StopCatchup("waiting_quota");
        }
        if (isRetryable(error)) throw error;
      }
      console.error(`catch-up stopped for ${task.channelId}`, error);
      throw new StopCatchup("done");
    }
  };

  try {
    // 1. アップロード動画: 保存済みの古い動画に出会うまで
    let token: string | undefined;
    let reached = false;
    while (!reached) {
      const page = await fetchPage(uploadsId, token);
      if (!page) {
        console.warn(`catch-up for ${task.channelId} gave up after ${used} pages`);
        break;
      }
      const older = page.videos.filter((v) => v.publishedAt < before);
      const snaps = older.length ? await db.getAll(...older.map((v) => db.collection("videos").doc(v.videoId))) : [];
      const exists = new Set(snaps.filter((s) => s.exists).map((s) => s.id));
      // 新しい順に並んでいるので、最初の保存済みの動画より新しい分だけを補う
      const boundary = older.findIndex((v) => exists.has(v.videoId));
      const missing = boundary === -1 ? older : older.slice(0, boundary);
      if (missing.length > 0) {
        const batch = db.batch();
        for (const v of missing) {
          batch.set(db.collection("videos").doc(v.videoId), {
            channelId: task.channelId,
            title: v.title,
            thumbnailUrl: v.thumbnailUrl,
            publishedAt: Timestamp.fromDate(v.publishedAt),
            kind: "video",
          });
          added.set(v.videoId, v);
        }
        batch.update(ref, { videoCount: FieldValue.increment(missing.length) });
        await batch.commit();
      }
      reached = exists.size > 0 || page.notFound === true || !page.nextPageToken;
      token = page.nextPageToken;
    }

    // 2. ショート・ライブ配信: 保存した動画の一番古いものまで読み、種類を付け直す
    if (added.size > 0) {
      const oldest = Math.min(...[...added.values()].map((v) => v.publishedAt.getTime()));
      const stages: Array<{ kind: VideoKind; playlistId: string }> = [
        { kind: "short", playlistId: shortsPlaylistId(uploadsId) },
        { kind: "live", playlistId: livePlaylistId(uploadsId) },
      ];
      for (const stage of stages) {
        let pageToken: string | undefined;
        for (;;) {
          const page = await fetchPage(stage.playlistId, pageToken);
          if (!page) break;
          const hits = page.videos.filter((v) => added.has(v.videoId));
          if (hits.length > 0) {
            const batch = db.batch();
            for (const v of hits) batch.update(db.collection("videos").doc(v.videoId), { kind: stage.kind });
            await batch.commit();
          }
          const last = page.videos.at(-1);
          if (page.notFound || !page.nextPageToken || !last || last.publishedAt.getTime() < oldest) break;
          pageToken = page.nextPageToken;
        }
      }
    }
  } catch (error) {
    await release();
    if (error instanceof StopCatchup) return error.outcome;
    throw error;
  }
  await release();
  if (added.size > 0) console.info(`catch-up for ${task.channelId}: added ${added.size} videos`);
  return "done";
}

class StopCatchup extends Error {
  constructor(readonly outcome: CatchupOutcome) {
    super(outcome);
  }
}
