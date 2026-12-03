import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getFunctions } from "firebase-admin/functions";
import { setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onTaskDispatched } from "firebase-functions/v2/tasks";
import { markBackfillError, retryFailedBackfills, runBackfillStep } from "./backfill.js";
import { runCatchupStep } from "./catchup.js";
import { runCleanupStep } from "./cleanup.js";
import {
  appBaseUrl,
  googleClientId,
  googleClientSecret,
  redirectUri,
  tokenEncryptionKey,
  youtubeApiKey,
} from "./config.js";
import { decrypt } from "./crypto.js";
import { deleteUserData } from "./deleteUser.js";
import { QuotaExceededError, RelinkRequiredError } from "./errors.js";
import { FavoriteNotAllowedError, parseFavoriteRequest, setFavorite } from "./favorites.js";
import { handleHealth } from "./health.js";
import { completeLink, startLink, syncForUser, type LinkDeps } from "./link.js";
import { refreshAllChannels, refreshForUser, type NewVideosDeps } from "./newVideos.js";
import { revokeToken } from "./oauth.js";
import { fetchFeed } from "./rss.js";
import {
  enqueueChannelMaintenance,
  isCatchupTask,
  isCleanupTask,
  parseChannelTask,
  type ChannelTask,
} from "./tasks.js";
import { parseVideoIds, removeUnavailableVideos } from "./videoCheck.js";
import { fetchUploadsPage, listAvailableVideoIds, MAX_IDS_PER_VIDEOS_CALL, VIDEO_ID_PATTERN } from "./youtube.js";

// すべての処理を東京リージョンで動かし、想定外の大量アクセスで費用が膨らまないよう上限を設ける。
setGlobalOptions({ region: "asia-northeast1", maxInstances: 5 });

initializeApp();
const db = getFirestore();

const BACKFILL_QUEUE = "locations/asia-northeast1/functions/backfillChannel";
const BACKFILL_MAX_ATTEMPTS = 5;

/** チャンネルのタスク（過去動画の取り込み・削除）を登録する。scheduleTime を指定するとその時刻まで待ってから動く。 */
function enqueueChannelTask(task: ChannelTask, scheduleTime?: Date): Promise<void> {
  return getFunctions()
    .taskQueue<ChannelTask>(BACKFILL_QUEUE)
    .enqueue(task, scheduleTime ? { scheduleTime } : {});
}

function linkDeps(): LinkDeps {
  return {
    db,
    client: {
      clientId: googleClientId.value(),
      clientSecret: googleClientSecret.value(),
      redirectUri: redirectUri(),
    },
    encryptionKey: tokenEncryptionKey.value(),
    enqueueTask: (task) => enqueueChannelTask(task),
  };
}

function newVideosDeps(): NewVideosDeps {
  return { db, fetchFeed: (url) => fetchFeed(url), enqueueCatchup: (task) => enqueueChannelTask(task) };
}

function requireUid(request: CallableRequest): string {
  if (!request.auth) throw new HttpsError("unauthenticated", "ログインが必要です");
  return request.auth.uid;
}

/** 内部のエラーを、画面側で扱える種類に変換する。 */
export function toHttpsError(error: unknown): HttpsError {
  if (error instanceof HttpsError) return error;
  if (error instanceof RelinkRequiredError) return new HttpsError("failed-precondition", "relink_required");
  if (error instanceof QuotaExceededError) return new HttpsError("resource-exhausted", "quota_exceeded");
  console.error(error);
  return new HttpsError("unavailable", "temporarily_unavailable");
}

export const health = onRequest((req, res) => {
  const result = handleHealth(req.method);
  if (result.headers) res.set(result.headers);
  res.status(result.status).json(result.body);
});

export const startYoutubeLink = onCall(async (request) => {
  const uid = requireUid(request);
  const url = await startLink(
    { db, client: { clientId: googleClientId.value(), redirectUri: redirectUri() } },
    uid,
    request.auth?.token.email,
  );
  await db
    .collection("users")
    .doc(uid)
    .set({ email: request.auth?.token.email ?? null, displayName: request.auth?.token.name ?? null }, { merge: true });
  return { url };
});

// 登録解除で動画の多いチャンネルを削除することがあるため、同期と削除は時間の上限を長めにする。
export const oauthCallback = onRequest({ secrets: [googleClientSecret, tokenEncryptionKey], timeoutSeconds: 300 }, async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).set("Allow", "GET").send("Method Not Allowed");
    return;
  }
  const pick = (key: string) => (typeof req.query[key] === "string" ? (req.query[key] as string) : undefined);
  const result = await completeLink(linkDeps(), { code: pick("code"), state: pick("state"), error: pick("error") }).catch(
    (error: unknown) => {
      console.error("oauth callback failed", error);
      return "failed" as const;
    },
  );
  res.redirect(302, `${appBaseUrl.value()}/?link=${result}`);
});

export const syncSubscriptions = onCall({ secrets: [googleClientSecret, tokenEncryptionKey], timeoutSeconds: 300 }, async (request) => {
  const uid = requireUid(request);
  try {
    return { count: await syncForUser(linkDeps(), uid) };
  } catch (error) {
    throw toHttpsError(error);
  }
});

export const deleteMyData = onCall({ secrets: [tokenEncryptionKey], timeoutSeconds: 300 }, async (request) => {
  const uid = requireUid(request);
  try {
    const key = tokenEncryptionKey.value();
    return await deleteUserData(
      {
        db,
        revoke: (token) => revokeToken(token),
        decrypt: (payload) => decrypt(payload, key),
        deleteAuthUser: (id) => getAuth().deleteUser(id),
        enqueueCleanup: (task) => enqueueChannelTask(task),
      },
      uid,
    );
  } catch (error) {
    throw toHttpsError(error);
  }
});

