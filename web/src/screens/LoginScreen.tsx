import { useState } from "react";
import { useServices } from "../services";

export default function LoginScreen() {
  const services = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function login() {
    setBusy(true);
    setError(null);
    try {
      await services.login();
    } catch (e) {
      console.error(e);
      setError("ログインできませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="screen" aria-labelledby="login-title">
      <h2 id="login-title">YouTube を、登録チャンネルだけで。</h2>
      <p>XY Lite は、YouTube の登録チャンネルの動画だけを新しい順に表示します。おすすめや関連動画は表示しません。</p>
      <button type="button" className="primary" onClick={login} disabled={busy}>
        Google でログイン
      </button>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
