import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatchupTask } from "./catchup.js";
import {
  checkChannels,
  refreshAllChannels,
  refreshForUser,
  RSS_SIZE,
  type ChannelState,
  type NewVideosDeps,
} from "./newVideos.js";
import type { RssEntry } from "./rss.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";

const db = hasEmulator ? testDb() : (undefined as never);
const NOW = new Date("2026-12-03T09:00:00Z");
const minutesAgo = (m: number) => Timestamp.fromMillis(NOW.getTime() - m * 60_000);

function entry(videoId: string, hour: number): RssEntry {
  return { videoId, title: `title ${videoId}`, publishedAt: new Date(Date.UTC(2026, 11, 3, hour)) };
}

/** RSS の応答。キーはチャンネル ID か再生リスト ID（UUSH- / UULV-）。値が Error なら失敗、ないキーは 404（null）。 */
function feeds(map: Record<string, RssEntry[] | Error>) {
  return vi.fn<(url: string) => Promise<RssEntry[] | null>>(async (url: string) => {
    const id = new URL(url).searchParams.get("channel_id") ?? new URL(url).searchParams.get("playlist_id") ?? "";
    const value = map[id];
    if (value instanceof Error) throw value;
    return value ?? null;
  });
}

function deps(fetchFeed: NewVideosDeps["fetchFeed"]) {
  const enqueueCatchup = vi.fn<(task: CatchupTask) => Promise<void>>(async () => {});
  return { db, fetchFeed, enqueueCatchup, now: () => NOW } satisfies NewVideosDeps;
}

async function seedChannel(channelId: string, extra: Record<string, unknown> = {}) {
  await db.doc(`channels/${channelId}`).set({
    title: channelId,
    uploadsPlaylistId: `UU-${channelId}`,
    subscriberCount: 1,
    backfillStatus: "done",
    videoCount: 10,
    ...extra,
  });
}

async function seedVideo(videoId: string, channelId = "UC1", kind = "video") {
  await db.doc(`videos/${videoId}`).set({
    channelId,
    title: `saved ${videoId}`,
    thumbnailUrl: "https://img/old",
    publishedAt: Timestamp.fromDate(new Date("2026-11-01T00:00:00Z")),
    kind,
  });
}

const channel = async (id = "UC1") => (await db.doc(`channels/${id}`).get()).data() ?? {};
const video = async (id: string) => (await db.doc(`videos/${id}`).get()).data();

async function refreshAll(d: NewVideosDeps) {
  return refreshAllChannels(d);
}

