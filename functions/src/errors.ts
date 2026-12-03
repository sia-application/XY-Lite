/** YouTube の権限が失効・取り消しされていて、利用者に再連携してもらう必要がある。 */
export class RelinkRequiredError extends Error {
  constructor(message = "relink_required") {
    super(message);
    this.name = "RelinkRequiredError";
  }
}

/** YouTube API の 1 日の上限に達した。 */
export class QuotaExceededError extends Error {
  constructor(message = "quota_exceeded") {
    super(message);
    this.name = "QuotaExceededError";
  }
}

/** Google / YouTube との通信で、上記以外の失敗が起きた。 */
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

/** 時間をおけば直る可能性がある失敗か（Cloud Tasks に再試行させるかの判断に使う）。 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof UpstreamError) {
    return error.status === undefined || error.status === 429 || error.status >= 500;
  }
  return !(error instanceof RelinkRequiredError || error instanceof QuotaExceededError);
}
