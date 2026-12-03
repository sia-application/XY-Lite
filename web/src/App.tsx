import { useEffect, useState } from "react";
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
  const [view, setView] = useState<"feed" | "settings">("feed");
  const [notice] = useState(() => linkResultMessage(takeLinkResult()));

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
  if (view === "settings") return <SettingsScreen user={user} onBack={() => setView("feed")} />;
  if (!profile.youtubeLinked) {
    return <LinkYoutubeScreen notice={notice} relink={profile.lastSyncedAt !== null} />;
  }
  return (
    <>
      <nav className="nav">
        <button type="button" className="link" onClick={() => setView("settings")}>
          設定
        </button>
      </nav>
      <FeedScreen uid={user.uid} notice={notice} />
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
