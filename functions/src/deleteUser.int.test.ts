import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteUserData, type DeleteUserDeps } from "./deleteUser.js";
import { clearFirestore, hasEmulator, testDb } from "./testing/emulator.js";

const db = hasEmulator ? testDb() : (undefined as never);

async function seed() {
  await db.doc("tokens/u1").set({ encryptedRefreshToken: "enc(refresh-1)" });
  await db.doc("users/u1").set({ youtubeLinked: true, email: "u1@example.com" });
  await db.doc("users/u1/subscriptions/UC1").set({ channelTitle: "only mine" });
  await db.doc("users/u1/subscriptions/UC2").set({ channelTitle: "shared" });
  await db.doc("users/u2/subscriptions/UC2").set({ channelTitle: "shared" });
  await db.doc("channels/UC1").set({ subscriberCount: 1 });
  await db.doc("channels/UC2").set({ subscriberCount: 2 });
  await db.doc("videos/v1").set({ channelId: "UC1" });
  await db.doc("videos/v2").set({ channelId: "UC2" });
}

function deps(overrides: Partial<DeleteUserDeps> = {}): DeleteUserDeps & { revoke: ReturnType<typeof vi.fn>; deleteAuthUser: ReturnType<typeof vi.fn> } {
  return {
    db,
    revoke: vi.fn(async () => true),
    decrypt: (payload: string) => payload.replace(/^enc\((.*)\)$/, "$1"),
    deleteAuthUser: vi.fn(async () => {}),
    ...overrides,
  } as never;
}

describe.skipIf(!hasEmulator)("利用者データの削除（Firestore エミュレーター）", () => {
  beforeEach(async () => {
    await clearFirestore();
    await seed();
  });

  it("本人のデータと、誰も登録していないチャンネルだけを消し、権限を取り消す", async () => {
    const d = deps();
    await expect(deleteUserData(d, "u1")).resolves.toEqual({ revoked: true, deletedChannels: 1 });

    expect(d.revoke).toHaveBeenCalledWith("refresh-1");
    expect(d.deleteAuthUser).toHaveBeenCalledWith("u1");
    expect((await db.doc("tokens/u1").get()).exists).toBe(false);
    expect((await db.doc("users/u1").get()).exists).toBe(false);
    expect((await db.collection("users/u1/subscriptions").get()).size).toBe(0);
    expect((await db.doc("channels/UC1").get()).exists).toBe(false);
    expect((await db.doc("videos/v1").get()).exists).toBe(false);

    expect((await db.doc("channels/UC2").get()).get("subscriberCount")).toBe(1);
    expect((await db.doc("videos/v2").get()).exists).toBe(true);
    expect((await db.doc("users/u2/subscriptions/UC2").get()).exists).toBe(true);
  });

  it("トークンを復号できなくても、データ削除は最後まで行う", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = deps({
      decrypt: () => {
        throw new Error("bad key");
      },
    });
    await expect(deleteUserData(d, "u1")).resolves.toMatchObject({ revoked: false });
    expect(d.revoke).not.toHaveBeenCalled();
    expect((await db.doc("users/u1").get()).exists).toBe(false);
  });

  it("連携前の利用者（トークンなし）も削除できる", async () => {
    await db.doc("tokens/u1").delete();
    const d = deps();
    await expect(deleteUserData(d, "u1")).resolves.toMatchObject({ revoked: false });
    expect(d.deleteAuthUser).toHaveBeenCalledWith("u1");
  });
});
