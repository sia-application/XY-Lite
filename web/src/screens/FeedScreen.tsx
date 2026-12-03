import { useEffect, useState } from "react";
import { backendErrorMessage, useServices, type SubscriptionItem } from "../services";

interface Props {
  uid: string;
  notice: { tone: "info" | "error"; text: string } | null;
}

/** U2 時点のフィード画面。登録チャンネルの一覧を表示する（動画の一覧は U4 で追加）。 */
export default function FeedScreen({ uid, notice }: Props) {
  const services = useServices();
  const [items, setItems] = useState<SubscriptionItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState(notice);

  useEffect(
    () =>
      services.watchSubscriptions(uid, setItems, (error) => {
        console.error(error);
        setLoadError(true);
      }),
    [services, uid],
  );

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
      {items === null && !loadError && <p>読み込み中…</p>}
      {items?.length === 0 && <p>登録チャンネルがありません。YouTube でチャンネルを登録してから「更新」を押してください。</p>}
      {items && items.length > 0 && (
        <ul className="channel-list">
          {items.map((item) => (
            <li key={item.channelId}>
              {item.thumbnailUrl && <img src={item.thumbnailUrl} alt="" width={40} height={40} loading="lazy" />}
              <span>{item.channelTitle}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
