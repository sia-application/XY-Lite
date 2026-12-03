import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getFunctions } from "firebase-admin/functions";
import { setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest, type CallableRequest } from "firebase-functions/v2/https";
import { onTaskDispatched } from "firebase-functions/v2/tasks";
import { markBackfillError, runBackfillStep, type BackfillTask } from "./backfill.js";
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
import { handleHealth } from "./health.js";
import { completeLink, startLink, syncForUser, type LinkDeps } from "./link.js";
import { revokeToken } from "./oauth.js";
import { fetchUploadsPage } from "./youtube.js";

// すべての処理を東京リージョンで動かし、想定外の大量アクセスで費用が膨らまないよう上限を設ける。
setGlobalOptions({ region: "asia-northeast1", maxInstances: 5 });

initializeApp();
const db = getFirestore();

const BACKFILL_QUEUE = "locations/asia-northeast1/functions/backfillChannel";
const BACKFILL_MAX_ATTEMPTS = 5;

/** 過去動画の取り込みタスクを登録する。scheduleTime を指定するとその時刻まで待ってから動く。 */
function enqueueBackfill(task: BackfillTask, scheduleTime?: Date): Promise<void> {
  return getFunctions()
    .taskQueue<BackfillTask>(BACKFILL_QUEUE)
    .enqueue(task, scheduleTime ? { scheduleTime } : {});
}

/** タスクの中身が正しい形か確かめる（キューにはサーバーしか登録できないが、念のため）。 */
export function parseBackfillTask(data: unknown): BackfillTask | null {
  if (typeof data !== "object" || data === null) return null;
  const { channelId, cursor } = data as Record<string, unknown>;
  if (typeof channelId !== "string" || !/^[\w-]{1,64}$/.test(channelId)) return null;
  if (cursor !== null && typeof cursor !== "string") return null;
  return { channelId, cursor };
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
    enqueueBackfill: (task) => enqueueBackfill(task),
  };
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
      },
      uid,
    );
  } catch (error) {
    throw toHttpsError(error);
  }
});

export const backfillChannel = onTaskDispatched(
  {
    secrets: [youtubeApiKey],
    retryConfig: { maxAttempts: BACKFILL_MAX_ATTEMPTS, minBackoffSeconds: 60 },
    rateLimits: { maxConcurrentDispatches: 3, maxDispatchesPerSecond: 1 },
    timeoutSeconds: 300,
    memory: "512MiB",
  },
  async (request) => {
    const task = parseBackfillTask(request.data);
    if (!task) {
      console.error("invalid backfill task", request.data);
      return;
    }
    const apiKey = youtubeApiKey.value();
    try {
      await runBackfillStep(
        { db, fetchPage: (playlistId, pageToken) => fetchUploadsPage(apiKey, playlistId, pageToken), enqueue: enqueueBackfill },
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
