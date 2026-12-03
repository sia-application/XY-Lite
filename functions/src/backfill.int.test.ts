import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKFILL_VERSION,
  enqueuePendingBackfills,
  markBackfillError,
  resetLegacyBackfills,
  retryFailedBackfills,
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

/**
 * ページトークンごとの応答（最初のページは "first"）。関数を渡すとその場で実行する。
 * ショートの再生リスト（UUSH…）は "shorts:first" "shorts:<トークン>"、ライブ配信（UULV…）は "live:first" など。
 * 指定がなければショート・ライブ配信なし（404）。
 */
function pages(map: Record<string, UploadsPage | (() => UploadsPage | Promise<UploadsPage>)>) {
  return vi.fn(async (playlistId: string, token: string | undefined) => {
    const prefix = playlistId.startsWith("UUSH") ? "shorts:" : playlistId.startsWith("UULV") ? "live:" : "";
    const key = `${prefix}${token ?? "first"}`;
    const missing = key === "shorts:first" || key === "live:first" ? { videos: [], notFound: true } : undefined;
    const entry = map[key] ?? missing;
    if (!entry) throw new Error(`unexpected page ${key}`);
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
    // アップロード動画を読み終えたら、ショート・ライブ配信の再生リストも確かめる
    expect(fetchPage).toHaveBeenCalledWith("UUSH-UC1", undefined);
    expect(fetchPage).toHaveBeenCalledWith("UULV-UC1", undefined);
    const v1 = (await db.doc("videos/v1").get()).data();
    expect(v1).toMatchObject({ channelId: "UC1", title: "title v1", thumbnailUrl: "https://img/v1", kind: "video" });
    expect((v1?.publishedAt as Timestamp).toDate()).toEqual(new Date(Date.UTC(2026, 0, 3)));
    expect((await db.collection("videos").get()).size).toBe(3);

    const c = await channel();
    expect(c).toMatchObject({ backfillStatus: "done", videoCount: 3 });
    expect(c?.backfillCursor).toBeUndefined();
    expect(c?.backfillLeaseUntil).toBeUndefined();
    expect(c?.backfillCompletedAt).toBeDefined();
    expect(c?.backfillVersion).toBe(BACKFILL_VERSION);
    expect(await usedUnits()).toBe(4);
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
    expect(fetchPage).toHaveBeenCalledTimes(4);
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

    // 翌日は続きから再開できる（上限が 1 ユニットなので、ショートの確認はさらに次のタスク）
    const tomorrow = new Date(resumeAt.getTime() + 60_000);
    const next = deps(fetchPage, { dailyLimit: 1, now: () => tomorrow });
    await expect(runBackfillStep(next, { channelId: "UC1", cursor: "p2" })).resolves.toBe("continued");
    expect(next.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "shorts:" });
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

  it("動画が 1 本もない（再生リストがない）チャンネルは、ショート・ライブ配信を確かめずに 0 本で完了", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({ first: { videos: [], notFound: true } });
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("done");
    expect(await channel()).toMatchObject({ backfillStatus: "done", videoCount: 0 });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("ショート・ライブ配信の再生リストにある動画の種類を保存し直し、本数は二重に数えない", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1", 4), video("s1", 3), video("s2", 2), video("l1", 1)] },
      "shorts:first": { videos: [video("s1", 3)], nextPageToken: "sp2" },
      "shorts:sp2": { videos: [video("s2", 2)] },
      "live:first": { videos: [video("l1", 1)] },
    });
    await expect(runBackfillStep(deps(fetchPage), start)).resolves.toBe("done");
    expect(fetchPage).toHaveBeenCalledWith("UUSH-UC1", "sp2");
    expect(fetchPage).toHaveBeenCalledWith("UULV-UC1", undefined);
    const kind = async (id: string) => (await db.doc(`videos/${id}`).get()).get("kind");
    expect(await kind("v1")).toBe("video");
    expect(await kind("s1")).toBe("short");
    expect(await kind("s2")).toBe("short");
    expect(await kind("l1")).toBe("live");
    expect((await db.doc("videos/l1").get()).data()).toMatchObject({ channelId: "UC1", title: "title l1" });
    expect(await channel()).toMatchObject({ backfillStatus: "done", videoCount: 4 });
    expect(await usedUnits()).toBe(4);
  });

  it("ショート・ライブ配信の確認の途中で上限ページ数に達したら、その続きからのタスクを登録する", async () => {
    await seedChannel("UC1");
    const fetchPage = pages({
      first: { videos: [video("v1"), video("s1")] },
      "shorts:first": { videos: [video("s1")], nextPageToken: "sp2" },
      "shorts:sp2": { videos: [] },
      "live:first": { videos: [], nextPageToken: "lp2" },
      "live:lp2": { videos: [video("l1")] },
    });
    const first = deps(fetchPage, { maxPages: 2 });
    await expect(runBackfillStep(first, start)).resolves.toBe("continued");
    expect(first.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "shorts:sp2" });
    expect(await channel()).toMatchObject({ backfillStatus: "running", backfillCursor: "shorts:sp2", videoCount: 2 });

    // ショートを読み終えたらライブ配信へ。ライブ配信の途中で止まっても続きから進む
    const second = deps(fetchPage, { maxPages: 2 });
    await expect(runBackfillStep(second, { channelId: "UC1", cursor: "shorts:sp2" })).resolves.toBe("continued");
    expect(fetchPage).toHaveBeenCalledWith("UUSH-UC1", "sp2");
    expect(second.enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "live:lp2" });

    await expect(runBackfillStep(deps(fetchPage), { channelId: "UC1", cursor: "live:lp2" })).resolves.toBe("done");
    expect(fetchPage).toHaveBeenLastCalledWith("UULV-UC1", "lp2");
    expect((await db.doc("videos/l1").get()).get("kind")).toBe("live");
    expect(await channel()).toMatchObject({ backfillStatus: "done", videoCount: 2 });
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
    await seedChannel("UC2", { backfillStatus: "done", backfillVersion: BACKFILL_VERSION });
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

  it("15 分以内に登録したチャンネルは、もう一度登録しない", async () => {
    await seedChannel("UC1");
    const enqueue = vi.fn(async () => {});
    await expect(enqueuePendingBackfills(db, enqueue, NOW)).resolves.toBe(1);
    await expect(enqueuePendingBackfills(db, enqueue, new Date(NOW.getTime() + 14 * 60_000))).resolves.toBe(0);
    await expect(enqueuePendingBackfills(db, enqueue, new Date(NOW.getTime() + 15 * 60_000))).resolves.toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("古い方式で取り込んだチャンネルを取り込み待ちに戻し、最初のタスクを登録する（FR2.5 への移行）", async () => {
    await seedChannel("UC1", { backfillStatus: "done", videoCount: 120 });
    await seedChannel("UC2", { backfillStatus: "running", backfillCursor: "p9", videoCount: 50 });
    await seedChannel("UC3", { backfillStatus: "error", backfillError: "x" });
    await seedChannel("UC4", { backfillStatus: "done", backfillVersion: BACKFILL_VERSION, videoCount: 10 });
    await seedChannel("UC5", { backfillStatus: "done", subscriberCount: 0 });
    await seedChannel("UC6", {
      backfillStatus: "running",
      backfillCursor: "p3",
      backfillLeaseUntil: Timestamp.fromMillis(NOW.getTime() + 60_000),
    });
    await db.doc("videos/v1").set({ channelId: "UC1", title: "t", thumbnailUrl: "", publishedAt: Timestamp.fromDate(NOW) });

    const enqueue = vi.fn(async () => {});
    await expect(enqueuePendingBackfills(db, enqueue, NOW)).resolves.toBe(3);
    expect(enqueue.mock.calls.map((c) => (c as unknown[])[0])).toEqual(
      expect.arrayContaining([
        { channelId: "UC1", cursor: null },
        { channelId: "UC2", cursor: null },
        { channelId: "UC3", cursor: null },
      ]),
    );
    const c1 = await channel("UC1");
    expect(c1).toMatchObject({ backfillStatus: "pending", videoCount: 0 });
    expect(c1?.backfillEnqueuedAt).toBeDefined();
    expect((await channel("UC2"))?.backfillCursor).toBeUndefined();
    expect((await channel("UC3"))?.backfillError).toBeUndefined();
    expect(await channel("UC4")).toMatchObject({ backfillStatus: "done", videoCount: 10 });
    expect((await channel("UC5"))?.backfillStatus).toBe("done");
    // 処理中のタスクがあるチャンネルは、終わってから次の同期で戻す
    expect(await channel("UC6")).toMatchObject({ backfillStatus: "running", backfillCursor: "p3" });
    await expect(resetLegacyBackfills(db, new Date(NOW.getTime() + 120_000))).resolves.toBe(1);
    // 動画は消さない
    expect((await db.doc("videos/v1").get()).exists).toBe(true);

    // 取り込み直すと今の方式になり、もう戻さない
    await expect(runBackfillStep(deps(pages({ first: { videos: [video("v1")] } })), start)).resolves.toBe("done");
    expect(await channel("UC1")).toMatchObject({ backfillStatus: "done", backfillVersion: BACKFILL_VERSION, videoCount: 1 });
    expect((await db.doc("videos/v1").get()).get("kind")).toBe("video");
    await expect(resetLegacyBackfills(db, new Date(NOW.getTime() + 120_000))).resolves.toBe(0);
  });

  it("存在しないチャンネルを失敗にしようとしても何もしない", async () => {
    await markBackfillError(db, "UC404", "x");
    expect((await db.doc("channels/UC404").get()).exists).toBe(false);
  });
});

