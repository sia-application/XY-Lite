import { describe, expect, it } from "vitest";
import { BackendError, backendErrorMessage, linkResultMessage } from "./services";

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
