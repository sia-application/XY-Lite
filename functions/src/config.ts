import { defineSecret, defineString } from "firebase-functions/params";

/** Google OAuth クライアント ID（公開値）。functions/.env.<プロジェクトID> で設定する。 */
export const googleClientId = defineString("GOOGLE_CLIENT_ID");

/** アプリの公開 URL。OAuth の戻り先と、連携後に戻る先になる。 */
export const appBaseUrl = defineString("APP_BASE_URL");

/** Google OAuth クライアントシークレット（Secret Manager）。 */
export const googleClientSecret = defineSecret("GOOGLE_CLIENT_SECRET");

/** リフレッシュトークン暗号化キー。32 バイトを base64 にしたもの（Secret Manager）。 */
export const tokenEncryptionKey = defineSecret("TOKEN_ENCRYPTION_KEY");

export function redirectUri(): string {
  return `${appBaseUrl.value()}/api/oauth/callback`;
}

/** 公開動画の一覧を読むための YouTube Data API キー（Secret Manager）。 */
export const youtubeApiKey = defineSecret("YOUTUBE_API_KEY");
