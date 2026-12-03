import { useMemo, useState } from "react";
import { backfillLabel, type ChannelProgress, type SubscriptionItem, type VideoKind } from "../services";
import FavoritesView from "./FavoritesView";
import VideoList from "./VideoList";

interface Props {
  uid: string;
  channel: SubscriptionItem;
  progress: ChannelProgress | undefined;
  onBack: () => void;
}

type Tab = VideoKind | "favorites";

const TABS: ReadonlyArray<{ tab: Tab; label: string }> = [
  { tab: "video", label: "動画" },
  { tab: "short", label: "ショート" },
  { tab: "live", label: "ライブ" },
  { tab: "favorites", label: "お気に入り" },
];

const EMPTY_MESSAGES: Record<VideoKind, string> = {
  video: "動画がありません。",
  short: "ショートはありません。",
  live: "ライブ配信はありません。",
};

/**
 * 登録チャンネル 1 つ分の動画を新しい順に並べた画面（FR2.4）。
 * 通常動画・ショート・ライブ配信をタブで分け（FR2.5）、その右のタブでこのチャンネルのお気に入りを表示する（FR2.6）。
 */
export default function ChannelVideosScreen({ uid, channel, progress, onBack }: Props) {
  const channelIds = useMemo(() => [channel.channelId], [channel.channelId]);
  const channelTitles = useMemo(
    () => new Map([[channel.channelId, channel.channelTitle]]),
    [channel.channelId, channel.channelTitle],
  );
  const importing = progress !== undefined && progress.status !== "done" && progress.status !== "error";
  const [tab, setTab] = useState<Tab>("video");
  const labelledBy = "channel-videos-title";

  const header = (
    <>
      <div className="toolbar">
        <button type="button" className="link" onClick={onBack}>
          ← 登録チャンネルに戻る
        </button>
      </div>
      <div className="channel-heading">
        {channel.thumbnailUrl && <img src={channel.thumbnailUrl} alt="" width={48} height={48} />}
        <div>
          <h2 id={labelledBy}>{channel.channelTitle}</h2>
          <p className={`backfill ${progress?.status ?? ""}`}>
            {backfillLabel(progress)}
            {backfillLabel(progress) && " ・ "}
            <a
              href={`https://www.youtube.com/channel/${encodeURIComponent(channel.channelId)}`}
              target="_blank"
              rel="noreferrer"
            >
              YouTube で開く
            </a>
          </p>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="動画の種類">
        {TABS.map((t) => (
          <button
            key={t.tab}
            type="button"
            role="tab"
            aria-selected={tab === t.tab}
            className={tab === t.tab ? "tab selected" : "tab"}
            onClick={() => setTab(t.tab)}
          >
            {t.label}
          </button>
        ))}
      </div>
    </>
  );

  if (tab === "favorites") {
    return (
      <FavoritesView
        uid={uid}
        channelId={channel.channelId}
        channelTitles={channelTitles}
        labelledBy={labelledBy}
        header={header}
      />
    );
  }

  return (
    <VideoList
      uid={uid}
      channelIds={channelIds}
      channelTitles={channelTitles}
      labelledBy={labelledBy}
      kind={tab}
      header={header}
      emptyMessage={
        <p>{importing ? "過去動画を取り込み中です。しばらくしてから開き直してください。" : EMPTY_MESSAGES[tab]}</p>
      }
    />
  );
}
