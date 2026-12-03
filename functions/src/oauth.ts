import { randomBytes } from "node:crypto";
import { RelinkRequiredError, UpstreamError } from "./errors.js";

export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
export const STATE_TTL_MS = 10 * 60 * 1000;

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface StoredState {
  uid: string;
  expiresAt: number;
}

/** 推測できない使い捨ての state を作る。 */
export function newState(): string {
  return randomBytes(32).toString("base64url");
}

/** state が存在し、期限内であれば、その state を発行した利用者の uid を返す。 */
export function uidFromState(stored: StoredState | undefined, now: number): string | null {
  if (!stored || typeof stored.uid !== "string" || typeof stored.expiresAt !== "number") return null;
  return stored.expiresAt > now ? stored.uid : null;
}

/** YouTube の読み取り権限を求める Google の認可画面の URL。 */
export function buildAuthUrl(client: Pick<OAuthClient, "clientId" | "redirectUri">, state: string, loginHint?: string): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  if (loginHint) params.set("login_hint", loginHint);
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

async function postForm(url: string, body: Record<string, string>, fetchImpl: typeof fetch) {
  return fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

/** 認可コードをリフレッシュトークンとアクセストークンに交換する。 */
export async function exchangeCode(
  client: OAuthClient,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ refreshToken: string; accessToken: string }> {
  const res = await postForm(
    TOKEN_ENDPOINT,
    {
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: client.redirectUri,
      grant_type: "authorization_code",
    },
    fetchImpl,
  );
  if (!res.ok) throw new UpstreamError(`token exchange failed: HTTP ${res.status}`, res.status);
  const body = (await res.json()) as { refresh_token?: string; access_token?: string };
  if (!body.refresh_token || !body.access_token) throw new UpstreamError("token exchange returned no refresh token");
  return { refreshToken: body.refresh_token, accessToken: body.access_token };
}

/** リフレッシュトークンから新しいアクセストークンを得る。失効していれば RelinkRequiredError。 */
export async function refreshAccessToken(
  client: Omit<OAuthClient, "redirectUri">,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await postForm(
    TOKEN_ENDPOINT,
    {
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      grant_type: "refresh_token",
    },
    fetchImpl,
  );
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (body.error === "invalid_grant") throw new RelinkRequiredError();
  if (!res.ok || !body.access_token) throw new UpstreamError(`token refresh failed: HTTP ${res.status}`, res.status);
  return body.access_token;
}

/** Google 側の権限を取り消す。失敗してもデータ削除は続けたいので、成否だけを返す。 */
export async function revokeToken(token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await postForm(REVOKE_ENDPOINT, { token }, fetchImpl);
    return res.ok;
  } catch (error) {
    console.warn("token revoke failed", error);
    return false;
  }
}
