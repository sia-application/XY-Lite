import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { decrypt, encrypt } from "./crypto.js";
import { RelinkRequiredError } from "./errors.js";
import {
  buildAuthUrl,
  exchangeCode,
  newState,
  refreshAccessToken,
  STATE_TTL_MS,
  uidFromState,
  type OAuthClient,
  type StoredState,
} from "./oauth.js";
import { applySubscriptions } from "./sync.js";
import { enqueueChannelMaintenance, type ChannelTask } from "./tasks.js";
import { listSubscriptions } from "./youtube.js";

export interface LinkDeps {
  db: Firestore;
  client: OAuthClient;
  encryptionKey: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** チャンネルのタスク（過去動画の取り込み・削除）を登録する。省略すると登録しない。 */
  enqueueTask?: (task: ChannelTask) => Promise<void>;
}

/** 連携画面へ戻すときに付ける結果。画面側でメッセージに変換する。 */
export type LinkResult = "ok" | "sync_failed" | "cancelled" | "invalid" | "failed";

/** YouTube 連携を始める。state を保存し、Google の認可画面の URL を返す。 */
export async function startLink(
  deps: { db: Firestore; client: Pick<OAuthClient, "clientId" | "redirectUri">; now?: () => number },
  uid: string,
  email?: string,
): Promise<string> {
  const now = deps.now?.() ?? Date.now();
  const state = newState();
  const stored: StoredState = { uid, expiresAt: now + STATE_TTL_MS };
  await deps.db.collection("oauthStates").doc(state).set(stored);
  return buildAuthUrl(deps.client, state, email);
}

/** state を 1 回だけ使えるように、読み出すと同時に削除する。 */
async function consumeState(db: Firestore, state: string, now: number): Promise<string | null> {
  const ref = db.collection("oauthStates").doc(state);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    return uidFromState(snap.data() as StoredState, now);
  });
}

/** 利用者の登録チャンネルを YouTube から取り込み直す。 */
async function syncWithAccessToken(deps: LinkDeps, uid: string, accessToken: string): Promise<number> {
  const subs = await listSubscriptions(accessToken, deps.fetchImpl);
  await applySubscriptions(deps.db, uid, subs);
  if (deps.enqueueTask) {
    // 登録に失敗しても同期自体は成功扱いにする。チャンネルは「取り込み待ち」「削除待ち」のまま残り、次の更新で登録し直す。
    await enqueueChannelMaintenance(deps.db, deps.enqueueTask).catch((error: unknown) => {
      console.error("failed to enqueue channel tasks", error);
    });
  }
  return subs.length;
}

/** Google の認可画面から戻ってきたときの処理。戻り先に付ける結果を返す。 */
export async function completeLink(
  deps: LinkDeps,
  query: { code?: string; state?: string; error?: string },
): Promise<LinkResult> {
  const now = deps.now?.() ?? Date.now();
  if (!query.state) return "invalid";
  const uid = await consumeState(deps.db, query.state, now);
  if (!uid) return "invalid";
  if (query.error) return "cancelled";
  if (!query.code) return "invalid";

  let accessToken: string;
  try {
    const tokens = await exchangeCode(deps.client, query.code, deps.fetchImpl);
    accessToken = tokens.accessToken;
    await deps.db.collection("tokens").doc(uid).set({
      encryptedRefreshToken: encrypt(tokens.refreshToken, deps.encryptionKey),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await deps.db.collection("users").doc(uid).set({ youtubeLinked: true }, { merge: true });
  } catch (error) {
    console.error("YouTube link failed", error);
    return "failed";
  }

  try {
    await syncWithAccessToken(deps, uid, accessToken);
    return "ok";
  } catch (error) {
    console.error("initial subscription sync failed", error);
    return "sync_failed";
  }
}

/** 保存済みのトークンで登録チャンネルを同期する。権限が失効していれば連携状態を解除して再連携を求める。 */
export async function syncForUser(deps: LinkDeps, uid: string): Promise<number> {
  const tokenSnap = await deps.db.collection("tokens").doc(uid).get();
  const encrypted = tokenSnap.get("encryptedRefreshToken");
  try {
    if (typeof encrypted !== "string") throw new RelinkRequiredError();
    const accessToken = await refreshAccessToken(deps.client, decrypt(encrypted, deps.encryptionKey), deps.fetchImpl);
    return await syncWithAccessToken(deps, uid, accessToken);
  } catch (error) {
    if (error instanceof RelinkRequiredError) {
      await deps.db.collection("users").doc(uid).set({ youtubeLinked: false }, { merge: true });
    }
    throw error;
  }
}
