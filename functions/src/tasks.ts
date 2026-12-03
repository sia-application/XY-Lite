import { enqueuePendingBackfills, type BackfillTask } from "./backfill.js";
import type { CatchupTask } from "./catchup.js";
import { enqueueOrphanCleanups, type CleanupTask } from "./cleanup.js";
import type { Firestore } from "firebase-admin/firestore";

/** チャンネルのタスクキュー（backfillChannel）に入るタスク。過去動画の取り込み、チャンネルの削除、新着の取りこぼし補完。 */
export type ChannelTask = BackfillTask | CleanupTask | CatchupTask;

export function isCleanupTask(task: ChannelTask): task is CleanupTask {
  return "action" in task && task.action === "delete";
}

export function isCatchupTask(task: ChannelTask): task is CatchupTask {
  return "action" in task && task.action === "catchup";
}

/** タスクの中身が正しい形か確かめる（キューにはサーバーしか登録できないが、念のため）。 */
export function parseChannelTask(data: unknown): ChannelTask | null {
  if (typeof data !== "object" || data === null) return null;
  const { channelId, cursor, action, before } = data as Record<string, unknown>;
  if (typeof channelId !== "string" || !/^[\w-]{1,64}$/.test(channelId)) return null;
  if (action === "catchup") {
    return typeof before === "string" && !Number.isNaN(Date.parse(before)) ? { channelId, action, before } : null;
  }
  if (action !== undefined) return action === "delete" ? { channelId, action } : null;
  if (cursor !== null && typeof cursor !== "string") return null;
  return { channelId, cursor };
}

/** 取り込み待ちのチャンネルの取り込みと、誰も登録しなくなったチャンネルの削除を、まとめて登録する。 */
export async function enqueueChannelMaintenance(
  db: Firestore,
  enqueue: (task: ChannelTask) => Promise<void>,
  now: Date = new Date(),
): Promise<{ backfills: number; cleanups: number }> {
  const [backfills, cleanups] = await Promise.all([
    enqueuePendingBackfills(db, enqueue, now),
    enqueueOrphanCleanups(db, enqueue, now),
  ]);
  return { backfills, cleanups };
}
