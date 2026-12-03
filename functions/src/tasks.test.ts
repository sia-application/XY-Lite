import { describe, expect, it } from "vitest";
import { isCatchupTask, isCleanupTask, parseChannelTask } from "./tasks.js";

describe("parseChannelTask", () => {
  it("取り込みタスクと削除タスクの正しい形だけ受け付ける", () => {
    expect(parseChannelTask({ channelId: "UC_a-1", cursor: null })).toEqual({ channelId: "UC_a-1", cursor: null });
    expect(parseChannelTask({ channelId: "UC1", cursor: "p2" })).toEqual({ channelId: "UC1", cursor: "p2" });
    expect(parseChannelTask({ channelId: "UC1", action: "delete" })).toEqual({ channelId: "UC1", action: "delete" });
    expect(parseChannelTask({ channelId: "UC1", action: "drop" })).toBeNull();
    expect(parseChannelTask(null)).toBeNull();
    expect(parseChannelTask("UC1")).toBeNull();
    expect(parseChannelTask({ channelId: "../x", cursor: null })).toBeNull();
    expect(parseChannelTask({ channelId: "UC1", cursor: 3 })).toBeNull();
    expect(parseChannelTask({ cursor: null })).toBeNull();
  });

  it("削除タスクを見分ける", () => {
    expect(isCleanupTask({ channelId: "UC1", action: "delete" })).toBe(true);
    expect(isCleanupTask({ channelId: "UC1", cursor: null })).toBe(false);
  });

  it("補完タスクは日時の before があるときだけ受け付け、見分けられる", () => {
    const before = "2026-12-01T00:00:00.000Z";
    expect(parseChannelTask({ channelId: "UC1", action: "catchup", before })).toEqual({
      channelId: "UC1",
      action: "catchup",
      before,
    });
    expect(parseChannelTask({ channelId: "UC1", action: "catchup" })).toBeNull();
    expect(parseChannelTask({ channelId: "UC1", action: "catchup", before: "yesterday" })).toBeNull();
    expect(isCatchupTask({ channelId: "UC1", action: "catchup", before })).toBe(true);
    expect(isCatchupTask({ channelId: "UC1", action: "delete" })).toBe(false);
    expect(isCleanupTask({ channelId: "UC1", action: "catchup", before })).toBe(false);
  });
});