/** 画面に表示した動画が今も YouTube で見られるか確かめ、見られない動画を削除する（FR2.3）。 */
export const checkVideos = onCall({ secrets: [youtubeApiKey] }, async (request) => {
  requireUid(request);
  const videoIds = parseVideoIds(request.data, VIDEO_ID_PATTERN, MAX_IDS_PER_VIDEOS_CALL);
  if (!videoIds) throw new HttpsError("invalid-argument", "invalid_video_ids");
  const apiKey = youtubeApiKey.value();
  try {
    return { removed: await removeUnavailableVideos(db, videoIds, (ids) => listAvailableVideoIds(apiKey, ids)) };
  } catch (error) {
    throw toHttpsError(error);
  }
});

/** 動画をお気に入りに追加する・外す（FR2.6）。登録しているチャンネルの動画だけを追加できる。 */
export const setFavoriteVideo = onCall(async (request) => {
  const uid = requireUid(request);
  const parsed = parseFavoriteRequest(request.data);
  if (!parsed) throw new HttpsError("invalid-argument", "invalid_favorite");
  try {
    await setFavorite(db, uid, parsed.videoId, parsed.favorite);
    return { favorite: parsed.favorite };
  } catch (error) {
    if (error instanceof FavoriteNotAllowedError) throw new HttpsError("failed-precondition", error.message);
    throw toHttpsError(error);
  }
});

/**
 * 自分の登録チャンネルの新着を RSS で確かめて保存する（FR5）。アプリを開いたとき（force: false）と「更新」（force: true）で呼ぶ。
 * アプリを開いたときは、30 分以内に確かめていれば何もしない。
 */
export const refreshFeed = onCall({ timeoutSeconds: 300 }, async (request) => {
  const uid = requireUid(request);
  const force = (request.data as { force?: unknown } | null)?.force === true;
  try {
    const { added, checked, failed } = await refreshForUser(newVideosDeps(), uid, { force });
    return { added, checked, failed };
  } catch (error) {
    throw toHttpsError(error);
  }
});

/** 定期実行で新着の確認に使う時間（残りは次の回）。関数の時間の上限 9 分より短くする。 */
const SCHEDULED_REFRESH_BUDGET_MS = 7 * 60 * 1000;

/**
 * 3 時間ごと（東京時間の 0・3・6…時）の定期実行。失敗したチャンネルのやり直し、取り込み待ち・削除待ちのタスクの登録、
 * 誰かが登録している全チャンネルの新着の確認を行う。
 */
export const refreshChannels = onSchedule(
  // 東京時間の 0・3・6・9・12・15・18・21 時ちょうど（"every 3 hours" だと前回の実行から 3 時間おきになり、時刻がずれる）
  { schedule: "0 */3 * * *", timeZone: "Asia/Tokyo", timeoutSeconds: 540, retryCount: 0 },
  async () => {
    const deadline = new Date(Date.now() + SCHEDULED_REFRESH_BUDGET_MS);
    try {
      const retried = await retryFailedBackfills(db);
      const tasks = await enqueueChannelMaintenance(db, enqueueChannelTask);
      console.info(`maintenance: retried ${retried}, backfills ${tasks.backfills}, cleanups ${tasks.cleanups}`);
    } catch (error) {
      console.error("channel maintenance failed", error);
    }
    const summary = await refreshAllChannels(newVideosDeps(), { deadline });
    console.info(
      `new videos: checked ${summary.checked}, skipped ${summary.skipped}, failed ${summary.failed}, added ${summary.added}`,
    );
  },
);

/** チャンネルのタスクキュー。過去動画の取り込み、誰も登録しなくなったチャンネルの削除、新着の取りこぼし補完を少しずつ進める。 */
export const backfillChannel = onTaskDispatched(
  {
    secrets: [youtubeApiKey],
    retryConfig: { maxAttempts: BACKFILL_MAX_ATTEMPTS, minBackoffSeconds: 60 },
    rateLimits: { maxConcurrentDispatches: 3, maxDispatchesPerSecond: 1 },
    timeoutSeconds: 300,
    memory: "512MiB",
  },
  async (request) => {
    const task = parseChannelTask(request.data);
    if (!task) {
      console.error("invalid channel task", request.data);
      return;
    }
    if (isCleanupTask(task)) {
      await runCleanupStep({ db, enqueue: enqueueChannelTask }, task.channelId);
      return;
    }
    const apiKey = youtubeApiKey.value();
    const fetchPage = (playlistId: string, pageToken: string | undefined) => fetchUploadsPage(apiKey, playlistId, pageToken);
    if (isCatchupTask(task)) {
      try {
        await runCatchupStep({ db, fetchPage, enqueue: enqueueChannelTask }, task);
      } catch (error) {
        // 補完をあきらめても、次に RSS の 15 本がすべて新しくなったときにまた補完する
        if (request.retryCount + 1 >= BACKFILL_MAX_ATTEMPTS) {
          console.error(`catch-up gave up for ${task.channelId}`, error);
          return;
        }
        throw error;
      }
      return;
    }
    try {
      await runBackfillStep(
        { db, fetchPage, enqueue: enqueueChannelTask },
        task,
      );
    } catch (error) {
      if (request.retryCount + 1 >= BACKFILL_MAX_ATTEMPTS) {
        console.error(`backfill gave up for ${task.channelId}`, error);
        await markBackfillError(db, task.channelId, error instanceof Error ? error.message : String(error));
        return;
      }
      throw error;
    }
  },
);
