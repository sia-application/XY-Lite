import { useEffect, useState } from "react";
import { fetchHealth, type Health } from "./api";

type ServerStatus =
  | { kind: "checking" }
  | { kind: "ok"; time: string }
  | { kind: "error" };

interface AppProps {
  checkHealth?: () => Promise<Health>;
}

export default function App({ checkHealth = fetchHealth }: AppProps) {
  const [status, setStatus] = useState<ServerStatus>({ kind: "checking" });

  useEffect(() => {
    let active = true;
    checkHealth()
      .then((health) => active && setStatus({ kind: "ok", time: health.time }))
      .catch((error: unknown) => {
        console.error(error);
        if (active) setStatus({ kind: "error" });
      });
    return () => {
      active = false;
    };
  }, [checkHealth]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>XY Lite</h1>
      </header>
      <main className="feed" aria-label="フィード">
        <p className="feed-empty">まだ動画がありません。ログインと登録チャンネルの取り込みは、次の段階で追加されます。</p>
      </main>
      <footer className="app-footer" role="status">
        {status.kind === "checking" && "サーバー: 確認中…"}
        {status.kind === "ok" && `サーバー: 接続OK（${new Date(status.time).toLocaleString("ja-JP")}）`}
        {status.kind === "error" && "サーバー: 接続できません"}
      </footer>
    </div>
  );
}
