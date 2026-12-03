import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  enqueuePendingBackfills,
  markBackfillError,
  runBackfillStep,
  type BackfillDeps,
  type BackfillTask,
} from "./backfill.js";
import { QuotaExceededError, UpstreamError } from "./errors.js";
import { nextQuotaReset, pacificDate } from "./quota.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";
import type { UploadsPage } from "./youtube.js";

const db = hasEmulator ? testDb() : (undefined as never);
const NOW = new Date("2026-12-03T09:00:00Z");

function video(videoId: string, day = 1) {
  return { videoId, title: `title ${videoId}`, thumbnailUrl: `https://img/${videoId}`, publishedAt: new Date(Date.UTC(2026, 0, day)) };
}

/** ページトークンごとの応答（最初のページは "first"）。関数を渡すとその場で実行する。 */
function pages(map: Record<string, UploadsPage | (() => UploadsPage | Promise<UploadsPage>)>) {
  return vi.fn(async (_playlistId: string, token: string | undefined) => {
    const entry = map[token ?? "first"];
    if (!entry) throw new Error(`unexpected page ${token}`);
    return typeof entry === "function" ? entry() : entry;
  });
}

function deps(fetchPage: BackfillDeps["fetchPage"], extra: Partial<BackfillDeps> = {}) {
  const enqueue = vi.fn<(task: BackfillTask, scheduleTime?: Date) => Promise<void>>(async () => {});
  return { db, fetchPage, enqueue, now: () => NOW, ...extra } satisfies BackfillDeps;
}

async function seedChannel(channelId: string, extra: Record<string, unknown> = {}) {
  await db.doc(`channels/${channelId}`).set({
    title: channelId,
    uploadsPlaylistId: `UU-${channelId}`,
    subscriberCount: 1,
    backfillStatus: "pending",
    ...extra,
  });
}

const channel = async (id = "UC1") => (await db.doc(`channels/${id}`).get()).data() ?? null;
const usedUnits = async (now = NOW) => (await db.doc(`quotaUsage/${pacificDate(now)}`).get()).get("backfillUnits");
const start: BackfillTask = { channelId: "UC1", cursor: null };

