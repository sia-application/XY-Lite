import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decrypt } from "./crypto.js";
import { BACKFILL_VERSION } from "./backfill.js";
import { RelinkRequiredError } from "./errors.js";
import { completeLink, startLink, syncForUser, type LinkDeps } from "./link.js";
import { clearFirestore, fakeFetch, hasEmulator, json, subscriptionsPage, testDb } from "./testing/emulator.js";

const db = hasEmulator ? testDb() : (undefined as never);
const encryptionKey = randomBytes(32).toString("base64");
const client = { clientId: "cid", clientSecret: "secret", redirectUri: "https://app.test/api/oauth/callback" };

const tokenOk = (url: URL) =>
  url.hostname === "oauth2.googleapis.com" ? json(200, { refresh_token: "refresh-1", access_token: "access-1" }) : undefined;
const subsOf = (ids: string[]) => (url: URL) =>
  url.pathname.endsWith("/subscriptions") ? json(200, subscriptionsPage(ids)) : undefined;

function deps(fetchImpl: typeof fetch, now = Date.now()): LinkDeps {
  return { db, client, encryptionKey, fetchImpl, now: () => now };
}

async function link(uid: string, channelIds: string[]) {
  const url = new URL(await startLink({ db, client }, uid));
  return completeLink(deps(fakeFetch(tokenOk, subsOf(channelIds))), {
    code: "code",
    state: url.searchParams.get("state") ?? "",
  });
}

