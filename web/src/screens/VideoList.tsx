import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { checkedVideoIds, compareVideos, FeedLoader } from "../feed";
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
  /** 値が変わると新着を問い合わせ、一覧の上に足す（アプリを開いたときの新着。FR5）。 */
  newVideosToken?: number;
  /** 一覧が画面に出ているか。ほかの画面を開いている間は、新着を足すのをフィードに戻るまで待つ。 */
  active?: boolean;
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
  newVideosToken = 0,
  active = true,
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
  const videosRef = useRef(videos);
  videosRef.current = videos;
  /** 足す前の新着。間が抜けるほど多いときは "reload"（最初から読み直す）。 */
  const [incoming, setIncoming] = useState<FeedVideo[] | "reload" | null>(null);
  const [ownReload, setOwnReload] = useState(0);
  /** 新着を足す直前のスクロール位置と高さ（足したあとに、見ていた動画が動かないようずらす）。 */
  const anchorRef = useRef<{ scrollY: number; height: number } | null>(null);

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
    setIncoming(null);
    setLoadFailed(false);
    setHasMore(loader.hasMore);
    void loadMore();
  }, [services, idsKey, reloadToken, ownReload, kind, loadMore]);

  // 新着があったら、一番新しい 30 本を問い合わせ、表示中の先頭より新しいものを足す準備をする
  useEffect(() => {
    if (newVideosToken === 0 || idsKey === null) return;
    let cancelled = false;
    const latest = new FeedLoader(
      (ids, after, limit) => services.fetchVideos(ids, after, limit, kind),
      idsKey ? idsKey.split(",") : [],
    );
    latest
      .nextPage()
      .then((page) => {
        if (cancelled) return;
        const shown = videosRef.current;
        const top = shown[0];
        const ids = new Set(shown.map((v) => v.videoId));
        const fresh = top ? page.filter((v) => !ids.has(v.videoId) && compareVideos(v, top) < 0) : page;
        // 30 本すべてが新しければ、その先にもまだ新着があって間が抜ける。表示中が空なら足すより読み直す
        if (!top || (fresh.length === page.length && latest.hasMore)) setIncoming("reload");
        else if (fresh.length > 0) {
          setIncoming((prev) => (prev === "reload" ? prev : [...fresh, ...(prev ?? [])]));
        }
      })
      .catch((error: unknown) => console.error("failed to load new videos", error));
    return () => {
      cancelled = true;
    };
    // idsKey・kind が変わったときは一覧ごと読み直すので、新着の問い合わせはしない（newVideosToken のときだけ動かす）
  }, [newVideosToken]);

  // 一覧が画面に出ていれば新着を足す。ほかの画面から戻ったときは、元のスクロール位置に戻したあとに足す
  useEffect(() => {
    if (incoming === null || !active || playing !== null) return;
    setIncoming(null);
    if (incoming === "reload") {
      setOwnReload((n) => n + 1);
      return;
    }
    anchorRef.current = { scrollY: window.scrollY, height: document.documentElement.scrollHeight };
    setVideos((prev) => {
      const ids = new Set(prev.map((v) => v.videoId));
      return [...incoming.filter((v) => !ids.has(v.videoId)), ...prev];
    });
    verify(incoming);
  }, [incoming, active, playing, verify]);

  // 足した分だけスクロール位置をずらし、読んでいた動画が画面の同じ位置に見えるようにする（一番上にいたときはずらさない）
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!anchor || anchor.scrollY <= 0) return;
    window.scrollTo(0, anchor.scrollY + document.documentElement.scrollHeight - anchor.height);
  }, [videos]);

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
