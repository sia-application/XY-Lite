import { vi } from "vitest";
import type { AppUser, ChannelProgress, Services, SubscriptionItem, UserProfile } from "../services";

/** 画面テスト用の偽 Services。push* で Firebase からの通知を再現する。 */
export function createFakeServices(overrides: Partial<Services> = {}) {
  let authCallback: ((user: AppUser | null) => void) | null = null;
  let profileCallback: ((profile: UserProfile) => void) | null = null;
  let profileError: ((error: Error) => void) | null = null;
  let subsCallback: ((items: SubscriptionItem[]) => void) | null = null;
  let subsError: ((error: Error) => void) | null = null;
  let channelsCallback: ((progress: Map<string, ChannelProgress>) => void) | null = null;
  let channelsError: ((error: Error) => void) | null = null;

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
    startYoutubeLink: vi.fn(async () => "https://accounts.google.com/auth"),
    syncSubscriptions: vi.fn(async () => 3),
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
  };
}

export const alice: AppUser = { uid: "alice", email: "alice@example.com", displayName: "Alice" };
