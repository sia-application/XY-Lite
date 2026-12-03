import { vi } from "vitest";
import type {
  AppUser,
  ChannelProgress,
  FavoriteVideo,
  FeedVideo,
  PlayerHandlers,
  Services,
  SubscriptionItem,
  UserProfile,
  VideoKind,
} from "../services";

/** テスト用の動画の種類。動画 ID が "s" で始まればショート、"l" で始まればライブ配信。 */
export function fakeKind(videoId: string): VideoKind {
  return videoId.startsWith("s") ? "short" : videoId.startsWith("l") ? "live" : "video";
}

/** 画面テスト用の偽 Services。push* で Firebase からの通知を再現する。 */
export function createFakeServices(overrides: Partial<Services> = {}, videos: FeedVideo[] = []) {
  // お気に入りは手元に持ち、変わったら監視している画面すべてに知らせる
  const favorites = new Map<string, FavoriteVideo>();
  let favoriteClock = 0;
  const listListeners = new Set<{ channelId: string; cb: (items: FavoriteVideo[]) => void }>();
  const itemListeners = new Set<{ videoId: string; cb: (favorite: boolean) => void }>();
  const notifyFavorites = () => {
    for (const l of listListeners) l.cb([...favorites.values()].filter((f) => f.channelId === l.channelId));
    for (const l of itemListeners) l.cb(favorites.has(l.videoId));
  };
  let authCallback: ((user: AppUser | null) => void) | null = null;
  let profileCallback: ((profile: UserProfile) => void) | null = null;
  let profileError: ((error: Error) => void) | null = null;
  let subsCallback: ((items: SubscriptionItem[]) => void) | null = null;
  let subsError: ((error: Error) => void) | null = null;
  let channelsCallback: ((progress: Map<string, ChannelProgress>) => void) | null = null;
  let channelsError: ((error: Error) => void) | null = null;
  let playerHandlers: PlayerHandlers | null = null;
  const destroyPlayer = vi.fn();

  const services: Services = {
    onAuthChange: vi.fn((cb) => {
      authCallback = cb;
      return () => {};
    }),
    login: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    watchProfile: vi.fn((_uid, cb, onError) => {
      profileCallback = cb;
      profileError = onError;
      return () => {};
    }),
    watchSubscriptions: vi.fn((_uid, cb, onError) => {
      subsCallback = cb;
      subsError = onError;
      return () => {};
    }),
    watchChannels: vi.fn((_ids, cb, onError) => {
      channelsCallback = cb;
      channelsError = onError;
      return () => {};
    }),
    // videos を新しい順に並べ、after（それまでに返した本数）の続きから返す。
    // 種類を指定されたら、fakeKind の種類で絞り込む
    fetchVideos: vi.fn(async (channelIds: string[], after: unknown, limit: number, kind?: VideoKind) => {
      const matched = videos
        .filter((v) => channelIds.includes(v.channelId))
        .filter((v) => !kind || kind === fakeKind(v.videoId))
        .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
      const start = typeof after === "number" ? after : 0;
      const page = matched.slice(start, start + limit);
      return { videos: page, last: start + page.length };
    }),
    checkVideos: vi.fn(async () => [] as string[]),
    watchFavorites: vi.fn((_uid: string, channelId: string, cb: (items: FavoriteVideo[]) => void) => {
      const listener = { channelId, cb };
      listListeners.add(listener);
      cb([...favorites.values()].filter((f) => f.channelId === channelId));
      return () => listListeners.delete(listener);
    }),
    watchFavorite: vi.fn((_uid: string, videoId: string, cb: (favorite: boolean) => void) => {
      const listener = { videoId, cb };
      itemListeners.add(listener);
      cb(favorites.has(videoId));
      return () => itemListeners.delete(listener);
    }),
    setFavorite: vi.fn(async (videoId: string, favorite: boolean) => {
      if (!favorite) {
        favorites.delete(videoId);
      } else {
        const video = videos.find((v) => v.videoId === videoId);
        if (!video) throw new Error("video_not_found");
        favoriteClock += 1;
        favorites.set(videoId, { ...video, kind: fakeKind(videoId), favoritedAt: new Date(favoriteClock * 1000) });
      }
      notifyFavorites();
    }),
    createPlayer: vi.fn((_container: HTMLElement, _videoId: string, handlers: PlayerHandlers) => {
      playerHandlers = handlers;
      return { destroy: destroyPlayer };
    }),
    startYoutubeLink: vi.fn(async () => "https://accounts.google.com/auth"),
    syncSubscriptions: vi.fn(async () => 3),
    refreshFeed: vi.fn(async () => 0),
    deleteMyData: vi.fn(async () => {}),
    navigate: vi.fn(),
    ...overrides,
  };

  return {
    services,
    pushUser: (user: AppUser | null) => authCallback?.(user),
    pushProfile: (profile: UserProfile) => profileCallback?.(profile),
    failProfile: () => profileError?.(new Error("denied")),
    pushSubscriptions: (items: SubscriptionItem[]) => subsCallback?.(items),
    failSubscriptions: () => subsError?.(new Error("denied")),
    pushChannels: (items: ChannelProgress[]) => channelsCallback?.(new Map(items.map((p) => [p.channelId, p]))),
    failChannels: () => channelsError?.(new Error("denied")),
    playerError: (code: number) => playerHandlers?.onError(code),
    destroyPlayer,
  };
}

export const alice: AppUser = { uid: "alice", email: "alice@example.com", displayName: "Alice" };

/** テスト用の動画。minutesAgo 分前に公開されたことにする。 */
export function feedVideo(videoId: string, channelId: string, minutesAgo: number): FeedVideo {
  return {
    videoId,
    channelId,
    title: `動画 ${videoId}`,
    thumbnailUrl: `https://img/${videoId}`,
    publishedAt: new Date(Date.now() - minutesAgo * 60_000),
  };
}
