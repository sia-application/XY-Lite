import { useEffect, useMemo, useState } from "react";
import {
  backendErrorMessage,
  backfillLabel,
  backfillSummary,
  sortSubscriptions,
  useServices,
  type ChannelProgress,
  type SubscriptionItem,
  type SubscriptionOrder,
} from "../services";

const ORDER_KEY = "xy-lite.subscriptionOrder";

function loadOrder(): SubscriptionOrder {
  try {
    return localStorage.getItem(ORDER_KEY) === "name" ? "name" : "youtube";
  } catch {
    return "youtube";
  }
}

interface Props {
  uid: string;
  notice: { tone: "info" | "error"; text: string } | null;
}

/** U3 時点のフィード画面。登録チャンネルの一覧と過去動画の取り込み状況を表示する（動画の一覧は U4 で追加）。 */
export default function FeedScreen({ uid, notice }: Props) {
  const services = useServices();
  const [items, setItems] = useState<SubscriptionItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState(notice);
  const [progress, setProgress] = useState<Map<string, ChannelProgress>>(new Map());
  const [progressError, setProgressError] = useState(false);
  const [order, setOrder] = useState<SubscriptionOrder>(loadOrder);
  const sorted = useMemo(() => (items ? sortSubscriptions(items, order) : null), [items, order]);

  function changeOrder(next: SubscriptionOrder) {
    setOrder(next);
    try {
      localStorage.setItem(ORDER_KEY, next);
    } catch {
      // 保存できなくても、この画面では切り替わる
    }
  }

  useEffect(
    () =>
      services.watchSubscriptions(uid, setItems, (error) => {
        console.error(error);
        setLoadError(true);
      }),
    [services, uid],
  );

  // 登録チャンネルの顔ぶれが変わったときだけ、取り込み状況の監視をやり直す
  const idsKey = useMemo(() => (items ? items.map((i) => i.channelId).sort().join(",") : ""), [items]);
  useEffect(() => {
    if (!idsKey) return;
    setProgressError(false);
    return services.watchChannels(idsKey.split(","), setProgress, (error) => {
      console.error(error);
      setProgressError(true);
    });
  }, [services, idsKey]);

  const summary = items && progress.size > 0 ? backfillSummary(items.map((i) => i.channelId), progress) : null;

  async function sync() {
    setSyncing(true);
    setMessage(null);
    try {
      const count = await services.syncSubscriptions();
      setMessage({ tone: "info", text: `登録チャンネルを更新しました（${count} 件）。` });
    } catch (e) {
      setMessage({ tone: "error", text: backendErrorMessage(e) });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="screen" aria-labelledby="feed-title">
      <div className="toolbar">
        <h2 id="feed-title">登録チャンネル{items ? `（${items.length} 件）` : ""}</h2>
        <button type="button" onClick={sync} disabled={syncing}>
          {syncing ? "更新中…" : "更新"}
        </button>
      </div>
      {message && (
        <p className={`message ${message.tone}`} role={message.tone === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      )}
      {loadError && (
        <p className="message error" role="alert">
          登録チャンネルを読み込めませんでした。ページを再読み込みしてください。
        </p>
      )}
      {summary && <p className="backfill-summary">{summary}</p>}
      {progressError && (
        <p className="message error" role="alert">
          過去動画の取り込み状況を読み込めませんでした。
        </p>
      )}
      {items === null && !loadError && <p>読み込み中…</p>}
      {items?.length === 0 && <p>登録チャンネルがありません。YouTube でチャンネルを登録してから「更新」を押してください。</p>}
      {sorted && sorted.length > 0 && (
        <label className="order-select">
          並び順{" "}
          <select value={order} onChange={(e) => changeOrder(e.target.value as SubscriptionOrder)}>
            <option value="youtube">YouTube と同じ</option>
            <option value="name">名前順</option>
          </select>
        </label>
      )}
      {sorted && sorted.length > 0 && (
        <ul className="channel-list">
          {sorted.map((item) => (
            <li key={item.channelId}>
              {item.thumbnailUrl && <img src={item.thumbnailUrl} alt="" width={40} height={40} loading="lazy" />}
              <span>{item.channelTitle}</span>
              <small className={`backfill ${progress.get(item.channelId)?.status ?? ""}`}>
                {backfillLabel(progress.get(item.channelId))}
              </small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
