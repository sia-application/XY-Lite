import { FieldValue, type Firestore } from "firebase-admin/firestore";

/** 過去動画の取り込みに使ってよい 1 日の YouTube API ユニット数（残りは同期と新着の補完に残す）。 */
export const BACKFILL_DAILY_UNITS = 8000;

const PACIFIC = "America/Los_Angeles";

/** YouTube の上限が切り替わる太平洋時間での日付（YYYY-MM-DD）。 */
export function pacificDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    now,
  );
}

/** その時刻の、太平洋時間と UTC の差（ミリ秒。夏時間なら -7 時間、冬時間なら -8 時間）。 */
function pacificOffsetMs(at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: PACIFIC,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** 次に上限が戻る時刻（太平洋時間の翌日 0 時 5 分）。 */
export function nextQuotaReset(now: Date): Date {
  const [y, m, d] = pacificDate(now).split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d + 1, 0, 5);
  const guess = wall - pacificOffsetMs(new Date(wall));
  return new Date(wall - pacificOffsetMs(new Date(guess)));
}

function usageRef(db: Firestore, now: Date) {
  return db.collection("quotaUsage").doc(pacificDate(now));
}

/** 今日の残りから最大 wanted ユニットを確保し、確保できた数を返す。 */
export async function reserveBackfillUnits(
  db: Firestore,
  now: Date,
  wanted: number,
  limit = BACKFILL_DAILY_UNITS,
): Promise<number> {
  const ref = usageRef(db, now);
  return db.runTransaction(async (tx) => {
    const used = Number((await tx.get(ref)).get("backfillUnits") ?? 0);
    const granted = Math.max(0, Math.min(wanted, limit - used));
    if (granted > 0) tx.set(ref, { backfillUnits: used + granted }, { merge: true });
    return granted;
  });
}

/** 確保したが使わなかったユニットを戻す。 */
export async function releaseBackfillUnits(db: Firestore, now: Date, unused: number): Promise<void> {
  if (unused <= 0) return;
  await usageRef(db, now).set({ backfillUnits: FieldValue.increment(-unused) }, { merge: true });
}

/** 今日の残りを使い切ったことにする（YouTube 側で上限超過が返ったとき）。 */
export async function exhaustBackfillUnits(db: Firestore, now: Date, limit = BACKFILL_DAILY_UNITS): Promise<void> {
  await usageRef(db, now).set({ backfillUnits: limit }, { merge: true });
}
