import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  backendErrorMessage,
  backfillSummary,
  useServices,
  type ChannelProgress,
  type SubscriptionItem,
} from "../services";
import VideoList from "./VideoList";

interface Props {
  uid: string;
  notice: { tone: "info" | "error"; text: string } | null;
  /** フィードの上に出すナビゲーション。動画詳細画面を開いている間はフィードと一緒に隠す。 */
  nav?: ReactNode;
}

/** 登録チャンネルの動画を新しい順に並べたフィード（FR2）。 */
export default function FeedScreen({ uid, notice, nav }: Props) {
  const services = useServices();
  const [subs, setSubs] = useState<SubscriptionItem[] | null>(null);
  const [subsError, setSubsError] = useState(false);
  const [progress, setProgress] = useState<Map<string, ChannelProgress>>(new Map());
  const [reloadToken, setReloadToken] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState(notice);

  useEffect(
    () =>
      services.watchSubscriptions(uid, setSubs, (error) => {
        console.error(error);
        setSubsError(true);
      }),
    [services, uid],
  );

  const channelTitles = useMemo(() => new Map((subs ?? []).map((s) => [s.channelId, s.channelTitle])), [subs]);
  const idsKey = useMemo(() => (subs ? subs.map((s) => s.channelId).sort().join(",") : null), [subs]);

  useEffect(() => {
    if (!idsKey) return;
    return services.watchChannels(idsKey.split(","), setProgress, (error) => console.error(error));
  }, [services, idsKey]);

  async function refresh() {
    setSyncing(true);
    setMessage(null);
    try {
      const count = await services.syncSubscriptions();
      setMessage({ tone: "info", text: `登録チャンネルを更新しました（${count} 件）。` });
      setReloadToken((n) => n + 1);
    } catch (e) {
      setMessage({ tone: "error", text: backendErrorMessage(e) });
    } finally {
      setSyncing(false);
    }
  }

  const summary =
    subs && progress.size > 0
      ? backfillSummary(
          subs.map((s) => s.channelId),
          progress,
        )
      : null;
  const stillImporting = summary !== null && !summary.startsWith("過去動画の取り込みはすべて完了");
  const channelIds = useMemo(() => (subs ? subs.map((s) => s.channelId) : null), [subs]);

  return (
    <VideoList
      uid={uid}
      channelIds={channelIds}
      channelTitles={channelTitles}
      reloadToken={reloadToken}
      labelledBy="feed-title"
      header={
        <>
          {nav}
          <div className="toolbar">
            <h2 id="feed-title">フィード</h2>
            <button type="button" onClick={refresh} disabled={syncing}>
              {syncing ? "更新中…" : "更新"}
            </button>
          </div>
          {message && (
            <p className={`message ${message.tone}`} role={message.tone === "error" ? "alert" : "status"}>
              {message.text}
            </p>
          )}
          {summary && stillImporting && <p className="backfill-summary">{summary}</p>}
          {subsError && (
            <p className="message error" role="alert">
              登録チャンネルを読み込めませんでした。ページを再読み込みしてください。
            </p>
          )}
          {subs === null && !subsError && <p>読み込み中…</p>}
        </>
      }
      emptyMessage={
        subs?.length === 0 ? (
          <p>登録チャンネルがありません。YouTube でチャンネルを登録してから「更新」を押してください。</p>
        ) : (
          <p>
            {stillImporting
              ? "過去動画を取り込み中です。しばらくしてから「更新」を押してください。"
              : "動画がありません。"}
          </p>
        )
      }
    />
  );
}
