export interface HealthResponse {
  status: number;
  body: { ok: true; time: string } | { ok: false; error: string };
  headers?: Record<string, string>;
}

/**
 * 動作確認用の処理。GET にだけ応答し、サーバーの現在時刻を返す。
 * HTTP の受け口（index.ts）から切り離して、テストしやすくしている。
 */
export function handleHealth(method: string, now: () => Date = () => new Date()): HealthResponse {
  if (method !== "GET") {
    return {
      status: 405,
      headers: { Allow: "GET" },
      body: { ok: false, error: "method_not_allowed" },
    };
  }
  try {
    return { status: 200, body: { ok: true, time: now().toISOString() } };
  } catch (error) {
    console.error("health check failed", error);
    return { status: 500, body: { ok: false, error: "internal_error" } };
  }
}
