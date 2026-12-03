import { initializeApp } from "firebase/app";
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import {
  collection,
  connectFirestoreEmulator,
  doc,
  documentId,
  getFirestore,
  onSnapshot,
  query,
  type Timestamp,
  where,
} from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import {
  BackendError,
  chunk,
  type BackendErrorKind,
  type BackfillStatus,
  type ChannelProgress,
  type Services,
} from "./services";

const STATUSES: ReadonlySet<string> = new Set(["pending", "running", "waiting_quota", "done", "error"]);
/** Firestore の in 条件で一度に指定できる上限。 */
const IN_LIMIT = 30;


/** Firebase（本番またはエミュレーター）につながる Services を作る。 */
export function createFirebaseServices(): Services {
  const env = import.meta.env;
  const app = initializeApp({
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    appId: env.VITE_FIREBASE_APP_ID,
  });
  const auth = getAuth(app);
  const db = getFirestore(app);
  const functions = getFunctions(app, "asia-northeast1");

  if (env.VITE_USE_EMULATORS === "true") {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  }

  async function call<T>(name: string): Promise<T> {
    try {
      const result = await httpsCallable<void, T>(functions, name)();
      return result.data;
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      const message = (error as { message?: string }).message ?? "";
      const kind: BackendErrorKind =
        message === "relink_required"
          ? "relink_required"
          : message === "quota_exceeded"
            ? "quota_exceeded"
            : code === "functions/unauthenticated"
              ? "unauthenticated"
              : "unavailable";
      console.error(`${name} failed`, error);
      throw new BackendError(kind);
    }
  }

  return {
    onAuthChange: (callback) =>
      onAuthStateChanged(auth, (user) =>
        callback(user ? { uid: user.uid, email: user.email, displayName: user.displayName } : null),
      ),
    login: async () => {
      await signInWithPopup(auth, new GoogleAuthProvider());
    },
    logout: () => signOut(auth),
    watchProfile: (uid, callback, onError) =>
      onSnapshot(
        doc(db, "users", uid),
        (snap) =>
          callback({
            youtubeLinked: snap.get("youtubeLinked") === true,
            lastSyncedAt: (snap.get("lastSyncedAt") as Timestamp | undefined)?.toDate() ?? null,
          }),
        onError,
      ),
    watchSubscriptions: (uid, callback, onError) =>
      onSnapshot(
        collection(db, "users", uid, "subscriptions"),
        (snap) =>
          callback(
            snap.docs.map((d) => ({
              channelId: d.id,
              channelTitle: String(d.get("channelTitle") ?? ""),
              thumbnailUrl: String(d.get("thumbnailUrl") ?? ""),
              position: typeof d.get("position") === "number" ? (d.get("position") as number) : null,
            })),
          ),
        onError,
      ),
    watchChannels: (channelIds, callback, onError) => {
      const groups = chunk(channelIds, IN_LIMIT).map(() => new Map<string, ChannelProgress>());
      const emit = () => callback(new Map(groups.flatMap((g) => [...g])));
      const unsubscribes = chunk(channelIds, IN_LIMIT).map((ids, i) =>
        onSnapshot(
          query(collection(db, "channels"), where(documentId(), "in", ids)),
          (snap) => {
            groups[i] = new Map(
              snap.docs.map((d) => {
                const status = String(d.get("backfillStatus") ?? "pending");
                return [
                  d.id,
                  {
                    channelId: d.id,
                    status: (STATUSES.has(status) ? status : "pending") as BackfillStatus,
                    videoCount: Number(d.get("videoCount") ?? 0),
                    resumeAt: (d.get("backfillResumeAt") as Timestamp | undefined)?.toDate() ?? null,
                  },
                ];
              }),
            );
            emit();
          },
          onError,
        ),
      );
      return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
    },
    startYoutubeLink: async () => (await call<{ url: string }>("startYoutubeLink")).url,
    syncSubscriptions: async () => (await call<{ count: number }>("syncSubscriptions")).count,
    deleteMyData: async () => {
      await call("deleteMyData");
      await signOut(auth);
    },
    navigate: (url) => window.location.assign(url),
  };
}