describe.skipIf(!hasEmulator)("取り込みに失敗したチャンネルのやり直し（Firestore エミュレーター）", () => {
  const hoursAgo = (h: number) => Timestamp.fromMillis(NOW.getTime() - h * 3600_000);

  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("失敗の時刻と回数を記録し、完了したら消す", async () => {
    await seedChannel("UC1", { backfillVersion: BACKFILL_VERSION });
    await markBackfillError(db, "UC1", "boom", NOW);
    await markBackfillError(db, "UC1", "boom", NOW);
    const failed = await channel();
    expect(failed).toMatchObject({ backfillStatus: "error", backfillErrorCount: 2 });
    expect((failed?.backfillErrorAt as Timestamp).toDate()).toEqual(NOW);

    await db.doc("channels/UC1").update({ backfillStatus: "pending" });
    await runBackfillStep(deps(pages({ first: { videos: [video("v1")] } })), start);
    const done = await channel();
    expect(done?.backfillStatus).toBe("done");
    expect(done?.backfillErrorAt).toBeUndefined();
    expect(done?.backfillErrorCount).toBeUndefined();
  });

  it("24 時間たち、失敗が 3 回未満のチャンネルを、続きの位置を残して取り込み待ちに戻す", async () => {
    const error = { backfillStatus: "error", backfillVersion: BACKFILL_VERSION, backfillCursor: "p7" };
    await seedChannel("UC1", { ...error, backfillErrorAt: hoursAgo(25), backfillErrorCount: 1 });
    await seedChannel("UC2", { ...error, backfillErrorAt: hoursAgo(23), backfillErrorCount: 1 });
    await seedChannel("UC3", { ...error, backfillErrorAt: hoursAgo(48), backfillErrorCount: 3 });
    await seedChannel("UC4", { ...error, subscriberCount: 0 });
    // 失敗の時刻を記録していない、U5 より前の失敗
    await seedChannel("UC5", { backfillStatus: "error", backfillVersion: BACKFILL_VERSION });
    await seedChannel("UC6", { backfillStatus: "done", backfillVersion: BACKFILL_VERSION });

    await expect(retryFailedBackfills(db, NOW)).resolves.toBe(2);
    expect(await channel("UC1")).toMatchObject({ backfillStatus: "pending", backfillCursor: "p7", backfillErrorCount: 1 });
    expect(await channel("UC5")).toMatchObject({ backfillStatus: "pending" });
    for (const id of ["UC2", "UC3", "UC4"]) expect((await channel(id))?.backfillStatus).toBe("error");

    // 続きの位置から取り込みを再開する
    const enqueue = vi.fn(async () => {});
    await expect(enqueuePendingBackfills(db, enqueue, NOW)).resolves.toBe(2);
    expect(enqueue).toHaveBeenCalledWith({ channelId: "UC1", cursor: "p7" });
    expect(enqueue).toHaveBeenCalledWith({ channelId: "UC5", cursor: null });
    const fetchPage = pages({ p7: { videos: [video("v9")] } });
    await expect(runBackfillStep(deps(fetchPage), { channelId: "UC1", cursor: "p7" })).resolves.toBe("done");
    expect(fetchPage).toHaveBeenCalledWith("UU-UC1", "p7");
  });
});
