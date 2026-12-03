import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCatchupStep, type CatchupDeps, type CatchupTask } from "./catchup.js";
import { QuotaExceededError, UpstreamError } from "./errors.js";
import { nextQuotaReset, pacificDate } from "./quota.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";
import type { UploadsPage } from "./youtube.js";

const db = hasEmulator ? testDb() : (undefined as never);
const NOW = new Date("2026-12-03T09:00:00Z");
/** RSS の一番古い動画の公開日時（12 月 3 日 0 時）。これより古い動画を補う。 */
const BEFORE = new Date(Date.UTC(2026, 11, 3));
const task: CatchupTask = { channelId: "UC1", action: "catchup", before: BEFORE.toISOString() };

/** 12 月 3 日 0 時の hours 時間前に公開された動画。 */
function video(videoId: string, hours: number) {
  return {
    videoId,
    title: `title ${videoId}`,
    thumbnailUrl: `https://img/${videoId}`,
    publishedAt: new Date(BEFORE.getTime() - hours * 3600_000),
  };
}

/** 再生リストごとのページ（キーは "UU:first" "UUSH:p2" など）。指定がなければ 404。 */
function pages(map: Record<string, UploadsPage | Error>) {
  return vi.fn(async (playlistId: string, token: string | undefined) => {
    const key = `${playlistId.split("-")[0]}:${token ?? "first"}`;
    const value = map[key] ?? { videos: [], notFound: true };
    if (value instanceof Error) throw value;
    return value;
  });
}

function deps(fetchPage: CatchupDeps["fetchPage"], extra: Partial<CatchupDeps> = {}) {
  const enqueue = vi.fn<(task: CatchupTask, scheduleTime?: Date) => Promise<void>>(async () => {});
  return { db, fetchPage, enqueue, now: () => NOW, ...extra } satisfies CatchupDeps;
}

async function seedVideo(videoId: string, hours: number) {
  await db.doc(`videos/${videoId}`).set({
    channelId: "UC1",
    title: `saved ${videoId}`,
    publishedAt: Timestamp.fromDate(video(videoId, hours).publishedAt),
    kind: "video",
  });
}

const doc = async (path: string) => (await db.doc(path).get()).data();
const usedUnits = async () => (await db.doc(`quotaUsage/${pacificDate(NOW)}`).get()).get("backfillUnits");

