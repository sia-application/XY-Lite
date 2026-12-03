import { describe, expect, it } from "vitest";
import { parseVideoIds } from "./videoCheck.js";
import { MAX_IDS_PER_VIDEOS_CALL, VIDEO_ID_PATTERN } from "./youtube.js";

const parse = (data: unknown) => parseVideoIds(data, VIDEO_ID_PATTERN, MAX_IDS_PER_VIDEOS_CALL);

describe("parseVideoIds", () => {
  it("11 文字の動画 ID の配列（50 個まで）だけ受け付け、重複を除く", () => {
    expect(parse({ videoIds: ["abc_DEF-123", "abc_DEF-123", "zzzzzzzzzzz"] })).toEqual(["abc_DEF-123", "zzzzzzzzzzz"]);
    expect(parse({ videoIds: Array.from({ length: 50 }, () => "aaaaaaaaaaa") })).toEqual(["aaaaaaaaaaa"]);
  });

  it("形式が違う・空・多すぎる場合は null", () => {
    expect(parse(null)).toBeNull();
    expect(parse({})).toBeNull();
    expect(parse({ videoIds: [] })).toBeNull();
    expect(parse({ videoIds: "aaaaaaaaaaa" })).toBeNull();
    expect(parse({ videoIds: ["short"] })).toBeNull();
    expect(parse({ videoIds: ["aaaaaaaaaa/"] })).toBeNull();
    expect(parse({ videoIds: [1] })).toBeNull();
    expect(parse({ videoIds: Array.from({ length: 51 }, () => "aaaaaaaaaaa") })).toBeNull();
  });
});
