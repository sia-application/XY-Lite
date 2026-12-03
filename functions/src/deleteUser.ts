import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { ChunkedWriter, deleteOrphanChannels } from "./sync.js";

export interface DeleteUserDeps {
  db: Firestore;
  /** 保存されたリフレッシュトークン（復号済み）を Google 側で取り消す。 */
  revoke: (refreshToken: string) => Promise<boolean>;
  /** 暗号化されたトークンを復号する。 */
  decrypt: (payload: string) => string;
  /** Firebase Authentication のアカウントを削除する。 */
  deleteAuthUser: (uid: string) => Promise<void>;
}

/** 利用者のトークン・登録チャンネル・プロフィール・ログインアカウントを削除する（FR6）。 */
export async function deleteUserData(deps: DeleteUserDeps, uid: string): Promise<{ revoked: boolean; deletedChannels: number }> {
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
  const channelIds = subs.docs.map((d) => d.id);
  const writer = new ChunkedWriter(db);
  for (const sub of subs.docs) {
    writer.add((b) => b.delete(sub.ref));
    writer.add((b) =>
      b.set(db.collection("channels").doc(sub.id), { subscriberCount: FieldValue.increment(-1) }, { merge: true }),
    );
  }
  writer.add((b) => b.delete(tokenRef));
  writer.add((b) => b.delete(userRef));
  await writer.flush();

  const deletedChannels = await deleteOrphanChannels(db, channelIds);
  await deps.deleteAuthUser(uid);
  return { revoked, deletedChannels };
}