describe.skipIf(!hasEmulator)("新着の取りこぼし補完（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    await db.doc("channels/UC1").set({
      uploadsPlaylistId: "UU-UC1",
      subscriberCount: 1,
      backfillStatus: "done",
      videoCount: 10,
    });
  });

  it("保存済みの古い動画に出会うまで補い、ショート・ライブ配信の種類を付け直す。使ったユニットだけ記録する", async () => {
    await seedVideo("rss1", -1);
    await seedVideo("old1", 10);
    const fetchPage = pages({
      // RSS の範囲（BEFORE 以降）の動画は補完の対象外
      "UU:first": { videos: [video("rss1", -1), video("g1", 1), video("g2", 2)], nextPageToken: "p2" },
      "UU:p2": { videos: [video("g3", 3), video("old1", 10), video("old2", 11)], nextPageToken: "p3" },
      "UUSH:first": { videos: [video("s0", -2), video("g2", 2)], nextPageToken: "s2" },
      "UUSH:s2": { videos: [video("g3", 3), video("s9", 20)], nextPageToken: "s3" },
      "UULV:first": { videos: [video("g1", 1), video("l9", 30)], nextPageToken: "l2" },
    });

    await expect(runCatchupStep(deps(fetchPage), task)).resolves.toBe("done");
    expect(await doc("videos/g1")).toMatchObject({ channelId: "UC1", kind: "live", thumbnailUrl: "https://img/g1" });
    expect(await doc("videos/g2")).toMatchObject({ kind: "short" });
    expect(await doc("videos/g3")).toMatchObject({ kind: "short" });
    expect(await doc("videos/old2")).toBeUndefined();
    expect(await doc("videos/rss1")).toMatchObject({ title: "saved rss1" });
    expect(await doc("channels/UC1")).toMatchObject({ videoCount: 13 });
    // UU 2 ページ・UUSH 2 ページ（一番古い保存分より古くなったら止める）・UULV 1 ページ
    expect(fetchPage).toHaveBeenCalledTimes(5);
    expect(fetchPage).not.toHaveBeenCalledWith("UUSH-UC1", "s3");
    expect(await usedUnits()).toBe(5);
  });

  it("補うものがなければ、ショート・ライブ配信の再生リストは読まない", async () => {
    await seedVideo("old1", 1);
    const fetchPage = pages({ "UU:first": { videos: [video("old1", 1)], nextPageToken: "p2" } });
    await expect(runCatchupStep(deps(fetchPage), task)).resolves.toBe("done");
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("最大ページ数で打ち切る", async () => {
    const fetchPage = pages({
      "UU:first": { videos: [video("g1", 1)], nextPageToken: "p2" },
      "UU:p2": { videos: [video("g2", 2)], nextPageToken: "p3" },
    });
    await expect(runCatchupStep(deps(fetchPage, { maxPages: 2 }), task)).resolves.toBe("done");
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(await doc("videos/g2")).toBeDefined();
  });

  it("過去動画を取り込み中・誰も登録していないチャンネルは何もしない", async () => {
    const fetchPage = pages({});
    await db.doc("channels/UC1").update({ backfillStatus: "running" });
    await expect(runCatchupStep(deps(fetchPage), task)).resolves.toBe("skipped");
    await db.doc("channels/UC1").update({ backfillStatus: "done", subscriberCount: 0 });
    await expect(runCatchupStep(deps(fetchPage), task)).resolves.toBe("skipped");
    await expect(runCatchupStep(deps(fetchPage), { ...task, channelId: "UC404" })).resolves.toBe("skipped");
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("今日の枠が残っていなければ、上限が戻る時刻に登録し直す", async () => {
    await db.doc(`quotaUsage/${pacificDate(NOW)}`).set({ backfillUnits: 8000 });
    const fetchPage = pages({});
    const d = deps(fetchPage);
    await expect(runCatchupStep(d, task)).resolves.toBe("waiting_quota");
    expect(d.enqueue).toHaveBeenCalledWith(task, nextQuotaReset(NOW));
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("何も補わないうちに YouTube の上限に達したら、上限が戻る時刻に登録し直し、今日の枠を使い切ったことにする", async () => {
    const d = deps(pages({ "UU:first": new QuotaExceededError() }));
    await expect(runCatchupStep(d, task)).resolves.toBe("waiting_quota");
    expect(d.enqueue).toHaveBeenCalledWith(task, nextQuotaReset(NOW));
    expect(await usedUnits()).toBe(8000);
  });

  it("何も補わないうちの一時的な失敗は例外にして再試行させ、確保したユニットを戻す", async () => {
    const d = deps(pages({ "UU:first": new UpstreamError("HTTP 503", 503) }));
    await expect(runCatchupStep(d, task)).rejects.toThrow("HTTP 503");
    expect(await usedUnits()).toBe(0);
  });

  it("途中まで補ったあとの失敗・直らない失敗は、そこで終える", async () => {
    const fetchPage = pages({
      "UU:first": { videos: [video("g1", 1)], nextPageToken: "p2" },
      "UU:p2": new UpstreamError("HTTP 503", 503),
    });
    const d = deps(fetchPage);
    await expect(runCatchupStep(d, task)).resolves.toBe("done");
    expect(await doc("videos/g1")).toBeDefined();
    expect(d.enqueue).not.toHaveBeenCalled();

    const d2 = deps(pages({ "UU:first": new UpstreamError("HTTP 400", 400) }));
    await expect(runCatchupStep(d2, task)).resolves.toBe("done");
  });

  it("途中まで補ったあとに上限に達したら、そこで終え、今日の枠を使い切ったことにする", async () => {
    const d = deps(pages({ "UU:first": { videos: [video("g1", 1)] }, "UUSH:first": new QuotaExceededError() }));
    await expect(runCatchupStep(d, task)).resolves.toBe("done");
    expect(d.enqueue).not.toHaveBeenCalled();
    expect(await usedUnits()).toBe(8000);
  });
});