describe.skipIf(!hasEmulator)("YouTube 連携と登録チャンネル同期（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("連携すると、暗号化したトークンと登録チャンネルが保存される", async () => {
    await expect(link("u1", ["UC1", "UC2"])).resolves.toBe("ok");

    const token = await db.doc("tokens/u1").get();
    expect(token.get("encryptedRefreshToken")).not.toContain("refresh-1");
    expect(decrypt(token.get("encryptedRefreshToken"), encryptionKey)).toBe("refresh-1");

    expect((await db.doc("users/u1").get()).get("youtubeLinked")).toBe(true);
    const subs = await db.collection("users/u1/subscriptions").get();
    expect(subs.docs.map((d) => d.id).sort()).toEqual(["UC1", "UC2"]);

    const channel = await db.doc("channels/UC1").get();
    expect(channel.data()).toMatchObject({ backfillStatus: "pending", subscriberCount: 1, uploadsPlaylistId: "UU1" });
  });

  it("同じ state は 1 回しか使えない", async () => {
    const url = new URL(await startLink({ db, client }, "u1"));
    const state = url.searchParams.get("state") ?? "";
    const fetchImpl = fakeFetch(tokenOk, subsOf([]));
    await expect(completeLink(deps(fetchImpl), { code: "c", state })).resolves.toBe("ok");
    await expect(completeLink(deps(fetchImpl), { code: "c", state })).resolves.toBe("invalid");
  });

  it("期限切れ・不明な state、code なしは invalid", async () => {
    const url = new URL(await startLink({ db, client, now: () => 0 }, "u1"));
    const fetchImpl = fakeFetch(tokenOk, subsOf([]));
    await expect(completeLink(deps(fetchImpl), { code: "c", state: url.searchParams.get("state") ?? "" })).resolves.toBe(
      "invalid",
    );
    await expect(completeLink(deps(fetchImpl), { code: "c", state: "unknown" })).resolves.toBe("invalid");
    await expect(completeLink(deps(fetchImpl), { code: "c" })).resolves.toBe("invalid");
    const fresh = new URL(await startLink({ db, client }, "u1"));
    await expect(completeLink(deps(fetchImpl), { state: fresh.searchParams.get("state") ?? "" })).resolves.toBe("invalid");
  });

  it("同意画面でキャンセルされたら cancelled で、トークンは保存しない", async () => {
    const url = new URL(await startLink({ db, client }, "u1"));
    const result = await completeLink(deps(fakeFetch()), {
      error: "access_denied",
      state: url.searchParams.get("state") ?? "",
    });
    expect(result).toBe("cancelled");
    expect((await db.doc("tokens/u1").get()).exists).toBe(false);
  });

  it("トークン交換に失敗したら failed で、何も保存しない", async () => {
    const url = new URL(await startLink({ db, client }, "u1"));
    const fetchImpl = fakeFetch(() => json(400, { error: "invalid_request" }));
    await expect(completeLink(deps(fetchImpl), { code: "c", state: url.searchParams.get("state") ?? "" })).resolves.toBe(
      "failed",
    );
    expect((await db.doc("tokens/u1").get()).exists).toBe(false);
  });

  it("最初の同期だけ失敗したら sync_failed で、連携自体は保存される", async () => {
    const url = new URL(await startLink({ db, client }, "u1"));
    const fetchImpl = fakeFetch(tokenOk, () => json(500, {}));
    await expect(completeLink(deps(fetchImpl), { code: "c", state: url.searchParams.get("state") ?? "" })).resolves.toBe(
      "sync_failed",
    );
    expect((await db.doc("tokens/u1").get()).exists).toBe(true);
  });

  it("同期し直すと、追加・解除と YouTube の並び順が反映され、誰も登録しなくなったチャンネルは削除タスクに回す", async () => {
    await link("u1", ["UC1", "UC2"]);
    await db.doc("videos/v1").set({ channelId: "UC1", title: "old" });

    const refresh = (url: URL) =>
      url.hostname === "oauth2.googleapis.com" ? json(200, { access_token: "access-2" }) : undefined;
    const enqueueTask = vi.fn(async () => {});
    await expect(
      syncForUser({ ...deps(fakeFetch(refresh, subsOf(["UC3", "UC2"]))), enqueueTask }, "u1"),
    ).resolves.toBe(2);

    const subs = await db.collection("users/u1/subscriptions").get();
    expect(Object.fromEntries(subs.docs.map((d) => [d.id, d.get("position")]))).toEqual({ UC3: 0, UC2: 1 });
    expect((await db.doc("channels/UC1").get()).get("subscriberCount")).toBe(0);
    expect((await db.doc("channels/UC3").get()).get("subscriberCount")).toBe(1);
    // 動画の削除はタスクキューで行うので、同期の時点ではまだ残っている
    expect((await db.doc("videos/v1").get()).exists).toBe(true);
    expect(enqueueTask).toHaveBeenCalledWith({ channelId: "UC1", action: "delete" });
  });

  it("削除待ちのチャンネルを登録し直したら、最初から取り込み直す", async () => {
    await link("u1", ["UC1"]);
    await db.doc("channels/UC1").update({ backfillStatus: "done", videoCount: 10, subscriberCount: 0 });
    await db.doc("users/u1/subscriptions/UC1").delete();

    const refresh = (url: URL) =>
      url.hostname === "oauth2.googleapis.com" ? json(200, { access_token: "a" }) : undefined;
    await syncForUser(deps(fakeFetch(refresh, subsOf(["UC1"]))), "u1");
    expect((await db.doc("channels/UC1").get()).data()).toMatchObject({
      backfillStatus: "pending",
      videoCount: 0,
      subscriberCount: 1,
    });
  });

  it("他の利用者も登録しているチャンネルは、解除しても残る", async () => {
    await link("u1", ["UC1"]);
    await link("u2", ["UC1"]);
    expect((await db.doc("channels/UC1").get()).get("subscriberCount")).toBe(2);

    const refresh = (url: URL) =>
      url.hostname === "oauth2.googleapis.com" ? json(200, { access_token: "a" }) : undefined;
    await syncForUser(deps(fakeFetch(refresh, subsOf([]))), "u1");
    const channel = await db.doc("channels/UC1").get();
    expect(channel.exists).toBe(true);
    expect(channel.get("subscriberCount")).toBe(1);
    expect(channel.get("backfillStatus")).toBe("pending");
  });

  it("権限が失効していたら連携状態を解除して再連携を求める", async () => {
    await link("u1", ["UC1"]);
    const expired = fakeFetch(() => json(400, { error: "invalid_grant" }));
    await expect(syncForUser(deps(expired), "u1")).rejects.toBeInstanceOf(RelinkRequiredError);
    expect((await db.doc("users/u1").get()).get("youtubeLinked")).toBe(false);
    expect((await db.collection("users/u1/subscriptions").get()).size).toBe(1);
  });

  it("同期のあと、取り込み待ちのチャンネルだけに取り込みタスクを登録する", async () => {
    await link("u1", ["UC1", "UC2"]);
    await db.doc("channels/UC2").update({ backfillStatus: "done", backfillVersion: BACKFILL_VERSION });
    const enqueueTask = vi.fn(async () => {});
    const refresh = (url: URL) =>
      url.hostname === "oauth2.googleapis.com" ? json(200, { access_token: "access-2" }) : undefined;
    await syncForUser({ ...deps(fakeFetch(refresh, subsOf(["UC1", "UC2", "UC3"]))), enqueueTask }, "u1");
    const tasks = enqueueTask.mock.calls.map((c) => (c as unknown[])[0]).filter((t) => !("action" in (t as object)));
    expect(tasks).toEqual(
      expect.arrayContaining([
        { channelId: "UC1", cursor: null },
        { channelId: "UC3", cursor: null },
      ]),
    );
    expect(tasks).toHaveLength(2);
  });

  it("取り込みタスクの登録に失敗しても、同期自体は成功する", async () => {
    await link("u1", ["UC1"]);
    const refresh = (url: URL) =>
      url.hostname === "oauth2.googleapis.com" ? json(200, { access_token: "access-2" }) : undefined;
    const enqueueTask = vi.fn(async () => Promise.reject(new Error("queue down")));
    await expect(
      syncForUser({ ...deps(fakeFetch(refresh, subsOf(["UC1"]))), enqueueTask }, "u1"),
    ).resolves.toBe(1);
    expect((await db.doc("channels/UC1").get()).get("backfillStatus")).toBe("pending");
  });

  it("トークンが保存されていなければ再連携を求める", async () => {
    await expect(syncForUser(deps(fakeFetch()), "nobody")).rejects.toBeInstanceOf(RelinkRequiredError);
  });
});
