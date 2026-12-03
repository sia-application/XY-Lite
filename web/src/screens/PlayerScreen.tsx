import { useEffect, useRef, useState } from "react";
import { useHistoryLayer } from "../history";
import { formatPublished, useServices, youtubeWatchUrl, type FeedVideo } from "../services";

interface Props {
  /** ログイン中の利用者（お気に入りに使う）。 */
  uid: string;
  video: FeedVideo;
  channelTitle: string;
  onBack: () => void;
  /** 動画が削除・非公開になっていると確かめられたとき。 */
  onRemoved: (videoId: string) => void;
}

type PlayerError = "removed" | "embed" | "other";

/** 動画詳細画面。一覧から切り替わって開き、戻ると一覧の同じ位置に戻る（FR4）。お気に入りの追加・解除もここで行う（FR2.6）。 */
export default function PlayerScreen({ uid, video, channelTitle, onBack, onRemoved }: Props) {
  const services = useServices();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  /** お気に入りかどうか。読み込み中は null。 */
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [favoriteFailed, setFavoriteFailed] = useState(false);
  const favoriteRef = useRef(favorite);
  favoriteRef.current = favorite;

  useEffect(() => {
    setFavorite(null);
    setFavoriteFailed(false);
    return services.watchFavorite(uid, video.videoId, setFavorite, (e) => console.error("watchFavorite failed", e));
  }, [services, uid, video.videoId]);

  /** お気に入りを切り替える。押した直後に表示を変え、失敗したら元に戻して知らせる。 */
  async function toggleFavorite() {
    if (favorite === null || savingFavorite) return;
    const next = !favorite;
    setSavingFavorite(true);
    setFavoriteFailed(false);
    setFavorite(next);
    try {
      await services.setFavorite(video.videoId, next);
    } catch (e) {
      console.error("setFavorite failed", e);
      setFavorite(!next);
      setFavoriteFailed(true);
    } finally {
      setSavingFavorite(false);
    }
  }

  // ブラウザ・スマホの「戻る」で元の一覧に戻れるよう、開いたときに履歴を 1 つ積む
  const back = useHistoryLayer("Player", video.videoId, onBack);

  useEffect(() => {
    backRef.current?.focus();
  }, [video.videoId]);

  useEffect(() => {
    const container = frameRef.current;
    if (!container) return;
    setError(null);
    const player = services.createPlayer(container, video.videoId, {
      onError: (code) => {
        if (code === 100) {
          setError("removed");
          // 画面の申告だけでは消さず、サーバーで YouTube に確かめてから削除する
          services
            .checkVideos([video.videoId])
            .then(async (removed) => {
              if (!removed.includes(video.videoId)) return;
              onRemovedRef.current(video.videoId);
              // 見られなくなった動画はお気に入りからも外す
              if (favoriteRef.current) await services.setFavorite(video.videoId, false);
            })
            .catch((e: unknown) => console.error("checkVideos failed", e));
        } else if (code === 101 || code === 150) {
          setError("embed");
        } else {
          setError("other");
        }
      },
    });
    return () => player.destroy();
  }, [services, video.videoId]);

  const watchUrl = youtubeWatchUrl(video.videoId);

  return (
    <section className="screen video-detail" aria-labelledby="video-title">
      <div className="toolbar">
        <button type="button" className="link" ref={backRef} onClick={back}>
          ← 戻る
        </button>
      </div>
      <div className="player-frame" ref={frameRef} />
      {error === "removed" && (
        <p className="message error" role="alert">
          この動画は削除されたか、非公開になっています。
        </p>
      )}
      {error === "embed" && (
        <p className="message error" role="alert">
          この動画はアプリ内で再生できません。下の「YouTube で開く」から見てください。
        </p>
      )}
      {error === "other" && (
        <p className="message error" role="alert">
          再生できませんでした。時間をおいてもう一度お試しください。
        </p>
      )}
      <h2 id="video-title" className="player-title">
        {video.title}
      </h2>
      <p className="video-meta">
        {channelTitle} ・ {formatPublished(video.publishedAt)}
      </p>
      <div className="video-actions">
        <button
          type="button"
          className={favorite ? "favorite on" : "favorite"}
          aria-pressed={favorite === true}
          disabled={favorite === null || savingFavorite}
          onClick={() => void toggleFavorite()}
        >
          {favorite ? "★ お気に入り" : "☆ お気に入りに追加"}
        </button>
        <a href={watchUrl} target="_blank" rel="noreferrer">
          YouTube で開く
        </a>
      </div>
      {favoriteFailed && (
        <p className="message error" role="alert">
          お気に入りを変更できませんでした。時間をおいてもう一度お試しください。
        </p>
      )}
    </section>
  );
}
