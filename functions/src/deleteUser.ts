import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { enqueueOrphanCleanups, type CleanupTask } from "./cleanup.js";
import { ChunkedWriter } from "./sync.js";

export interface DeleteUserDeps {
  db: Firestore;
  /** 保存されたリフレッシュトークン（復号済み）を Google 側で取り消す。 */
  revoke: (refreshToken: string) => Promise<boolean>;
  /** 暗号化されたトークンを復号する。 */
  decrypt: (payload: string) => string;
  /** Firebase Authentication のアカウントを削除する。 */
  deleteAuthUser: (uid: string) => Promise<void>;
  /** 誰も登録しなくなったチャンネルの削除タスクを登録する。 */
  enqueueCleanup: (task: CleanupTask) => Promise<void>;
}

/** 利用者のトークン・登録チャンネル・お気に入り・プロフィール・ログインアカウントを削除する（FR6）。 */
export async function deleteUserData(
  deps: DeleteUserDeps,
  uid: string,
): Promise<{ revoked: boolean; scheduledChannelDeletions: number }> {
  const { db } = deps;
  const tokenRef = db.collection("tokens").doc(uid);
  const userRef = db.collection("users").doc(uid);

  let revoked = false;
  const tokenSnap = await tokenRef.get();
  const encrypted = tokenSnap.get("encryptedRefreshToken");
  if (typeof encrypted === "string") {
    try {
      revoked = await deps.revoke(deps.decrypt(encrypted));
    } catch (error) {
      console.warn("could not decrypt token for revoke", error);
    }
  }

  const subs = await userRef.collection("subscriptions").select().get();
  const favorites = await userRef.collection("favorites").select().get();
  const writer = new ChunkedWriter(db);
  for (const favorite of favorites.docs) writer.add((b) => b.delete(favorite.ref));
  for (const sub of subs.docs) {
    writer.add((b) => b.delete(sub.ref));
    writer.add((b) =>
      b.set(db.collection("channels").doc(sub.id), { subscriberCount: FieldValue.increment(-1) }, { merge: true }),
    );
  }
  writer.add((b) => b.delete(tokenRef));
  writer.add((b) => b.delete(userRef));
  await writer.flush();

  // 誰も登録しなくなったチャンネルと動画は、タスクキューで少しずつ削除する。登録に失敗しても次の同期で登録し直す
  const scheduledChannelDeletions = await enqueueOrphanCleanups(db, deps.enqueueCleanup).catch((error: unknown) => {
    console.error("failed to enqueue channel cleanup tasks", error);
    return 0;
  });
  await deps.deleteAuthUser(uid);
  return { revoked, scheduledChannelDeletions };
}
