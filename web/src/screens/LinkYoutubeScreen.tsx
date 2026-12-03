import { useState } from "react";
import { backendErrorMessage, useServices } from "../services";

interface Props {
  /** 連携から戻ってきたときの結果メッセージ */
  notice: { tone: "info" | "error"; text: string } | null;
  /** 以前は連携していたが、権限が切れた */
  relink: boolean;
}

export default function LinkYoutubeScreen({ notice, relink }: Props) {
  const services = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function startLink() {
    setBusy(true);
    setError(null);
    try {
      services.navigate(await services.startYoutubeLink());
    } catch (e) {
      setError(backendErrorMessage(e));
      setBusy(false);
    }
  }

  return (
    <section className="screen" aria-labelledby="link-title">
      <h2 id="link-title">{relink ? "YouTube にもう一度連携してください" : "YouTube と連携する"}</h2>
      {relink && <p>YouTube の権限の有効期限が切れたため、登録チャンネルを取り込めなくなっています。</p>}
      <p>
        登録チャンネルの一覧を読み取るために、YouTube の<strong>読み取り専用</strong>の権限をお願いします。XY Lite
        から動画の投稿・評価・チャンネル登録の変更をすることはありません。
      </p>
      <button type="button" className="primary" onClick={startLink} disabled={busy}>
        YouTube と連携する
      </button>
      {notice && (
        <p className={`message ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </p>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="link" onClick={() => services.logout()}>
        ログアウト
      </button>
    </section>
  );
}
