import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueOrphanCleanups, runCleanupStep, type CleanupDeps, type CleanupTask } from "./cleanup.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";

const db = hasEmulator ? testDb() : (undefined as never);
const NOW = new Date("2026-12-03T09:00:00Z");

function deps(extra: Partial<CleanupDeps> = {}) {
  const enqueue = vi.fn<(task: CleanupTask, scheduleTime?: Date) => Promise<void>>(async () => {});
  return { db, enqueue, now: () => NOW, ...extra } satisfies CleanupDeps;
}

async function seed(channelId: string, subscriberCount: number, videos: number, extra: Record<string, unknown> = {}) {
  await db.doc(`channels/${channelId}`).set({ subscriberCount, ...extra });
  const batch = db.batch();
  for (let i = 0; i < videos; i += 1) batch.set(db.doc(`videos/${channelId}-v${i}`), { channelId });
  await batch.commit();
}

const videoCount = async (channelId: string) =>
  (await db.collection("videos").where("channelId", "==", channelId).count().get()).data().count;

describe.skipIf(!hasEmulator)("誰も登録していないチャンネルの削除（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
  });

  it("動画をすべて消してからチャンネルを削除し、他のチャンネルには触らない", async () => {
    await seed("UC1", 0, 450);
    await seed("UC2", 1, 3);
    const d = deps();
    await expect(runCleanupStep(d, "UC1")).resolves.toBe("deleted");
    expect(await videoCount("UC1")).toBe(0);
    expect((await db.doc("channels/UC1").get()).exists).toBe(false);
    expect(await videoCount("UC2")).toBe(3);
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("1 回の上限を超える分は、続きのタスクに回す", async () => {
    await seed("UC1", 0, 5);
    const d = deps({ maxDeletes: 3 });
    await expect(runCleanupStep(d, "UC1")).resolves.toBe("continued");
    expect(await videoCount("UC1")).toBe(2);
    expect(d.enqueue).toHaveBeenCalledWith({ channelId: "UC1", action: "delete" });
    expect((await db.doc("channels/UC1").get()).exists).toBe(true);

    await expect(runCleanupStep(deps({ maxDeletes: 3 }), "UC1")).resolves.toBe("deleted");
    expect(await videoCount("UC1")).toBe(0);
  });

  it("誰かが登録し直していたら何もしない", async () => {
    await seed("UC1", 1, 2);
    await expect(runCleanupStep(deps(), "UC1")).resolves.toBe("skipped");
    expect(await videoCount("UC1")).toBe(2);
  });

  it("削除の途中で登録し直されたら、そこで止める", async () => {
    await seed("UC1", 0, 410);
    const original = db.batch.bind(db);
    // 1 回目の削除（400 本）の直後に、誰かが登録し直したことにする
    const spy = vi.spyOn(db, "batch").mockImplementation(() => {
      const batch = original();
      const commit = batch.commit.bind(batch);
      batch.commit = async () => {
        const result = await commit();
        await db.doc("channels/UC1").update({ subscriberCount: 1 });
        return result;
      };
      return batch;
    });
    try {
      await expect(runCleanupStep(deps(), "UC1")).resolves.toBe("skipped");
    } finally {
      spy.mockRestore();
    }
    expect(await videoCount("UC1")).toBe(10);
    expect((await db.doc("channels/UC1").get()).exists).toBe(true);
  });

  it("取り込みのタスクが動いている間は、その終わりまで待つ", async () => {
    const until = new Date(NOW.getTime() + 60_000);
    await seed("UC1", 0, 2, { backfillLeaseUntil: Timestamp.fromDate(until) });
    const d = deps();
    await expect(runCleanupStep(d, "UC1")).resolves.toBe("waiting");
    expect(d.enqueue).toHaveBeenCalledWith({ channelId: "UC1", action: "delete" }, new Date(until.getTime() + 5_000));
    expect(await videoCount("UC1")).toBe(2);
  });

  it("チャンネルの文書がなくても、残った動画は消す", async () => {
    await seed("UC1", 0, 2);
    await db.doc("channels/UC1").delete();
    await expect(runCleanupStep(deps(), "UC1")).resolves.toBe("deleted");
    expect(await videoCount("UC1")).toBe(0);
  });

  it("15 分以内に登録したチャンネルは、もう一度登録しない", async () => {
    await seed("UC1", 0, 0);
    const enqueue = vi.fn(async () => {});
    await expect(enqueueOrphanCleanups(db, enqueue, NOW)).resolves.toBe(1);
    await expect(enqueueOrphanCleanups(db, enqueue, new Date(NOW.getTime() + 60_000))).resolves.toBe(0);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("誰も登録していないチャンネルだけに削除タスクを登録する", async () => {
    await seed("UC1", 0, 0);
    await seed("UC2", 2, 0);
    await seed("UC3", -1, 0);
    const enqueue = vi.fn(async () => {});
    await expect(enqueueOrphanCleanups(db, enqueue)).resolves.toBe(2);
    expect(enqueue.mock.calls.map((c) => (c as unknown[])[0])).toEqual(
      expect.arrayContaining([
        { channelId: "UC1", action: "delete" },
        { channelId: "UC3", action: "delete" },
      ]),
    );
  });
});
