import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest, type CallableRequest } from "firebase-functions/v2/https";
import { appBaseUrl, googleClientId, googleClientSecret, redirectUri, tokenEncryptionKey } from "./config.js";
import { decrypt } from "./crypto.js";
import { deleteUserData } from "./deleteUser.js";
import { QuotaExceededError, RelinkRequiredError } from "./errors.js";
import { handleHealth } from "./health.js";
import { completeLink, startLink, syncForUser, type LinkDeps } from "./link.js";
import { revokeToken } from "./oauth.js";

// すべての処理を東京リージョンで動かし、想定外の大量アクセスで費用が膨らまないよう上限を設ける。
setGlobalOptions({ region: "asia-northeast1", maxInstances: 5 });

initializeApp();
const db = getFirestore();

function linkDeps(): LinkDeps {
  return {
    db,
    client: {
      clientId: googleClientId.value(),
      clientSecret: googleClientSecret.value(),
      redirectUri: redirectUri(),
    },
    encryptionKey: tokenEncryptionKey.value(),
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

export const oauthCallback = onRequest({ secrets: [googleClientSecret, tokenEncryptionKey] }, async (req, res) => {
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

export const syncSubscriptions = onCall({ secrets: [googleClientSecret, tokenEncryptionKey] }, async (request) => {
  const uid = requireUid(request);
  try {
    return { count: await syncForUser(linkDeps(), uid) };
  } catch (error) {
    throw toHttpsError(error);
  }
});

export const deleteMyData = onCall({ secrets: [tokenEncryptionKey] }, async (request) => {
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
