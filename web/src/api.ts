export interface Health {
  ok: true;
  time: string;
}

/** サーバー（Cloud Functions）の動作確認。応答が想定外のときは例外を投げる。 */
export async function fetchHealth(fetchImpl: typeof fetch = fetch): Promise<Health> {
  const res = await fetchImpl("/api/health");
  if (!res.ok) throw new Error(`health check failed: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) {
    throw new Error("health check failed: unexpected response");
  }
  return body as Health;
}
