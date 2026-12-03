import { describe, expect, it, vi } from "vitest";
import { handleHealth } from "./health.js";

describe("handleHealth", () => {
  it("GET には ok と現在時刻を返す", () => {
    const result = handleHealth("GET", () => new Date("2026-12-03T00:00:00.000Z"));
    expect(result).toEqual({
      status: 200,
      body: { ok: true, time: "2026-12-03T00:00:00.000Z" },
    });
  });

  it("GET 以外は 405 で拒否する", () => {
    const result = handleHealth("POST");
    expect(result.status).toBe(405);
    expect(result.headers).toEqual({ Allow: "GET" });
    expect(result.body).toEqual({ ok: false, error: "method_not_allowed" });
  });

  it("想定外のエラーでは 500 を返し、ログに残す", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = handleHealth("GET", () => {
      throw new Error("clock broken");
    });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ ok: false, error: "internal_error" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
