import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { hasEmulator, PROJECT_ID } from "./testing/emulator.js";

let env: RulesTestEnvironment;

describe.skipIf(!hasEmulator)("Firestore セキュリティルール", () => {
  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "").split(":");
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: readFileSync(fileURLToPath(new URL("../../firestore.rules", import.meta.url)), "utf8"),
        host,
        port: Number(port),
      },
    });
  });

  beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "users/alice"), { youtubeLinked: true });
      await setDoc(doc(db, "users/alice/subscriptions/UC1"), { channelTitle: "c" });
      await setDoc(doc(db, "users/alice/favorites/v1"), { channelId: "UC1" });
      await setDoc(doc(db, "tokens/alice"), { encryptedRefreshToken: "x" });
      await setDoc(doc(db, "oauthStates/s1"), { uid: "alice" });
      await setDoc(doc(db, "quotaUsage/2026-12-03"), { backfillUnits: 1 });
      await setDoc(doc(db, "channels/UC1"), { title: "c" });
      await setDoc(doc(db, "videos/v1"), { channelId: "UC1" });
    });
  });

  afterAll(async () => {
    await env?.cleanup();
  });

  it("本人は自分の users・subscriptions・favorites を読める", async () => {
    const db = env.authenticatedContext("alice").firestore();
    await assertSucceeds(getDoc(doc(db, "users/alice")));
    await assertSucceeds(getDoc(doc(db, "users/alice/subscriptions/UC1")));
    await assertSucceeds(getDoc(doc(db, "users/alice/favorites/v1")));
  });

  it("他人の users・subscriptions・favorites は読めない", async () => {
    const db = env.authenticatedContext("bob").firestore();
    await assertFails(getDoc(doc(db, "users/alice")));
    await assertFails(getDoc(doc(db, "users/alice/subscriptions/UC1")));
    await assertFails(getDoc(doc(db, "users/alice/favorites/v1")));
  });

  it("tokens と oauthStates は本人でも読めない", async () => {
    const db = env.authenticatedContext("alice").firestore();
    await assertFails(getDoc(doc(db, "tokens/alice")));
    await assertFails(getDoc(doc(db, "oauthStates/s1")));
  });

  it("API の消費量（quotaUsage）はブラウザから読めない", async () => {
    const db = env.authenticatedContext("alice").firestore();
    await assertFails(getDoc(doc(db, "quotaUsage/2026-12-03")));
  });

  it("channels と videos はログイン中なら読めるが、未ログインでは読めない", async () => {
    const signedIn = env.authenticatedContext("bob").firestore();
    await assertSucceeds(getDoc(doc(signedIn, "channels/UC1")));
    await assertSucceeds(getDoc(doc(signedIn, "videos/v1")));
    const anonymous = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonymous, "channels/UC1")));
    await assertFails(getDoc(doc(anonymous, "users/alice")));
  });

  it("ブラウザからはどこにも書き込めない", async () => {
    const db = env.authenticatedContext("alice").firestore();
    await assertFails(setDoc(doc(db, "users/alice"), { youtubeLinked: false }));
    await assertFails(setDoc(doc(db, "users/alice/subscriptions/UC9"), { channelTitle: "x" }));
    await assertFails(setDoc(doc(db, "users/alice/favorites/v2"), { channelId: "UC1" }));
    await assertFails(setDoc(doc(db, "tokens/alice"), { encryptedRefreshToken: "y" }));
    await assertFails(setDoc(doc(db, "channels/UC1"), { title: "hacked" }));
    await assertFails(setDoc(doc(db, "videos/v9"), { channelId: "UC1" }));
  });
});
