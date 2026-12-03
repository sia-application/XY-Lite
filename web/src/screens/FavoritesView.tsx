import { useEffect, useMemo, useState, type ReactNode } from "react";
import { sortFavorites, useServices, type FavoriteVideo, type VideoKind } from "../services";
import PlayerScreen from "./PlayerScreen";
import { usePlayerLayer } from "./usePlayerLayer";
import VideoGrid from "./VideoGrid";

interface Props {
  uid: string;
  channelId: string;
  channelTitles: Map<string, string>;
  /** 見出し要素の id（一覧の section の名前にする）。 */
  labelledBy: string;
  /** 一覧の上に出す見出し・タブ。動画詳細画面を開いている間は一覧と一緒に隠す。 */
  header: ReactNode;
}

const SECTIONS: ReadonlyArray<{ kind: VideoKind; label: string }> = [
  { kind: "video", label: "動画" },
  { kind: "short", label: "ショート" },
  { kind: "live", label: "ライブ" },
];

/** チャンネルのお気に入りを、動画・ショート・ライブに分けて、追加した新しい順に表示する（FR2.6）。 */
export default function FavoritesView({ uid, channelId, channelTitles, labelledBy, header }: Props) {
  const services = useServices();
  const [items, setItems] = useState<FavoriteVideo[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const { playing, open, close } = usePlayerLayer();

  useEffect(() => {
    setItems(null);
    setLoadFailed(false);
    return services.watchFavorites(uid, channelId, setItems, (error) => {
      console.error(error);
      setLoadFailed(true);
    });
  }, [services, uid, channelId]);

  const sorted = useMemo(() => (items ? sortFavorites(items) : null), [items]);

  return (
    <>
      <section className="screen" aria-labelledby={labelledBy} hidden={playing !== null}>
        {header}
        {loadFailed && (
          <p className="message error" role="alert">
            お気に入りを読み込めませんでした。ページを再読み込みしてください。
          </p>
        )}
        {sorted === null && !loadFailed && <p>読み込み中…</p>}
        {sorted?.length === 0 && (
          <p>お気に入りはまだありません。動画を開いて「☆ お気に入りに追加」を押すと、ここに表示されます。</p>
        )}
        {sorted &&
          sorted.length > 0 &&
          SECTIONS.map((section) => {
            const videos = sorted.filter((v) => v.kind === section.kind);
            const headingId = `favorites-${section.kind}`;
            return (
              <section key={section.kind} className="favorites-section" aria-labelledby={headingId}>
                <h3 id={headingId}>
                  {section.label}（{videos.length}）
                </h3>
                {videos.length > 0 ? (
                  <VideoGrid
                    videos={videos}
                    channelTitles={channelTitles}
                    shorts={section.kind === "short"}
                    onOpen={open}
                  />
                ) : (
                  <p className="video-meta">ありません。</p>
                )}
              </section>
            );
          })}
      </section>
      {playing && (
        <PlayerScreen
          uid={uid}
          video={playing}
          channelTitle={channelTitles.get(playing.channelId) ?? ""}
          onBack={close}
          onRemoved={() => {}}
        />
      )}
    </>
  );
}
