import { describe, expect, it } from "vitest";
import { diffSubscriptions } from "./sync.js";

const sub = (channelId: string) => ({ channelId, title: channelId, thumbnailUrl: "" });

describe("diffSubscriptions", () => {
  it("追加・継続・解除を分ける", () => {
    const diff = diffSubscriptions(["A", "B"], [sub("B"), sub("C")]);
    expect(diff.added.map((s) => s.channelId)).toEqual(["C"]);
    expect(diff.kept.map((s) => s.channelId)).toEqual(["B"]);
    expect(diff.removed).toEqual(["A"]);
  });

  it("変化がなければ追加も解除もない", () => {
    const diff = diffSubscriptions(["A"], [sub("A")]);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
  });

  it("同じチャンネルが重複して返っても 1 件として扱う", () => {
    const diff = diffSubscriptions([], [sub("A"), sub("A")]);
    expect(diff.added).toHaveLength(1);
  });

  it("YouTube 側がすべて解除されたら全件解除", () => {
    expect(diffSubscriptions(["A", "B"], []).removed).toEqual(["A", "B"]);
  });
});
