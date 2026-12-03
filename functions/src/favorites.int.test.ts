import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it } from "vitest";
import { FavoriteNotAllowedError, parseFavoriteRequest, setFavorite } from "./favorites.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";

const db = hasEmulator ? testDb() : (undefined as never);
const PUBLISHED = Timestamp.fromDate(new Date("2026-11-30T12:00:00Z"));
const favorite = async (uid: string, id: string) => (await db.doc(`users/${uid}/favorites/${id}`).get()).data();

describe.skipIf(!hasEmulator)("お気に入り（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    await db.doc("users/u1/subscriptions/UC1").set({ channelTitle: "c1" });
    await db.doc("videos/aaaaaaaaaaa").set({
      channelId: "UC1",
      title: "ショート",
      thumbnailUrl: "https://img/a",
      publishedAt: PUBLISHED,
      kind: "short",
    });
    await db.doc("videos/bbbbbbbbbbb").set({ channelId: "UC2", title: "登録していない", publishedAt: PUBLISHED });
    await db.doc("videos/ccccccccccc").set({ channelId: "UC1", title: "種類なし", publishedAt: PUBLISHED });
  });

  it("登録しているチャンネルの動画を、動画の情報を写してお気に入りに追加し、外せる", async () => {
    await setFavorite(db, "u1", "aaaaaaaaaaa", true);
    const saved = await favorite("u1", "aaaaaaaaaaa");
    expect(saved).toMatchObject({ channelId: "UC1", kind: "short", title: "ショート", thumbnailUrl: "https://img/a" });
    expect((saved?.publishedAt as Timestamp).toMillis()).toBe(PUBLISHED.toMillis());
    expect(saved?.favoritedAt).toBeInstanceOf(Timestamp);

    await setFavorite(db, "u1", "aaaaaaaaaaa", false);
    expect(await favorite("u1", "aaaaaaaaaaa")).toBeUndefined();
  });

  it("種類が記録されていない動画（取り込み直す前）は通常動画として追加する", async () => {
    await setFavorite(db, "u1", "ccccccccccc", true);
    expect(await favorite("u1", "ccccccccccc")).toMatchObject({ kind: "video", thumbnailUrl: "" });
  });

  it("存在しない動画・登録していないチャンネルの動画は追加できない（FR3）", async () => {
    await expect(setFavorite(db, "u1", "zzzzzzzzzzz", true)).rejects.toThrow(FavoriteNotAllowedError);
    await expect(setFavorite(db, "u1", "bbbbbbbbbbb", true)).rejects.toThrow("not_subscribed");
    await expect(setFavorite(db, "u2", "aaaaaaaaaaa", true)).rejects.toThrow("not_subscribed");
    expect((await db.collection("users/u1/favorites").get()).size).toBe(0);
  });

  it("動画がなくなっていても、お気に入りから外せる", async () => {
    await setFavorite(db, "u1", "aaaaaaaaaaa", true);
    await db.doc("videos/aaaaaaaaaaa").delete();
    await setFavorite(db, "u1", "aaaaaaaaaaa", false);
    expect(await favorite("u1", "aaaaaaaaaaa")).toBeUndefined();
  });
});

describe("parseFavoriteRequest", () => {
  it("動画 ID と true / false を受け付け、形式が違えば null", () => {
    expect(parseFavoriteRequest({ videoId: "aaaaaaaaaaa", favorite: true })).toEqual({ videoId: "aaaaaaaaaaa", favorite: true });
    expect(parseFavoriteRequest({ videoId: "aaaaaaaaaaa", favorite: false })).toEqual({ videoId: "aaaaaaaaaaa", favorite: false });
    expect(parseFavoriteRequest({ videoId: "short", favorite: true })).toBeNull();
    expect(parseFavoriteRequest({ videoId: "aaaaaaaaaaa", favorite: "yes" })).toBeNull();
    expect(parseFavoriteRequest({ videoId: "../../users", favorite: true })).toBeNull();
    expect(parseFavoriteRequest(null)).toBeNull();
  });
});
