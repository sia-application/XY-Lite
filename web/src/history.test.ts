import { afterEach, describe, expect, it } from "vitest";
import { clearHistoryLayers } from "./history";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("clearHistoryLayers（読み込み直したとき）", () => {
  it("前に開いていた画面の印が残っていれば消す", () => {
    window.history.replaceState({ xyLiteView: "channels", xyLitePlayer: "v1" }, "");
    clearHistoryLayers();
    expect(window.history.state).toBeNull();
  });

  it("印がなければ何もしない", () => {
    window.history.replaceState({ other: 1 }, "");
    clearHistoryLayers();
    expect(window.history.state).toEqual({ other: 1 });
  });
});