describe.skipIf(!hasEmulator)("過去動画の取り込み（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("最後のページまで取り込むと完了になり、使ったユニットだけが記録される", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1", 3), video("v2", 2)], nextPageToken: "p2" },
      p2: { videos: [video("v3", 1)] },
    });
    const d = deps(fetchPage);
    await expect(runBackfillStep(d, start)).resolves.toBe("done");

    expect(fetchPage).toHaveBeenCalledWith("UU-UC1", undefined);
    expect(fetchPage).toHaveBeenCalledWith("UU-UC1", "p2");
    const v1 = (await db.doc("videos/v1").get()).data();
    expect(v1).toMatchObject({ channelId: "UC1", title: "title v1", thumbnailUrl: "https://img/v1" });
    expect((v1?.publishedAt as Timestamp).toDate()).toEqual(new Date(Date.UTC(2026, 0, 3)));
    expect((await db.collection("videos").get()).size).toBe(3);

    const c = await channel();
    expect(c).toMatchObject({ backfillStatus: "done", videoCount: 3 });
    expect(c?.backfillCursor).toBeUndefined();
    expect(c?.backfillLeaseUntil).toBeUndefined();
    expect(c?.backfillCompletedAt).toBeDefined();
    expect(await usedUnits()).toBe(2);
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("1 回の上限ページ数に達したら続きのタスクを登録し、次のタスクは続きから進む", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1")], nextPageToken: "p2" },
      p2: { videos: [video("v2")] },
    });
    const first = deps(fetchPage, { maxPages: 1 });
    await expect(runBackfillStep(first, start)).resolves.toBe("continued");
    expect(first.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "p2" });
    expect(await channel()).toMatchObject({ backfillStatus: "running", backfillCursor: "p2", videoCount: 1 });
    expect((await channel())?.backfillLeaseUntil).toBeUndefined();

    // 同じ最初のタスクがもう一度届いても、古いので何もしない
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("skipped");

    await expect(runBackfillStep(deps(fetchPage), { channelId: "UC1", cursor: "p2" })).resolves.toBe("done");
    expect(await channel()).toMatchObject({ backfillStatus: "done", videoCount: 2 });
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("1 日の上限に達したら上限待ちにし、翌日 0 時 5 分（太平洋時間）に再開するタスクを登録する", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1")], nextPageToken: "p2" },
      p2: { videos: [video("v2")] },
    });
    await expect(runBackfillStep(deps(fetchPage, { dailyLimit: 1 }), start)).resolves.toBe("continued");
    expect(await usedUnits()).toBe(1);

    const d = deps(fetchPage, { dailyLimit: 1 });
    await expect(runBackfillStep(d, { channelId: "UC1", cursor: "p2" })).resolves.toBe("waiting_quota");
    const resumeAt = nextQuotaReset(NOW);
    expect(d.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "p2" }, resumeAt);
    const c = await channel();
    expect(c?.backfillStatus).toBe("waiting_quota");
    expect((c?.backfillResumeAt as Timestamp).toDate()).toEqual(resumeAt);

    // 翌日は続きから再開できる
    const tomorrow = new Date(resumeAt.getTime() + 60_000);
    await expect(
      runBackfillStep(deps(fetchPage, { dailyLimit: 1, now: () => tomorrow }), { channelId: "UC1", cursor: "p2" }),
    ).resolves.toBe("done");
    expect((await channel())?.backfillResumeAt).toBeUndefined();
    expect(await usedUnits(tomorrow)).toBe(1);
  });

  it("YouTube 側で上限超過が返ったら、今日の残りを使い切ったことにして上限待ちにする", async () => {
    await seedChannel("UC1");
    const fetchPage = vi.fn(async () => Promise.reject(new QuotaExceededError()));
    const d = deps(fetchPage);
    await expect(runBackfillStep(d, start)).resolves.toBe("waiting_quota");
    expect(await usedUnits()).toBe(8000);
    expect(d.enqueue).toHaveBeenCalledWith(start, nextQuotaReset(NOW));
  });

  it("動画が 1 本もない（再生リストがない）チャンネルは 0 本で完了", async () => {
    await seedChannel("UC1");
    await expect(runBackfillStep(deps(pages({ first: { videos: [], notFound: true } })), start)).resolves.toBe("done");
    expect(await channel()).toMatchObject({ backfillStatus: "done", videoCount: 0 });
  });

  it("誰も登録していない・削除済み・完了済み・別のタスクが処理中のチャンネルは何もしない", async () => {
    const fetchPage = pages({ first: { videos: [video("v1")] } });
    await expect(runBackfillStep(deps(fetchPage), { channelId: "UC404", cursor: null })).resolves.toBe("skipped");
    await seedChannel("UC1", { subscriberCount: 0 });
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("skipped");
    await seedChannel("UC1", { backfillStatus: "done" });
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("skipped");
    await seedChannel("UC1", {
      backfillStatus: "running",
      backfillLeaseUntil: Timestamp.fromMillis(NOW.getTime() + 60_000),
    });
    const leased = deps(fetchPage);
    await expect(runBackfillStep(leased, start)).resolves.toBe("skipped");
    // 占有しているタスクが終わったあとに、もう一度試す
    expect(leased.enqueue).toHaveBeenCalledWith(start, new Date(NOW.getTime() + 65_000));
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("取り込みの途中でチャンネルが削除されたら、次のページに進まない", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: async () => {
        await db.doc("channels/UC1").update({ subscriberCount: 0 });
        return { videos: [video("v1")], nextPageToken: "p2" };
      },
    });
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("skipped");
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(await usedUnits()).toBe(1);
  });

  it("再試行しても直らない失敗（API キーの誤りなど）は失敗として記録する", async () => {
    await seedChannel("UC1");
    const fetchPage = vi.fn(async () => Promise.reject(new UpstreamError("YouTube API error: HTTP 400 keyInvalid", 400)));
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("error");
    expect(await channel()).toMatchObject({ backfillStatus: "error", backfillError: "YouTube API error: HTTP 400 keyInvalid" });
    expect(await usedUnits()).toBe(0);
  });

  it("一時的な失敗で何も進まなかったら例外を投げ、再試行で同じタスクをやり直せる", async () => {
    await seedChannel("UC1");
    const failing = vi.fn(async () => Promise.reject(new UpstreamError("HTTP 503", 503)));
    await expect(runBackfillStep(deps(failing), start)).rejects.toBeInstanceOf(UpstreamError);
    expect((await channel())?.backfillLeaseUntil).toBeUndefined();
    expect(await usedUnits()).toBe(0);

    await expect(runBackfillStep(deps(pages({ first: { videos: [video("v1")] } })), start)).resolves.toBe("done");
  });

  it("一時的な失敗でも途中まで進んでいたら、進んだ位置からの続きを登録する", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1")], nextPageToken: "p2" },
      p2: () => Promise.reject(new UpstreamError("HTTP 503", 503)),
    });
    const d = deps(fetchPage);
    await expect(runBackfillStep(d, start)).resolves.toBe("continued");
    expect(d.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "p2" });
    expect(await channel()).toMatchObject({ backfillStatus: "running", backfillCursor: "p2", videoCount: 1 });
    expect(await usedUnits()).toBe(1);
  });

  it("続きのタスクを登録できなければ失敗として記録する", async () => {
    await seedChannel("UC1");
    const d = deps(pages({ first: { videos: [video("v1")], nextPageToken: "p2" } }), {
      maxPages: 1,
      enqueue: vi.fn(async () => Promise.reject(new Error("queue down"))),
    });
    await expect(runBackfillStep(d, start)).resolves.toBe("error");
    expect((await channel())?.backfillStatus).toBe("error");
  });

  it("取り込み待ちのチャンネルだけに最初のタスクを登録する", async () => {
    await seedChannel("UC1");
    await seedChannel("UC2", { backfillStatus: "done" });
    await seedChannel("UC3");
    const enqueue = vi.fn(async () => {});
    await expect(enqueuePendingBackfills(db, enqueue)).resolves.toBe(2);
    expect(enqueue.mock.calls.map((c) => (c as unknown[])[0])).toEqual(
      expect.arrayContaining([
        { channelId: "UC1", cursor: null },
        { channelId: "UC3", cursor: null },
      ]),
    );
  });

  it("存在しないチャンネルを失敗にしようとしても何もしない", async () => {
    await markBackfillError(db, "UC404", "x");
    expect((await db.doc("channels/UC404").get()).exists).toBe(false);
  });
});
