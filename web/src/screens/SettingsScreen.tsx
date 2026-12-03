import { useState } from "react";
import { backendErrorMessage, useServices, type AppUser } from "../services";

interface Props {
  user: AppUser;
  onBack: () => void;
}

export default function SettingsScreen({ user, onBack }: Props) {
  const services = useServices();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deleteAll() {
    setDeleting(true);
    setError(null);
    try {
      await services.deleteMyData();
    } catch (e) {
      setError(backendErrorMessage(e));
      setDeleting(false);
    }
  }

  return (
    <section className="screen" aria-labelledby="settings-title">
      <div className="toolbar">
        <h2 id="settings-title">設定</h2>
        <button type="button" onClick={onBack}>
          戻る
        </button>
      </div>
      <p>ログイン中: {user.email ?? user.displayName ?? "（不明）"}</p>
      <button type="button" onClick={() => services.logout()}>
        ログアウト
      </button>

      <h3>アカウントとデータの削除</h3>
      <p>XY Lite に保存された登録チャンネルの情報と YouTube の連携を削除し、アカウントを消します。YouTube 上のデータは変わりません。</p>
      {!confirming ? (
        <button type="button" className="danger" onClick={() => setConfirming(true)}>
          アカウントとデータを削除
        </button>
      ) : (
        <div className="confirm" role="group" aria-label="削除の確認">
          <p>本当に削除しますか？元に戻せません。</p>
          <button type="button" className="danger" onClick={deleteAll} disabled={deleting}>
            {deleting ? "削除中…" : "削除する"}
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={deleting}>
            やめる
          </button>
        </div>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
