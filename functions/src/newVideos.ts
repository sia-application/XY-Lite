import { FieldValue, Timestamp, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import type { VideoKind } from "./backfill.js";
import type { CatchupTask } from "./catchup.js";
import { channelFeedUrl, playlistFeedUrl, type RssEntry } from "./rss.js";
import { livePlaylistId, shortsPlaylistId, uploadsPlaylistId } from "./youtube.js";

/** YouTube の RSS に載る最新の本数。これより多く投稿されると RSS だけでは取りこぼす。 */
export const RSS_SIZE = 15;
/** 同時に読む RSS の数。 */
export const RSS_CONCURRENCY = 4;
/** 誰か（定期実行を含む）がこの時間内に確かめたチャンネルは飛ばす。 */
export const CHANNEL_RECHECK_MS = 10 * 60 * 1000;
/** アプリを開いたとき、本人がこの時間内に確かめていたら何もしない（「更新」では間引かない）。 */
export const USER_REFRESH_INTERVAL_MS = 30 * 60 * 1000;

export interface NewVideosDeps {
  db: Firestore;
  /** RSS を取得する。見つからなければ null（rss.ts の fetchFeed）。 */
  fetchFeed: (url: string) => Promise<RssEntry[] | null>;
  /** 取りこぼし補完のタスクを登録する。 */
  enqueueCatchup: (task: CatchupTask) => Promise<void>;
  now?: () => Date;
}

/** 確かめるチャンネルの、今の状態。 */
export interface ChannelState {
  channelId: string;
  /** 過去動画の取り込みの状態（done なら取り込み済み）。 */
  status: string;
  uploadsId: string;
  /** 前回 RSS で見た動画 ID（新しい順）。まだ確かめていなければ null。 */
  rssVideoIds: string[] | null;
  lastRssCheckedAt: Date | null;
}

export interface RefreshSummary {
  /** 確かめたチャンネルの数（失敗を含む）。 */
  checked: number;
  /** 10 分以内に確かめていたので飛ばした数と、時間切れで確かめなかった数。 */
  skipped: number;
  failed: number;
  /** 新しく保存した動画の数。 */
  added: number;
}

const EMPTY: RefreshSummary = { checked: 0, skipped: 0, failed: 0, added: 0 };

/** Firestore の「すでにある」エラー（create で使う）。 */
const ALREADY_EXISTS = 6;

export function toChannelState(snap: DocumentSnapshot): ChannelState {
  const ids = snap.get("rssVideoIds") as unknown;
  return {
    channelId: snap.id,
    status: String(snap.get("backfillStatus") ?? "pending"),
    uploadsId: String(snap.get("uploadsPlaylistId") ?? uploadsPlaylistId(snap.id)),
    rssVideoIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : null,
    lastRssCheckedAt: (snap.get("lastRssCheckedAt") as Timestamp | undefined)?.toDate() ?? null,
  };
}

function sameIds(a: string[], b: string[] | null): boolean {
  return b !== null && a.length === b.length && a.every((id, i) => id === b[i]);
}

/** 取り込みの一覧と同じ大きさのサムネイル（320×180）。 */
function thumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}

/**
 * 1 チャンネルの新着を RSS で確かめ、新しい動画を種類つきで保存する。保存した本数を返す。
 * 前回見た 15 本と同じなら Firestore の動画は読まない。新しい動画があるときだけ、ショート・ライブ配信の RSS で種類を決める。
 * 15 本すべてが新しく、過去動画の取り込みが終わっているチャンネルは、16 本目以降を補うタスクを登録する。
 * RSS が失敗したら例外（何も保存せず、次の回にやり直す）。
 */
