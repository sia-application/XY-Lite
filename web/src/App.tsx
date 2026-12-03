import { useEffect, useState } from "react";
import { useHistoryLayer } from "./history";
import { useScrollRestore } from "./scroll";
import ChannelsScreen from "./screens/ChannelsScreen";
import FeedScreen from "./screens/FeedScreen";
import LinkYoutubeScreen from "./screens/LinkYoutubeScreen";
import LoginScreen from "./screens/LoginScreen";
import SettingsScreen from "./screens/SettingsScreen";
import { linkResultMessage, useServices, type AppUser, type UserProfile } from "./services";

/** 連携から戻ってきたときの ?link= を一度だけ読み、URL からは消す。 */
function takeLinkResult(): string | null {
  const url = new URL(window.location.href);
  const result = url.searchParams.get("link");
  if (result !== null) {
    url.searchParams.delete("link");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  return result;
}

function SignedIn({ user }: { user: AppUser }) {
  const services = useServices();
  const [profile, setProfile] = useState<UserProfile | null | "error">(null);
  const [view, setView] = useState<"feed" | "channels" | "settings">("feed");
  const [notice] = useState(() => linkResultMessage(takeLinkResult()));
  // 登録チャンネルの画面の「更新」で見つかった新着を、フィードに知らせる
  const [newVideosSignal, setNewVideosSignal] = useState(0);
  // 登録チャンネル・設定は、画面の「戻る」でもブラウザ・スマホの「戻る」でもフィードの同じ位置に戻る
  const backToFeed = useHistoryLayer("View", view === "feed" ? null : view, () => setView("feed"));
  const rememberFeedScroll = useScrollRestore(view !== "feed");

  function open(next: "channels" | "settings") {
    rememberFeedScroll();
    setView(next);
  }

  useEffect(
    () =>
      services.watchProfile(user.uid, setProfile, (error) => {
        console.error(error);
        setProfile("error");
      }),
    [services, user.uid],
  );

  if (profile === "error") {
    return (
      <p className="message error" role="alert">
        読み込みに失敗しました。ページを再読み込みしてください。
      </p>
    );
  }
  if (profile === null) return <p>読み込み中…</p>;
  if (!profile.youtubeLinked) {
    return <LinkYoutubeScreen notice={notice} relink={profile.lastSyncedAt !== null} />;
  }
  // フィードは他の画面を開いている間も残しておき、戻ったときに読み直さない
  return (
    <>
      <div hidden={view !== "feed"}>
        <FeedScreen
          uid={user.uid}
          active={view === "feed"}
          newVideosSignal={newVideosSignal}
          notice={notice}
          nav={
            <nav className="nav">
              <button type="button" className="link" onClick={() => open("channels")}>
                チャンネル
              </button>
              <button type="button" className="link" onClick={() => open("settings")}>
                設定
              </button>
            </nav>
          }
        />
      </div>
      {view === "channels" && (
        <ChannelsScreen uid={user.uid} onBack={backToFeed} onNewVideos={() => setNewVideosSignal((n) => n + 1)} />
      )}
      {view === "settings" && <SettingsScreen user={user} onBack={backToFeed} />}
    </>
  );
}

export default function App() {
  const services = useServices();
  const [user, setUser] = useState<AppUser | null | undefined>(undefined);

  useEffect(() => services.onAuthChange(setUser), [services]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>XY Lite</h1>
      </header>
      <main>
        {user === undefined && <p>読み込み中…</p>}
        {user === null && <LoginScreen />}
        {user && <SignedIn user={user} />}
      </main>
    </div>
  );
}
