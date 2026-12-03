import { describe, expect, it } from "vitest";
import { isCleanupTask, parseChannelTask } from "./tasks.js";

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
});
