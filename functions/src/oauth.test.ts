import { describe, expect, it, vi } from "vitest";
import { RelinkRequiredError, UpstreamError } from "./errors.js";
import {
  buildAuthUrl,
  exchangeCode,
  newState,
  refreshAccessToken,
  revokeToken,
  uidFromState,
  YOUTUBE_SCOPE,
} from "./oauth.js";

const client = { clientId: "cid", clientSecret: "csecret", redirectUri: "https://app.test/api/oauth/callback" };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("buildAuthUrl", () => {
  it("オフラインアクセスと YouTube 読み取り権限、state を含む", () => {
    const url = new URL(buildAuthUrl(client, "st", "me@example.com"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe(YOUTUBE_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("redirect_uri")).toBe(client.redirectUri);
    expect(url.searchParams.get("login_hint")).toBe("me@example.com");
  });

  it("login_hint は省略できる", () => {
    expect(new URL(buildAuthUrl(client, "st")).searchParams.has("login_hint")).toBe(false);
  });
});

describe("state", () => {
  it("十分な長さの推測しにくい値を作る", () => {
    const a = newState();
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(a).not.toBe(newState());
  });

  it("期限内なら uid を返し、期限切れ・欠損なら null", () => {
    expect(uidFromState({ uid: "u1", expiresAt: 2000 }, 1000)).toBe("u1");
    expect(uidFromState({ uid: "u1", expiresAt: 1000 }, 1000)).toBeNull();
    expect(uidFromState(undefined, 1000)).toBeNull();
    expect(uidFromState({ uid: 1 } as never, 1000)).toBeNull();
  });
});

describe("exchangeCode", () => {
  it("リフレッシュトークンとアクセストークンを返す", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { refresh_token: "r", access_token: "a" }));
    await expect(exchangeCode(client, "code1", fetchImpl)).resolves.toEqual({ refreshToken: "r", accessToken: "a" });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).toContain("grant_type=authorization_code");
    expect(String(init.body)).toContain("code=code1");
  });

  it("HTTP エラーは UpstreamError", async () => {
    await expect(exchangeCode(client, "c", async () => jsonResponse(400, {}))).rejects.toBeInstanceOf(UpstreamError);
  });

  it("リフレッシュトークンが無い応答は UpstreamError", async () => {
    await expect(exchangeCode(client, "c", async () => jsonResponse(200, { access_token: "a" }))).rejects.toThrow(
      "no refresh token",
    );
  });
});

describe("refreshAccessToken", () => {
  it("新しいアクセストークンを返す", async () => {
    await expect(refreshAccessToken(client, "r", async () => jsonResponse(200, { access_token: "a2" }))).resolves.toBe(
      "a2",
    );
  });

  it("invalid_grant は再連携が必要", async () => {
    await expect(
      refreshAccessToken(client, "r", async () => jsonResponse(400, { error: "invalid_grant" })),
    ).rejects.toBeInstanceOf(RelinkRequiredError);
  });

  it("その他の失敗は UpstreamError", async () => {
    await expect(refreshAccessToken(client, "r", async () => new Response("oops", { status: 500 }))).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });
});

describe("revokeToken", () => {
  it("成否を返し、通信失敗でも例外を投げない", async () => {
    await expect(revokeToken("t", async () => new Response("", { status: 200 }))).resolves.toBe(true);
    await expect(revokeToken("t", async () => new Response("", { status: 400 }))).resolves.toBe(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      revokeToken("t", async () => {
        throw new Error("network");
      }),
    ).resolves.toBe(false);
    warn.mockRestore();
  });
});