describe.skipIf(!hasEmulator)("新着の確認（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("新しい動画だけを種類つきで保存し、保存済みの動画は書き換えない", async () => {
    await seedChannel("UC1", { rssVideoIds: ["old1"] });
    await seedVideo("old1");
    await seedVideo("saved2");
    const fetchFeed = feeds({
      UC1: [
        entry("new-short", 12),
        entry("new-live", 11),
        entry("new-video", 10),
        entry("saved2", 9),
        entry("old1", 8),
      ],
      "UUSH-UC1": [entry("new-short", 12)],
      "UULV-UC1": [entry("new-live", 11)],
    });
    const d = deps(fetchFeed);

    await expect(refreshAll(d)).resolves.toEqual({ checked: 1, skipped: 0, failed: 0, added: 3 });
    expect(await video("new-short")).toMatchObject({
      channelId: "UC1",
      kind: "short",
      title: "title new-short",
      thumbnailUrl: "https://i.ytimg.com/vi/new-short/mqdefault.jpg",
    });
    expect((await video("new-short"))?.publishedAt.toDate()).toEqual(new Date(Date.UTC(2026, 11, 3, 12)));
    expect(await video("new-live")).toMatchObject({ kind: "live" });
    expect(await video("new-video")).toMatchObject({ kind: "video" });
    expect(await video("saved2")).toMatchObject({ title: "saved saved2", thumbnailUrl: "https://img/old" });

    const c = await channel();
    expect(c.rssVideoIds).toEqual(["new-short", "new-live", "new-video", "saved2", "old1"]);
    expect((c.lastRssCheckedAt as Timestamp).toDate()).toEqual(NOW);
    expect(c.videoCount).toBe(13);
    expect(d.enqueueCatchup).not.toHaveBeenCalled();
  });

  it("前回と同じ 15 本なら、確かめた時刻だけ記録し、動画もショート・ライブ配信の RSS も読まない", async () => {
    await seedChannel("UC1", { rssVideoIds: ["a", "b"] });
    const fetchFeed = feeds({ UC1: [entry("a", 2), entry("b", 1)] });
    const getAll = vi.spyOn(db, "getAll");

    await expect(refreshAll(deps(fetchFeed))).resolves.toMatchObject({ checked: 1, added: 0 });
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect(getAll).not.toHaveBeenCalled();
    expect((await channel()).lastRssCheckedAt.toDate()).toEqual(NOW);
    getAll.mockRestore();
  });

  it("新しい動画がなければ（並びが変わっただけ・保存済み）、ショート・ライブ配信の RSS は読まない", async () => {
    await seedChannel("UC1", { rssVideoIds: ["a"] });
    await seedVideo("a");
    await seedVideo("b");
    const fetchFeed = feeds({ UC1: [entry("b", 2), entry("a", 1)] });

    await expect(refreshAll(deps(fetchFeed))).resolves.toMatchObject({ added: 0 });
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect((await channel()).rssVideoIds).toEqual(["b", "a"]);
  });

  it("10 分以内に確かめたチャンネルは飛ばす", async () => {
    await seedChannel("UC1", { lastRssCheckedAt: minutesAgo(5) });
    await seedChannel("UC2", { lastRssCheckedAt: minutesAgo(11) });
    const fetchFeed = feeds({ UC2: [] });

    await expect(refreshAll(deps(fetchFeed))).resolves.toEqual({ checked: 1, skipped: 1, failed: 0, added: 0 });
    expect(fetchFeed).toHaveBeenCalledTimes(1);
  });

  it("定期実行は誰かが登録しているチャンネルだけを確かめる", async () => {
    await seedChannel("UC1");
    await seedChannel("UC2", { subscriberCount: 0 });
    const fetchFeed = feeds({ UC1: [] });

    await expect(refreshAll(deps(fetchFeed))).resolves.toMatchObject({ checked: 1 });
    expect(fetchFeed).toHaveBeenCalledWith("https://www.youtube.com/feeds/videos.xml?channel_id=UC1");
  });

  it("過去動画を取り込み中のチャンネルは、新着を保存するが本数を増やさず、補完もしない", async () => {
    await seedChannel("UC1", { backfillStatus: "running", videoCount: 100 });
    const all = Array.from({ length: RSS_SIZE }, (_, i) => entry(`n${i}`, 20 - i));
    const d = deps(feeds({ UC1: all }));

    await expect(refreshAll(d)).resolves.toMatchObject({ added: RSS_SIZE });
    expect((await channel()).videoCount).toBe(100);
    expect(d.enqueueCatchup).not.toHaveBeenCalled();
  });

  it("取り込み済みのチャンネルで 15 本すべてが新しければ、一番古い動画より前を補うタスクを登録する", async () => {
    await seedChannel("UC1", { rssVideoIds: ["old"] });
    const all = Array.from({ length: RSS_SIZE }, (_, i) => entry(`n${i}`, 20 - i));
    const d = deps(feeds({ UC1: all }));

    await refreshAll(d);
    expect(d.enqueueCatchup).toHaveBeenCalledWith({
      channelId: "UC1",
      action: "catchup",
      before: new Date(Date.UTC(2026, 11, 3, 6)).toISOString(),
    });
  });

  it("15 本未満のチャンネル（動画が少ない）は、すべて新しくても補完しない。補完の登録の失敗は無視する", async () => {
    await seedChannel("UC1");
    await seedChannel("UC2");
    const d = deps(
      feeds({
        UC1: [entry("a", 2), entry("b", 1)],
        UC2: Array.from({ length: RSS_SIZE }, (_, i) => entry(`m${i}`, 20 - i)),
      }),
    );
    d.enqueueCatchup.mockRejectedValue(new Error("queue down"));

    await expect(refreshAll(d)).resolves.toMatchObject({ failed: 0, added: 2 + RSS_SIZE });
    expect(d.enqueueCatchup).toHaveBeenCalledTimes(1);
    expect(d.enqueueCatchup).toHaveBeenCalledWith(expect.objectContaining({ channelId: "UC2" }));
  });

  it("1 チャンネルの RSS が失敗・見つからなくても、ほかのチャンネルは続け、失敗したチャンネルの記録は変えない", async () => {
    await seedChannel("UC1", { rssVideoIds: ["x"] });
    await seedChannel("UC2");
    await seedChannel("UC3");
    const fetchFeed = feeds({ UC1: new Error("HTTP 500"), UC3: [entry("c", 1)] });

    await expect(refreshAll(deps(fetchFeed))).resolves.toEqual({ checked: 3, skipped: 0, failed: 2, added: 1 });
    expect(await channel("UC1")).toMatchObject({ rssVideoIds: ["x"] });
    expect((await channel("UC1")).lastRssCheckedAt).toBeUndefined();
    expect((await channel("UC2")).lastRssCheckedAt).toBeUndefined();
    expect(await video("c")).toBeDefined();
  });

  it("ショート・ライブ配信の RSS が失敗したら、種類を誤らないよう何も保存しない", async () => {
    await seedChannel("UC1");
    const fetchFeed = feeds({ UC1: [entry("a", 1)], "UULV-UC1": new Error("timeout") });

    await expect(refreshAll(deps(fetchFeed))).resolves.toMatchObject({ failed: 1, added: 0 });
    expect(await video("a")).toBeUndefined();
    expect((await channel()).rssVideoIds).toBeUndefined();
  });

  it("同じ動画を別の確認が先に保存していたら、数えない", async () => {
    await seedChannel("UC1", { videoCount: 5 });
    const fetchFeed = feeds({ UC1: [entry("a", 2), entry("b", 1)] });
    // ショートの RSS を読んでいる間に、別の確認が a を保存した
    fetchFeed.mockImplementation(async (url: string) => {
      if (url.includes("UUSH")) await seedVideo("a");
      return url.includes("channel_id") ? [entry("a", 2), entry("b", 1)] : null;
    });

    await expect(refreshAll(deps(fetchFeed))).resolves.toMatchObject({ added: 1 });
    expect((await channel()).videoCount).toBe(6);
  });

  it("deadline を過ぎたら新しく確かめ始めず、残りを飛ばした数に入れる", async () => {
    await seedChannel("UC1");
    await seedChannel("UC2");
    const states: ChannelState[] = ["UC1", "UC2"].map((channelId) => ({
      channelId,
      status: "done",
      uploadsId: `UU-${channelId}`,
      rssVideoIds: null,
      lastRssCheckedAt: null,
    }));
    const fetchFeed = feeds({ UC1: [], UC2: [] });

    const summary = await checkChannels(deps(fetchFeed), states, {
      deadline: new Date(Date.now() - 1),
      concurrency: 1,
    });
    expect(summary).toEqual({ checked: 0, skipped: 2, failed: 0, added: 0 });
    expect(fetchFeed).not.toHaveBeenCalled();
  });
});

