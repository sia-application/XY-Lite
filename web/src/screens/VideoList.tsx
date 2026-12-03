import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { checkedVideoIds, FeedLoader } from "../feed";
import { chunk, useServices, type FeedVideo, type VideoKind } from "../services";
import PlayerScreen from "./PlayerScreen";
import { usePlayerLayer } from "./usePlayerLayer";
import VideoGrid from "./VideoGrid";

interface Props {
  /** ログイン中の利用者（動画詳細画面のお気に入りに使う）。 */
  uid: string;
  /** 動画を表示するチャンネル。null の間は読み込まない（登録チャンネルがまだ分からないとき）。 */
  channelIds: string[] | null;
  /** チャンネル ID → チャンネル名。 */
  channelTitles: Map<string, string>;
  /** 値が変わると最初から読み直す（「更新」のあと）。 */
  reloadToken?: number;
  /** 見出し要素の id（一覧の section の名前にする）。 */
  labelledBy: string;
  /** 一覧の上に出す見出し・ボタン・案内。動画詳細画面を開いている間は一覧と一緒に隠す。 */
  header: ReactNode;
  /** 動画が 1 本もないときの案内。 */
  emptyMessage: ReactNode;
  /** 指定すると、その種類の動画だけを表示する。ショートは縦長のカードで並べる（FR2.5）。 */
  kind?: VideoKind;
}

const MAX_CHECK_IDS = 50;

/**
 * 動画を新しい順に 30 本ずつ並べる一覧（FR2）。一番下まで来たら続きを読み込み、
 * 表示した動画が今も見られるかを裏で確かめる（FR2.3）。動画を選ぶと動画詳細画面に切り替わる（FR4）。
 * フィードとチャンネルごとの動画画面で使う。
 */
export default function VideoList({
  uid,
  channelIds,
  channelTitles,
  reloadToken = 0,
  labelledBy,
  header,
  emptyMessage,
  kind,
}: Props) {
  const services = useServices();
  const [videos, setVideos] = useState<FeedVideo[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const loaderRef = useRef<FeedLoader | null>(null);
  const loadingRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const { playing, open, close } = usePlayerLayer();
  const idsKey = channelIds ? [...channelIds].sort().join(",") : null;

  const removeVideos = useCallback((removed: string[]) => {
    if (removed.length === 0) return;
    const set = new Set(removed);
    loaderRef.current?.remove(set);
    setVideos((prev) => prev.filter((v) => !set.has(v.videoId)));
  }, []);

  /** 表示した動画が今も見られるか、裏で確かめる（FR2.3）。失敗しても何もしない。 */
  const verify = useCallback(
    (page: FeedVideo[]) => {
      const ids = page.map((v) => v.videoId).filter((id) => !checkedVideoIds.has(id));
      ids.forEach((id) => checkedVideoIds.add(id));
      for (const group of chunk(ids, MAX_CHECK_IDS)) {
        services
          .checkVideos(group)
          .then(removeVideos)
          .catch((error: unknown) => console.error("checkVideos failed", error));
      }
    },
    [services, removeVideos],
  );

  const loadMore = useCallback(async () => {
    const loader = loaderRef.current;
    if (!loader || loadingRef.current || !loader.hasMore) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadFailed(false);
    try {
      const page = await loader.nextPage();
      if (loaderRef.current !== loader) return;
      setVideos((prev) => [...prev, ...page]);
      setHasMore(loader.hasMore);
      verify(page);
    } catch (error) {
      console.error(error);
      if (loaderRef.current === loader) setLoadFailed(true);
    } finally {
      if (loaderRef.current === loader) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, [verify]);

  // 対象のチャンネルが分かったとき・更新したときに、最初から読み直す
  useEffect(() => {
    if (idsKey === null) return;
    const loader = new FeedLoader(
      (ids, after, limit) => services.fetchVideos(ids, after, limit, kind),
      idsKey ? idsKey.split(",") : [],
    );
    loaderRef.current = loader;
    loadingRef.current = false;
    setVideos([]);
    setLoadFailed(false);
    setHasMore(loader.hasMore);
    void loadMore();
  }, [services, idsKey, reloadToken, kind, loadMore]);

  // 一番下が見えたら続きを読み込む
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore, hasMore]);

  const empty = idsKey !== null && videos.length === 0 && !loading && !hasMore && !loadFailed;

  return (
    <>
      <section className="screen" aria-labelledby={labelledBy} hidden={playing !== null}>
        {header}
        {empty && emptyMessage}

        {videos.length > 0 && (
          <VideoGrid videos={videos} channelTitles={channelTitles} shorts={kind === "short"} onOpen={open} />
        )}

        {loading && <p>読み込み中…</p>}
        {loadFailed && (
          <p className="message error" role="alert">
            {videos.length === 0 ? "動画を読み込めませんでした。" : "続きを読み込めませんでした。"}{" "}
            <button type="button" className="link" onClick={() => void loadMore()}>
              もう一度読み込む
            </button>
          </p>
        )}
        {hasMore && !loading && !loadFailed && (
          <div className="load-more">
            <button type="button" onClick={() => void loadMore()}>
              もっと見る
            </button>
          </div>
        )}
        <div ref={sentinelRef} aria-hidden="true" />
      </section>
      {playing && (
        <PlayerScreen
          uid={uid}
          video={playing}
          channelTitle={channelTitles.get(playing.channelId) ?? ""}
          onBack={close}
          onRemoved={(id) => removeVideos([id])}
        />
      )}
    </>
  );
}
