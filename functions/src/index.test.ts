import { HttpsError } from "firebase-functions/v2/https";
import { describe, expect, it, vi } from "vitest";
import { QuotaExceededError, RelinkRequiredError, UpstreamError } from "./errors.js";
import { health, parseBackfillTask, toHttpsError } from "./index.js";

function fakeResponse() {
  const res = {
    set: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  };
  res.set.mockReturnValue(res);
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

describe("health (HTTP)", () => {
  it("GET に 200 と JSON で応答する", async () => {
    const res = fakeResponse();
    await health({ method: "GET" } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(res.set).not.toHaveBeenCalled();
  });

  it("GET 以外には Allow ヘッダー付きの 405 で応答する", async () => {
    const res = fakeResponse();
    await health({ method: "DELETE" } as never, res as never);
    expect(res.set).toHaveBeenCalledWith({ Allow: "GET" });
    expect(res.status).toHaveBeenCalledWith(405);
  });
});

describe("toHttpsError", () => {
  it("再連携が必要・上限超過・その他を画面向けの種類に変換する", () => {
    expect(toHttpsError(new RelinkRequiredError())).toMatchObject({ code: "failed-precondition", message: "relink_required" });
    expect(toHttpsError(new QuotaExceededError())).toMatchObject({ code: "resource-exhausted", message: "quota_exceeded" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(toHttpsError(new UpstreamError("boom", 500))).toMatchObject({ code: "unavailable" });
    log.mockRestore();
  });

  it("HttpsError はそのまま返す", () => {
    const error = new HttpsError("unauthenticated", "x");
    expect(toHttpsError(error)).toBe(error);
  });
});

describe("parseBackfillTask", () => {
  it("正しい形のタスクだけ受け付ける", () => {
    expect(parseBackfillTask({ channelId: "UC_a-1", cursor: null })).toEqual({ channelId: "UC_a-1", cursor: null });
    expect(parseBackfillTask({ channelId: "UC1", cursor: "p2" })).toEqual({ channelId: "UC1", cursor: "p2" });
    expect(parseBackfillTask(null)).toBeNull();
    expect(parseBackfillTask("UC1")).toBeNull();
    expect(parseBackfillTask({ channelId: "../x", cursor: null })).toBeNull();
    expect(parseBackfillTask({ channelId: "UC1", cursor: 3 })).toBeNull();
    expect(parseBackfillTask({ cursor: null })).toBeNull();
  });
});
