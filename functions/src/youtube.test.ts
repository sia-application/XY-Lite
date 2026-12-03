import { describe, expect, it, vi } from "vitest";
import { QuotaExceededError, RelinkRequiredError, UpstreamError } from "./errors.js";
import { listSubscriptions, uploadsPlaylistId } from "./youtube.js";

function item(channelId: string, title = channelId) {
  return { snippet: { title, resourceId: { channelId }, thumbnails: { default: { url: `https://img/${channelId}` } } } };
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

describe("listSubscriptions", () => {
  it("複数ページをたどってすべて取得する", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [item("UC1"), item("UC2")], nextPageToken: "p2" }))
      .mockResolvedValueOnce(jsonResponse(200, { items: [item("UC3"), { snippet: {} }] }));
    const subs = await listSubscriptions("token", fetchImpl);
    expect(subs.map((s) => s.channelId)).toEqual(["UC1", "UC2", "UC3"]);
    expect(subs[0]).toEqual({ channelId: "UC1", title: "UC1", thumbnailUrl: "https://img/UC1" });
    expect(String(fetchImpl.mock.calls[1][0])).toContain("pageToken=p2");
    expect(fetchImpl.mock.calls[0][1]).toEqual({ headers: { Authorization: "Bearer token" } });
  });

  it("登録が 0 件なら空配列", async () => {
    await expect(listSubscriptions("t", async () => jsonResponse(200, {}))).resolves.toEqual([]);
  });

  it("401 は再連携が必要", async () => {
    await expect(listSubscriptions("t", async () => jsonResponse(401, {}))).rejects.toBeInstanceOf(RelinkRequiredError);
  });

  it("上限超過は QuotaExceededError", async () => {
    const body = { error: { errors: [{ reason: "quotaExceeded" }] } };
    await expect(listSubscriptions("t", async () => jsonResponse(403, body))).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("その他のエラーは UpstreamError", async () => {
    const body = { error: { errors: [{ reason: "subscriptionForbidden" }] } };
    await expect(listSubscriptions("t", async () => jsonResponse(403, body))).rejects.toBeInstanceOf(UpstreamError);
    await expect(listSubscriptions("t", async () => new Response("x", { status: 500 }))).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });
});

describe("uploadsPlaylistId", () => {
  it("UC で始まるチャンネル ID を UU に置き換える", () => {
    expect(uploadsPlaylistId("UCabc")).toBe("UUabc");
    expect(uploadsPlaylistId("HCabc")).toBe("HCabc");
  });
});
