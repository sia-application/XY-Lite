import { describe, expect, it } from "vitest";
import { fetchHealth } from "./api";

function respond(status: number, body: unknown): typeof fetch {
  return async () => new Response(JSON.stringify(body), { status });
}

describe("fetchHealth", () => {
  it("正常な応答を返す", async () => {
    const health = await fetchHealth(respond(200, { ok: true, time: "2026-12-03T00:00:00.000Z" }));
    expect(health.time).toBe("2026-12-03T00:00:00.000Z");
  });

  it("HTTP エラーでは例外を投げる", async () => {
    await expect(fetchHealth(respond(500, { ok: false }))).rejects.toThrow("HTTP 500");
  });

  it("形の違う応答では例外を投げる", async () => {
    await expect(fetchHealth(respond(200, { hello: "world" }))).rejects.toThrow("unexpected response");
  });
});
