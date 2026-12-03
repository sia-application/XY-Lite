import { describe, expect, it, vi } from "vitest";
import { compareVideos, FeedLoader, type FetchGroup } from "./feed";
import type { FeedVideo } from "./services";

function video(videoId: string, channelId: string, minutes: number): FeedVideo {
  return { videoId, channelId, title: videoId, thumbnailUrl: "", publishedAt: new Date(Date.UTC(2026, 0, 1, 0, minutes)) };
}

/** Firestore の代わり: チャンネルの動画を新しい順に並べ、after（最後に返した動画の位置）の続きから返す。 */
function memoryFetch(all: FeedVideo[]) {
  return vi.fn<FetchGroup>(async (channelIds, after, limit) => {
    const sorted = all.filter((v) => channelIds.includes(v.channelId)).sort(compareVideos);
    const start = typeof after === "number" ? after + 1 : 0;
    const videos = sorted.slice(start, start + limit);
    return { videos, last: videos.length ? start + videos.length - 1 : null };
  });
}

const ids = (videos: FeedVideo[]) => videos.map((v) => v.videoId);

describe("compareVideos", () => {
  it("新しい順。同じ公開日時なら動画 ID の大きい順", () => {
    const a = video("a", "c", 1);
    const b = video("b", "c", 2);
    const c = video("c", "c", 2);
    expect([a, b, c].sort(compareVideos).map((v) => v.videoId)).toEqual(["c", "b", "a"]);
    expect(compareVideos(a, a)).toBe(0);
  });
});

describe("FeedLoader", () => {
  it("複数グループの動画を新しい順に混ぜ、ページごとに返す", async () => {
    // 31 チャンネル → 2 グループ（30 + 1）
    const channels = Array.from({ length: 31 }, (_, i) => `UC${i}`);
    const all = channels.flatMap((ch, i) => [video(`${ch}-a`, ch, i * 2), video(`${ch}-b`, ch, i * 2 + 1)]);
    const fetchGroup = memoryFetch(all);
    const loader = new FeedLoader(fetchGroup, channels, 5);

    const page1 = await loader.nextPage();
    expect(ids(page1)).toEqual(["UC30-b", "UC30-a", "UC29-b", "UC29-a", "UC28-b"]);
    expect(fetchGroup.mock.calls.map((c) => c[0].length).sort()).toEqual([1, 30]);

    const rest: FeedVideo[] = [];
    while (loader.hasMore) rest.push(...(await loader.nextPage()));
    const everything = [...page1, ...rest];
    expect(everything).toHaveLength(62);
    expect(new Set(ids(everything)).size).toBe(62);
    expect(ids(everything)).toEqual(ids([...all].sort(compareVideos)));
  });

  it("手元の分が尽きたグループだけ続きを問い合わせる", async () => {
    const channels = Array.from({ length: 60 }, (_, i) => `UC${i}`);
    // グループ 1（UC0〜29）は新しい動画が多く、グループ 2（UC30〜59）は古い 1 本だけ
    const all = [
      ...Array.from({ length: 6 }, (_, i) => video(`new${i}`, "UC0", 100 + i)),
      video("old", "UC30", 1),
    ];
    const fetchGroup = memoryFetch(all);
    const loader = new FeedLoader(fetchGroup, channels, 2);
    expect(ids(await loader.nextPage())).toEqual(["new5", "new4"]);
    expect(fetchGroup).toHaveBeenCalledTimes(2);
    expect(ids(await loader.nextPage())).toEqual(["new3", "new2"]);
    expect(fetchGroup).toHaveBeenCalledTimes(3);
    expect(fetchGroup.mock.calls[2][0]).toContain("UC0");
    expect(ids(await loader.nextPage())).toEqual(["new1", "new0"]);
    expect(ids(await loader.nextPage())).toEqual(["old"]);
    expect(loader.hasMore).toBe(false);
    await expect(loader.nextPage()).resolves.toEqual([]);
  });

  it("登録チャンネルが 0 件なら何も問い合わせない", async () => {
    const fetchGroup = memoryFetch([]);
    const loader = new FeedLoader(fetchGroup, []);
    expect(loader.hasMore).toBe(false);
    await expect(loader.nextPage()).resolves.toEqual([]);
    expect(fetchGroup).not.toHaveBeenCalled();
  });

  it("読み込みが途中で失敗しても、取り出した動画を失わずに続きから再試行できる", async () => {
    const all = [video("a", "UC1", 3), video("b", "UC1", 2), video("c", "UC1", 1)];
    const ok = memoryFetch(all);
    let fail = false;
    const fetchGroup = vi.fn<FetchGroup>(async (...args) => {
      if (fail) throw new Error("offline");
      return ok(...args);
    });
    const loader = new FeedLoader(fetchGroup, ["UC1"], 2);
    expect(ids(await loader.nextPage())).toEqual(["a", "b"]);
    fail = true;
    // 3 本目を取り出したあと、続きの問い合わせで失敗する
    await expect(loader.nextPage()).rejects.toThrow("offline");
    fail = false;
    expect(ids(await loader.nextPage())).toEqual(["c"]);
  });

  it("削除された動画は、まだ表示していない分からも取り除く", async () => {
    // 2 グループ。1 ページ目を出した時点で、別グループの "b" は先読みされて手元にある
    const channels = Array.from({ length: 31 }, (_, i) => `UC${i}`);
    const all = [video("a", "UC0", 3), video("b", "UC30", 2), video("c", "UC0", 1)];
    const loader = new FeedLoader(memoryFetch(all), channels, 1);
    expect(ids(await loader.nextPage())).toEqual(["a"]);
    loader.remove(new Set(["b"]));
    expect(ids(await loader.nextPage())).toEqual(["c"]);
  });
});
