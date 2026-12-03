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
  getDocs,
  getFirestore,
  limit as limitTo,
  onSnapshot,
  orderBy,
  query,
  startAfter,
  type Timestamp,
  where,
} from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { createYoutubePlayer } from "./youtubePlayer";
import {
  BackendError,
  chunk,
  type BackendErrorKind,
  type BackfillStatus,
  type ChannelProgress,
  type FavoriteVideo,
  type FeedVideo,
  type VideoKind,
  type Services,
} from "./services";

const STATUSES: ReadonlySet<string> = new Set(["pending", "running", "waiting_quota", "done", "error"]);
const KINDS: ReadonlySet<string> = new Set(["video", "short", "live"]);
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
    // 画面を開いたのと同じホストのエミュレーターにつなぐ（同じ Wi-Fi のスマホから Mac の IP アドレスで開けるように）
    const host = window.location.hostname || "127.0.0.1";
    connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(db, host, 8080);
    connectFunctionsEmulator(functions, host, 5001);
  }

  async function call<T>(name: string, data?: unknown): Promise<T> {
    try {
      const result = await httpsCallable<unknown, T>(functions, name)(data);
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
    watchFavorites: (uid, channelId, callback, onError) =>
      onSnapshot(
        query(collection(db, "users", uid, "favorites"), where("channelId", "==", channelId)),
        (snap) =>
          callback(
            snap.docs.map((d): FavoriteVideo => {
              const kind = String(d.get("kind") ?? "video");
              const favoritedAt = d.get("favoritedAt", { serverTimestamps: "estimate" }) as Timestamp | null;
              const publishedAt = d.get("publishedAt") as Timestamp | null;
              return {
                videoId: d.id,
                channelId: String(d.get("channelId") ?? ""),
                title: String(d.get("title") ?? ""),
                thumbnailUrl: String(d.get("thumbnailUrl") ?? ""),
                publishedAt: publishedAt ? publishedAt.toDate() : new Date(0),
                kind: KINDS.has(kind) ? (kind as VideoKind) : "video",
                favoritedAt: favoritedAt ? favoritedAt.toDate() : null,
              };
            }),
          ),
        onError,
      ),
    watchFavorite: (uid, videoId, callback, onError) =>
      onSnapshot(
        doc(db, "users", uid, "favorites", videoId),
        (snap) => callback(snap.exists()),
        onError,
      ),
    setFavorite: async (videoId, favorite) => {
      await call("setFavoriteVideo", { videoId, favorite });
    },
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
    fetchVideos: async (channelIds, after, limit, kind) => {
      const snap = await getDocs(
        query(
          collection(db, "videos"),
          where("channelId", "in", channelIds),
          ...(kind ? [where("kind", "==", kind)] : []),
          orderBy("publishedAt", "desc"),
          orderBy(documentId(), "desc"),
          ...(after ? [startAfter(after)] : []),
          limitTo(limit),
        ),
      );
      const videos: FeedVideo[] = snap.docs.map((d) => ({
        videoId: d.id,
        channelId: String(d.get("channelId") ?? ""),
        title: String(d.get("title") ?? ""),
        thumbnailUrl: String(d.get("thumbnailUrl") ?? ""),
        publishedAt: (d.get("publishedAt") as Timestamp).toDate(),
      }));
      return { videos, last: snap.docs.at(-1) ?? null };
    },
    checkVideos: async (videoIds) => (await call<{ removed: string[] }>("checkVideos", { videoIds })).removed,
    createPlayer: createYoutubePlayer,
    startYoutubeLink: async () => (await call<{ url: string }>("startYoutubeLink")).url,
    syncSubscriptions: async () => (await call<{ count: number }>("syncSubscriptions")).count,
    refreshFeed: async (force) => (await call<{ added: number }>("refreshFeed", { force })).added,
    deleteMyData: async () => {
      await call("deleteMyData");
      await signOut(auth);
    },
    navigate: (url) => window.location.assign(url),
  };
}