export async function checkChannel(deps: NewVideosDeps, channel: ChannelState): Promise<number> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const ref = db.collection("channels").doc(channel.channelId);
  const entries = await deps.fetchFeed(channelFeedUrl(channel.channelId));
  // チャンネルの RSS が見つからないのは一時的な不調のことがあるので、失敗として扱い、記録は変えない
  if (entries === null) throw new Error(`RSS not found for ${channel.channelId}`);
  const ids = entries.map((e) => e.videoId);

  if (sameIds(ids, channel.rssVideoIds)) {
    await ref.update({ lastRssCheckedAt: Timestamp.fromDate(now) });
    return 0;
  }

  const seen = new Set(channel.rssVideoIds ?? []);
  const unknown = entries.filter((e) => !seen.has(e.videoId));
  const snaps = unknown.length ? await db.getAll(...unknown.map((e) => db.collection("videos").doc(e.videoId))) : [];
  const saved = new Set(snaps.filter((s) => s.exists).map((s) => s.id));
  const fresh = unknown.filter((e) => !saved.has(e.videoId));

  let added = 0;
  if (fresh.length > 0) {
    const [shorts, lives] = await Promise.all([
      deps.fetchFeed(playlistFeedUrl(shortsPlaylistId(channel.uploadsId))),
      deps.fetchFeed(playlistFeedUrl(livePlaylistId(channel.uploadsId))),
    ]);
    const shortIds = new Set((shorts ?? []).map((e) => e.videoId));
    const liveIds = new Set((lives ?? []).map((e) => e.videoId));
    const kindOf = (id: string): VideoKind => (shortIds.has(id) ? "short" : liveIds.has(id) ? "live" : "video");

    // 同じ動画を別の確認が同時に保存しても数え間違えないよう、まだないときだけ作る
    const created = await Promise.all(
      fresh.map((e) =>
        db
          .collection("videos")
          .doc(e.videoId)
          .create({
            channelId: channel.channelId,
            title: e.title,
            thumbnailUrl: thumbnailUrl(e.videoId),
            publishedAt: Timestamp.fromDate(e.publishedAt),
            kind: kindOf(e.videoId),
          })
          .then(
            () => 1,
            (error: { code?: number }) => {
              if (error.code === ALREADY_EXISTS) return 0;
              throw error;
            },
          ),
      ),
    );
    added = created.reduce((a, b) => a + b, 0);
  }

  const done = channel.status === "done";
  await ref.update({
    lastRssCheckedAt: Timestamp.fromDate(now),
    rssVideoIds: ids,
    // 取り込み中のチャンネルは、取り込みが本数を数える
    ...(done && added > 0 ? { videoCount: FieldValue.increment(added) } : {}),
  });

  if (done && entries.length >= RSS_SIZE && fresh.length === entries.length) {
    const oldest = entries.reduce((a, b) => (a.publishedAt <= b.publishedAt ? a : b));
    await deps
      .enqueueCatchup({ channelId: channel.channelId, action: "catchup", before: oldest.publishedAt.toISOString() })
      .catch((error: unknown) => console.error(`failed to enqueue catch-up for ${channel.channelId}`, error));
  }
  return added;
}

/**
 * 複数のチャンネルを同時に 4 件ずつ確かめる（多いと YouTube に 429 で断られる）。10 分以内に確かめたチャンネルは飛ばす。
 * deadline を過ぎたら新しく確かめ始めない（残りは次の回）。1 チャンネルの失敗でほかを止めない。
 */
export async function checkChannels(
  deps: NewVideosDeps,
  channels: ChannelState[],
  options: { deadline?: Date; concurrency?: number } = {},
): Promise<RefreshSummary> {
  const now = deps.now?.() ?? new Date();
  const due = channels.filter(
    (c) => !c.lastRssCheckedAt || now.getTime() - c.lastRssCheckedAt.getTime() >= CHANNEL_RECHECK_MS,
  );
  const summary = { ...EMPTY, skipped: channels.length - due.length };
  let next = 0;
  const worker = async () => {
    while (next < due.length) {
      if (options.deadline && Date.now() >= options.deadline.getTime()) {
        summary.skipped += due.length - next;
        next = due.length;
        return;
      }
      const channel = due[next];
      next += 1;
      summary.checked += 1;
      try {
        // await の前に summary.added を読むと、同時に動くほかの確認の加算を上書きするため、先に受け取る
        const added = await checkChannel(deps, channel);
        summary.added += added;
      } catch (error) {
        summary.failed += 1;
        console.warn(`new video check failed for ${channel.channelId}`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? RSS_CONCURRENCY, due.length) }, worker));
  if (summary.failed > 0) console.warn(`new video check: ${summary.failed} of ${summary.checked} channels failed`);
  return summary;
}

/**
 * 利用者の登録チャンネルの新着を確かめる（アプリを開いたとき・「更新」）。
 * force でなければ、本人が 30 分以内に確かめていたら何もしない。
 */
export async function refreshForUser(
  deps: NewVideosDeps,
  uid: string,
  options: { force: boolean },
): Promise<RefreshSummary> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const userRef = db.collection("users").doc(uid);
  if (!options.force) {
    const last = ((await userRef.get()).get("lastFeedRefreshAt") as Timestamp | undefined)?.toDate();
    if (last && now.getTime() - last.getTime() < USER_REFRESH_INTERVAL_MS) return { ...EMPTY };
  }
  // 先に記録して、同時に何度開いても重ねて確かめないようにする
  await userRef.set({ lastFeedRefreshAt: Timestamp.fromDate(now) }, { merge: true });

  const subs = await userRef.collection("subscriptions").select().get();
  if (subs.empty) return { ...EMPTY };
  const snaps = await db.getAll(...subs.docs.map((d) => db.collection("channels").doc(d.id)));
  const channels = snaps.filter((s) => s.exists && (s.get("subscriberCount") ?? 0) > 0).map(toChannelState);
  return checkChannels(deps, channels);
}

/** 誰かが登録している全チャンネルの新着を確かめる（3 時間ごとの定期実行）。 */
export async function refreshAllChannels(
  deps: NewVideosDeps,
  options: { deadline?: Date } = {},
): Promise<RefreshSummary> {
  const snap = await deps.db
    .collection("channels")
    .where("subscriberCount", ">", 0)
    .select("backfillStatus", "uploadsPlaylistId", "rssVideoIds", "lastRssCheckedAt")
    .get();
  return checkChannels(deps, snap.docs.map(toChannelState), options);
}
