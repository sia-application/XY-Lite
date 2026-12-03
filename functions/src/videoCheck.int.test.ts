import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuotaExceededError } from "./errors.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";
import { removeUnavailableVideos } from "./videoCheck.js";

const db = hasEmulator ? testDb() : (undefined as never);

describe.skipIf(!hasEmulator)("削除・非公開になった動画の除去（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    await db.doc("channels/UC1").set({ videoCount: 3 });
    await db.doc("channels/UC2").set({ videoCount: 1 });
    await db.doc("videos/aaaaaaaaaaa").set({ channelId: "UC1" });
    await db.doc("videos/bbbbbbbbbbb").set({ channelId: "UC1" });
    await db.doc("videos/ccccccccccc").set({ channelId: "UC1" });
    await db.doc("videos/ddddddddddd").set({ channelId: "UC2" });
  });

  it("見られない動画だけを削除し、チャンネルの本数を減らす", async () => {
    const listAvailable = vi.fn(async () => new Set(["aaaaaaaaaaa"]));
    const removed = await removeUnavailableVideos(
      db,
      ["aaaaaaaaaaa", "bbbbbbbbbbb", "ddddddddddd", "bbbbbbbbbbb"],
      listAvailable,
    );
    expect(removed.sort()).toEqual(["bbbbbbbbbbb", "ddddddddddd"]);
    expect(listAvailable).toHaveBeenCalledWith(["aaaaaaaaaaa", "bbbbbbbbbbb", "ddddddddddd"]);
    expect((await db.doc("videos/aaaaaaaaaaa").get()).exists).toBe(true);
    expect((await db.doc("videos/bbbbbbbbbbb").get()).exists).toBe(false);
    expect((await db.doc("videos/ccccccccccc").get()).exists).toBe(true);
    expect((await db.doc("channels/UC1").get()).get("videoCount")).toBe(2);
    expect((await db.doc("channels/UC2").get()).get("videoCount")).toBe(0);
  });

  it("すべて見られれば何もしない", async () => {
    await expect(removeUnavailableVideos(db, ["aaaaaaaaaaa"], async () => new Set(["aaaaaaaaaaa"]))).resolves.toEqual([]);
  });

  it("保存していない ID や、チャンネルが消えた動画も安全に扱う", async () => {
    await db.doc("channels/UC2").delete();
    const removed = await removeUnavailableVideos(db, ["zzzzzzzzzzz", "ddddddddddd"], async () => new Set());
    expect(removed).toEqual(["ddddddddddd"]);
    expect((await db.doc("channels/UC2").get()).exists).toBe(false);
    await expect(removeUnavailableVideos(db, ["zzzzzzzzzzz"], async () => new Set())).resolves.toEqual([]);
    await expect(removeUnavailableVideos(db, [], async () => new Set())).resolves.toEqual([]);
  });

  it("確認に失敗したら何も削除しない", async () => {
    await expect(
      removeUnavailableVideos(db, ["aaaaaaaaaaa"], async () => Promise.reject(new QuotaExceededError())),
    ).rejects.toBeInstanceOf(QuotaExceededError);
    expect((await db.doc("videos/aaaaaaaaaaa").get()).exists).toBe(true);
  });
});
