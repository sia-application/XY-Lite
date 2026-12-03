import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt } from "./crypto.js";

const key = randomBytes(32).toString("base64");

describe("crypto", () => {
  it("暗号化して復号すると元に戻る", () => {
    const payload = encrypt("1//refresh-token", key);
    expect(payload.startsWith("v1:")).toBe(true);
    expect(payload).not.toContain("refresh-token");
    expect(decrypt(payload, key)).toBe("1//refresh-token");
  });

  it("同じ平文でも毎回違う暗号文になる", () => {
    expect(encrypt("same", key)).not.toBe(encrypt("same", key));
  });

  it("改ざんされたデータは復号に失敗する", () => {
    const payload = encrypt("secret", key);
    const raw = Buffer.from(payload.slice(3), "base64");
    raw[raw.length - 1] ^= 0xff;
    expect(() => decrypt(`v1:${raw.toString("base64")}`, key)).toThrow();
  });

  it("キーが違うと復号に失敗する", () => {
    const payload = encrypt("secret", key);
    expect(() => decrypt(payload, randomBytes(32).toString("base64"))).toThrow();
  });

  it("形式の違うデータやキーを拒否する", () => {
    expect(() => decrypt("v0:abc", key)).toThrow("unsupported");
    expect(() => decrypt("v1:YWJj", key)).toThrow("too short");
    expect(() => encrypt("x", Buffer.from("short").toString("base64"))).toThrow("32 bytes");
  });
});
