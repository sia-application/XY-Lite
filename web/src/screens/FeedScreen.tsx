import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  backfillSummary,
  updateSubscriptionsAndFeed,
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
  /** フィードが画面に出ているか（登録チャンネル・設定の画面を開いている間は false）。 */
  active?: boolean;
  /** 値が変わると、新着を一覧の上に足す（登録チャンネルの画面の「更新」で新着があったとき）。 */
  newVideosSignal?: number;
}

/** 登録チャンネルの動画を新しい順に並べたフィード（FR2）。 */
export default function FeedScreen({ uid, notice, nav, active = true, newVideosSignal = 0 }: Props) {
  const services = useServices();
  const [subs, setSubs] = useState<SubscriptionItem[] | null>(null);
  const [subsError, setSubsError] = useState(false);
  const [progress, setProgress] = useState<Map<string, ChannelProgress>>(new Map());
  const [reloadToken, setReloadToken] = useState(0);
  const [newVideosToken, setNewVideosToken] = useState(0);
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

  // 開いたときに、裏で新着を確かめてもらう。新着があれば一覧の上に足す（FR5, NFR2）。失敗しても何も出さない
  useEffect(() => {
    let cancelled = false;
    services
      .refreshFeed(false)
      .then((added) => {
        if (!cancelled && added > 0) setNewVideosToken((n) => n + 1);
      })
      .catch((error: unknown) => console.error("refreshFeed failed", error));
    return () => {
      cancelled = true;
    };
  }, [services, uid]);

  // 登録チャンネルの画面の「更新」で新着が見つかったら、フィードに戻ったときに一覧の上に足す
  useEffect(() => {
    if (newVideosSignal > 0) setNewVideosToken((n) => n + 1);
  }, [newVideosSignal]);

  /** 登録チャンネルを同期してから新着を確かめ、フィードを読み直す。 */
  async function refresh() {
    setSyncing(true);
    setMessage(null);
    const result = await updateSubscriptionsAndFeed(services);
    setMessage(result.message);
    if (result.changed) setReloadToken((n) => n + 1);
    setSyncing(false);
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
      newVideosToken={newVideosToken}
      active={active}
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
