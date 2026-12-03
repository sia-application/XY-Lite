import { chunk, type FeedVideo, type VideoPage } from "./services";

/** 1 回の表示・続きの読み込みで出す本数。 */
export const PAGE_SIZE = 30;
/** Firestore の in 条件で一度に指定できるチャンネル数。 */
export const GROUP_SIZE = 30;

/** アプリを開いている間に一度確かめた動画（同じ動画を何度も確かめないため。FR2.3）。 */
export const checkedVideoIds = new Set<string>();

export type FetchGroup = (channelIds: string[], after: unknown, limit: number) => Promise<VideoPage>;

/** 新しい順。公開日時が同じなら動画 ID の大きい順（Firestore の並べ替えと同じ）。 */
export function compareVideos(a: FeedVideo, b: FeedVideo): number {
  const diff = b.publishedAt.getTime() - a.publishedAt.getTime();
  if (diff !== 0) return diff;
  return a.videoId < b.videoId ? 1 : a.videoId > b.videoId ? -1 : 0;
}

interface Group {
  channelIds: string[];
  buffer: FeedVideo[];
  last: unknown;
  exhausted: boolean;
}

/**
 * 登録チャンネルを 30 個ずつのグループに分けて問い合わせ、結果を新しい順に混ぜて 30 本ずつ返す（設計書 ADR-003）。
 * 手元の分が尽きたグループだけ、そのグループの続きを問い合わせる。
 */
export class FeedLoader {
  private readonly groups: Group[];
  /** 前回の読み込みが途中で失敗したとき、取り出し済みだった動画。次回の先頭に戻す。 */
  private carry: FeedVideo[] = [];

  constructor(
    private readonly fetchGroup: FetchGroup,
    channelIds: string[],
    private readonly pageSize = PAGE_SIZE,
  ) {
    this.groups = chunk([...new Set(channelIds)], GROUP_SIZE).map((ids) => ({
      channelIds: ids,
      buffer: [],
      last: null,
      exhausted: false,
    }));
  }

  get hasMore(): boolean {
    return this.carry.length > 0 || this.groups.some((g) => g.buffer.length > 0 || !g.exhausted);
  }

  private async refill(): Promise<void> {
    const empty = this.groups.filter((g) => g.buffer.length === 0 && !g.exhausted);
    await Promise.all(
      empty.map(async (g) => {
        const page = await this.fetchGroup(g.channelIds, g.last, this.pageSize);
        g.buffer.push(...page.videos);
        if (page.last !== null && page.last !== undefined) g.last = page.last;
        if (page.videos.length < this.pageSize) g.exhausted = true;
      }),
    );
  }

  /** 次の 30 本（残りが少なければその分だけ）。 */
  async nextPage(): Promise<FeedVideo[]> {
    const out = this.carry;
    this.carry = [];
    try {
      while (out.length < this.pageSize) {
        await this.refill();
        let best: Group | null = null;
        for (const g of this.groups) {
          if (g.buffer.length > 0 && (!best || compareVideos(g.buffer[0], best.buffer[0]) < 0)) best = g;
        }
        if (!best) break;
        out.push(best.buffer.shift() as FeedVideo);
      }
    } catch (error) {
      this.carry = out;
      throw error;
    }
    return out;
  }

  /** 削除された動画を、まだ表示していない分からも取り除く。 */
  remove(videoIds: Set<string>): void {
    this.carry = this.carry.filter((v) => !videoIds.has(v.videoId));
    for (const g of this.groups) g.buffer = g.buffer.filter((v) => !videoIds.has(v.videoId));
  }
}
