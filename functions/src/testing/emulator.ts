import { randomUUID } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

export const PROJECT_ID = "demo-xy-lite";

/** Firestore エミュレーターが起動しているとき（npm test）だけ統合テストを実行する。 */
export const hasEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

export function testDb(): Firestore {
  return getFirestore(initializeApp({ projectId: PROJECT_ID }, `test-${randomUUID()}`));
}

export async function clearFirestore(): Promise<void> {
  const res = await fetch(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(`failed to clear Firestore emulator: HTTP ${res.status}`);
}

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined;

/** URL ごとに応答を決める偽の fetch。どのルートにも一致しなければ失敗させる。 */
export function fakeFetch(...routes: Route[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    for (const route of routes) {
      const res = await route(url, init);
      if (res) return res;
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function subscriptionsPage(channelIds: string[]) {
  return {
    items: channelIds.map((channelId) => ({
      snippet: { title: `title ${channelId}`, resourceId: { channelId }, thumbnails: { default: { url: "https://img" } } },
    })),
  };
}