describe.skipIf(!hasEmulator)("利用者の新着の確認（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await db.doc("users/u1").set({ youtubeLinked: true });
    await db.doc("users/u1/subscriptions/UC1").set({ channelTitle: "c1" });
    await db.doc("users/u1/subscriptions/UC2").set({ channelTitle: "c2" });
    await seedChannel("UC1");
    await seedChannel("UC2", { subscriberCount: 0 });
    await seedChannel("UC9");
  });

  it("自分の登録チャンネルだけを確かめ、確かめた時刻を記録する", async () => {
    const fetchFeed = feeds({ UC1: [entry("a", 1)] });
    await expect(refreshForUser(deps(fetchFeed), "u1", { force: false })).resolves.toMatchObject({
      checked: 1,
      added: 1,
    });
    expect(fetchFeed.mock.calls.map(([url]) => url).filter((u) => u.includes("channel_id"))).toEqual([
      "https://www.youtube.com/feeds/videos.xml?channel_id=UC1",
    ]);
    expect(((await db.doc("users/u1").get()).get("lastFeedRefreshAt") as Timestamp).toDate()).toEqual(NOW);
  });

  it("アプリを開いたときは 30 分以内に確かめていれば何もしないが、「更新」では確かめる", async () => {
    await db.doc("users/u1").set({ lastFeedRefreshAt: minutesAgo(20) }, { merge: true });
    const fetchFeed = feeds({ UC1: [] });

    await expect(refreshForUser(deps(fetchFeed), "u1", { force: false })).resolves.toMatchObject({ checked: 0 });
    expect(fetchFeed).not.toHaveBeenCalled();

    await expect(refreshForUser(deps(fetchFeed), "u1", { force: true })).resolves.toMatchObject({ checked: 1 });

    await db.doc("users/u1").set({ lastFeedRefreshAt: minutesAgo(31) }, { merge: true });
    await db.doc("channels/UC1").update({ lastRssCheckedAt: minutesAgo(60) });
    await expect(refreshForUser(deps(fetchFeed), "u1", { force: false })).resolves.toMatchObject({ checked: 1 });
  });

  it("登録チャンネルがなければ何もしない", async () => {
    const fetchFeed = feeds({});
    await expect(refreshForUser(deps(fetchFeed), "u2", { force: true })).resolves.toEqual({
      checked: 0,
      skipped: 0,
      failed: 0,
      added: 0,
    });
    expect(fetchFeed).not.toHaveBeenCalled();
  });
});
