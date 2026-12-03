import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function loadKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes (base64)");
  return key;
}

/** AES-256-GCM で暗号化し、`v1:<iv+tag+暗号文の base64>` の形で返す。 */
export function encrypt(plainText: string, base64Key: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", loadKey(base64Key), iv);
  const body = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

/** encrypt の逆。改ざん・キー違いのときは例外を投げる。 */
export function decrypt(payload: string, base64Key: string): string {
  const [version, data] = payload.split(":", 2);
  if (version !== VERSION || !data) throw new Error("unsupported encrypted payload");
  const raw = Buffer.from(data, "base64");
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error("encrypted payload too short");
  const decipher = createDecipheriv("aes-256-gcm", loadKey(base64Key), raw.subarray(0, IV_BYTES));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}
