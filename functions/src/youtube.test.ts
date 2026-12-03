import { describe, expect, it, vi } from "vitest";
import { isRetryable, QuotaExceededError, RelinkRequiredError, UpstreamError } from "./errors.js";
import { fetchUploadsPage, listAvailableVideoIds, listSubscriptions, livePlaylistId, shortsPlaylistId, uploadsPlaylistId } from "./youtube.js";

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
    expect(String(fetchImpl.mock.calls[0][0])).toContain("order=relevance");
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

describe("shortsPlaylistId", () => {
  it("アップロード動画の再生リスト ID の UU を UUSH に置き換える", () => {
    expect(shortsPlaylistId("UUabc")).toBe("UUSHabc");
    expect(shortsPlaylistId(uploadsPlaylistId("UCxyz"))).toBe("UUSHxyz");
    expect(shortsPlaylistId("PLabc")).toBe("PLabc");
  });
});

describe("livePlaylistId", () => {
  it("アップロード動画の再生リスト ID の UU を UULV に置き換える", () => {
    expect(livePlaylistId("UUabc")).toBe("UULVabc");
    expect(livePlaylistId("PLabc")).toBe("PLabc");
  });
});

describe("fetchUploadsPage", () => {
  const video = (videoId: string, published?: string, thumbs: Record<string, { url: string }> = {}) => ({
    snippet: { title: `t ${videoId}`, resourceId: { videoId }, thumbnails: thumbs },
    contentDetails: { videoId, ...(published ? { videoPublishedAt: published } : {}) },
  });

  it("1 ページを読み、非公開・削除済み（公開日時なし）を除く", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        nextPageToken: "next",
        items: [
          video("v1", "2026-01-02T03:04:05Z", { medium: { url: "https://img/m" }, default: { url: "https://img/d" } }),
          video("v2", "2025-12-31T00:00:00Z", { default: { url: "https://img/d2" } }),
          video("private"),
          video("bad", "not-a-date"),
          { snippet: {} },
        ],
      }),
    );
    const page = await fetchUploadsPage("KEY", "UU1", "p2", fetchImpl);
    expect(page.nextPageToken).toBe("next");
    expect(page.videos).toEqual([
      { videoId: "v1", title: "t v1", thumbnailUrl: "https://img/m", publishedAt: new Date("2026-01-02T03:04:05Z") },
      { videoId: "v2", title: "t v2", thumbnailUrl: "https://img/d2", publishedAt: new Date("2025-12-31T00:00:00Z") },
    ]);
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/youtube/v3/playlistItems");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      playlistId: "UU1",
      pageToken: "p2",
      maxResults: "50",
      key: "KEY",
    });
  });

  it("最後のページは nextPageToken がない", async () => {
    const page = await fetchUploadsPage("KEY", "UU1", undefined, async () => jsonResponse(200, {}));
    expect(page).toEqual({ videos: [], nextPageToken: undefined });
  });

  it("再生リストが見つからなければ notFound", async () => {
    await expect(fetchUploadsPage("KEY", "UU1", undefined, async () => jsonResponse(404, {}))).resolves.toEqual({
      videos: [],
      notFound: true,
    });
  });

  it("上限超過は QuotaExceededError、キーの誤りは UpstreamError（400）", async () => {
    const quota = { error: { errors: [{ reason: "quotaExceeded" }] } };
    await expect(fetchUploadsPage("K", "UU1", undefined, async () => jsonResponse(403, quota))).rejects.toBeInstanceOf(
      QuotaExceededError,
    );
    const bad = { error: { errors: [{ reason: "keyInvalid" }] } };
    await expect(fetchUploadsPage("K", "UU1", undefined, async () => jsonResponse(400, bad))).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("isRetryable", () => {
  it("一時的な失敗だけ再試行する", () => {
    expect(isRetryable(new UpstreamError("x", 503))).toBe(true);
    expect(isRetryable(new UpstreamError("x", 429))).toBe(true);
    expect(isRetryable(new UpstreamError("x"))).toBe(true);
    expect(isRetryable(new Error("network"))).toBe(true);
    expect(isRetryable(new UpstreamError("x", 400))).toBe(false);
    expect(isRetryable(new UpstreamError("x", 403))).toBe(false);
    expect(isRetryable(new QuotaExceededError())).toBe(false);
    expect(isRetryable(new RelinkRequiredError())).toBe(false);
  });
});

describe("listAvailableVideoIds", () => {
  it("ID をまとめて問い合わせ、返ってきた ID だけを見られるとする", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { items: [{ id: "aaaaaaaaaaa" }, {}] }));
    const ids = await listAvailableVideoIds("KEY", ["aaaaaaaaaaa", "bbbbbbbbbbb"], fetchImpl);
    expect([...ids]).toEqual(["aaaaaaaaaaa"]);
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/youtube/v3/videos");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ part: "id", id: "aaaaaaaaaaa,bbbbbbbbbbb", key: "KEY" });
  });

  it("ID がなければ問い合わせない。51 個以上は受け付けない", async () => {
    const fetchImpl = vi.fn();
    await expect(listAvailableVideoIds("K", [], fetchImpl)).resolves.toEqual(new Set());
    expect(fetchImpl).not.toHaveBeenCalled();
    const many = Array.from({ length: 51 }, (_, i) => `v${String(i).padStart(10, "0")}`);
    await expect(listAvailableVideoIds("K", many, fetchImpl)).rejects.toThrow("too many");
  });

  it("上限超過は QuotaExceededError", async () => {
    const quota = { error: { errors: [{ reason: "quotaExceeded" }] } };
    await expect(listAvailableVideoIds("K", ["aaaaaaaaaaa"], async () => jsonResponse(403, quota))).rejects.toBeInstanceOf(
      QuotaExceededError,
    );
  });
});
