import { describe, expect, it } from "vitest";
import {
  BackendError,
  backendErrorMessage,
  backfillLabel,
  backfillSummary,
  chunk,
  formatPublished,
  linkResultMessage,
  sortSubscriptions,
  youtubeWatchUrl,
  type ChannelProgress,
} from "./services";

describe("linkResultMessage", () => {
  it("連携の結果ごとにメッセージを返す", () => {
    expect(linkResultMessage("ok")).toEqual({ tone: "info", text: "YouTube と連携しました。" });
    for (const result of ["sync_failed", "cancelled", "invalid", "failed"]) {
      expect(linkResultMessage(result)?.tone).toBe("error");
    }
  });

  it("結果がない・不明なら null", () => {
    expect(linkResultMessage(null)).toBeNull();
    expect(linkResultMessage("weird")).toBeNull();
  });
});

describe("backendErrorMessage", () => {
  it("失敗の種類ごとにメッセージを返す", () => {
    expect(backendErrorMessage(new BackendError("relink_required"))).toContain("連携が切れています");
    expect(backendErrorMessage(new BackendError("quota_exceeded"))).toContain("利用上限");
    expect(backendErrorMessage(new BackendError("unauthenticated"))).toContain("ログイン");
    expect(backendErrorMessage(new Error("other"))).toContain("時間をおいて");
  });
});

describe("backfillLabel / backfillSummary", () => {
  const p = (channelId: string, status: ChannelProgress["status"], videoCount = 0, resumeAt: Date | null = null) => ({
    channelId,
    status,
    videoCount,
    resumeAt,
  });

  it("状態ごとの短い文", () => {
    expect(backfillLabel(undefined)).toBe("");
    expect(backfillLabel(p("a", "pending"))).toBe("取り込み待ち");
    expect(backfillLabel(p("a", "running", 1200))).toBe("取り込み中（1,200 本）");
    expect(backfillLabel(p("a", "done", 3))).toBe("3 本");
    expect(backfillLabel(p("a", "error"))).toBe("取り込みに失敗しました");
    expect(backfillLabel(p("a", "waiting_quota", 5))).toBe("1 日の上限のため明日再開（5 本）");
    expect(backfillLabel(p("a", "waiting_quota", 5, new Date(2026, 11, 4, 17, 5)))).toMatch(/12\/4.*17:05 に再開（5 本）/);
  });

  it("全体の進み具合（完了数・失敗数・合計本数）", () => {
    const progress = new Map([
      ["a", p("a", "done", 10)],
      ["b", p("b", "running", 5)],
      ["c", p("c", "error")],
    ]);
    expect(backfillSummary(["a", "b", "c", "d"], progress)).toBe("過去動画の取り込み: 1 / 4 チャンネル完了、失敗 1（計 15 本）");
    expect(backfillSummary(["a"], progress)).toBe("過去動画の取り込みはすべて完了しています（計 10 本）。");
    expect(backfillSummary([], progress)).toBeNull();
  });
});

describe("chunk", () => {
  it("指定した数ずつに分ける", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 30)).toEqual([]);
    expect(chunk(Array.from({ length: 61 }, (_, i) => i), 30).map((c) => c.length)).toEqual([30, 30, 1]);
  });
});

describe("sortSubscriptions", () => {
  const items = [
    { channelId: "a", channelTitle: "いろは", thumbnailUrl: "", position: 2 },
    { channelId: "b", channelTitle: "あいう", thumbnailUrl: "", position: null },
    { channelId: "c", channelTitle: "かきく", thumbnailUrl: "", position: 0 },
    { channelId: "d", channelTitle: "ABC", thumbnailUrl: "" },
  ];

  it("YouTube と同じ順。並び順が分からないものは最後に名前順", () => {
    expect(sortSubscriptions(items, "youtube").map((i) => i.channelId)).toEqual(["c", "a", "d", "b"]);
  });

  it("名前順", () => {
    expect(sortSubscriptions(items, "name").map((i) => i.channelId)).toEqual(["d", "b", "a", "c"]);
  });

  it("元の配列は変えない", () => {
    sortSubscriptions(items, "name");
    expect(items[0].channelId).toBe("a");
  });
});

describe("formatPublished / youtubeWatchUrl", () => {
  const now = new Date(2026, 11, 3, 18, 0);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it("経過時間に応じた短い文", () => {
    expect(formatPublished(ago(0), now)).toBe("たった今");
    expect(formatPublished(ago(59), now)).toBe("59 分前");
    expect(formatPublished(ago(60), now)).toBe("1 時間前");
    expect(formatPublished(ago(60 * 24), now)).toBe("1 日前");
    expect(formatPublished(ago(60 * 24 * 6), now)).toBe("6 日前");
    expect(formatPublished(new Date(2026, 0, 2, 9, 0), now)).toBe("2026/1/2");
  });

  it("YouTube の視聴ページの URL", () => {
    expect(youtubeWatchUrl("abc_DEF-123")).toBe("https://www.youtube.com/watch?v=abc_DEF-123");
  });
});
