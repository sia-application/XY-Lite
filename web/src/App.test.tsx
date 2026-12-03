import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { BackendError, ServicesContext, type Services } from "./services";
import { alice, createFakeServices, feedVideo } from "./testing/fakeServices";
import { browserBack } from "./testing/history";

function renderApp(services: Services) {
  return render(
    <ServicesContext.Provider value={services}>
      <App />
    </ServicesContext.Provider>,
  );
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("画面の切り替え", () => {
  it("ログイン状態の確認中は読み込み中を表示する", () => {
    renderApp(createFakeServices().services);
    expect(screen.getByText("読み込み中…")).toBeTruthy();
  });

  it("未ログインならログイン画面を表示し、ボタンでログインする", async () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(null));
    fireEvent.click(screen.getByRole("button", { name: "Google でログイン" }));
    expect(fake.services.login).toHaveBeenCalled();
  });

  it("ログインに失敗したらメッセージを表示する", async () => {
    const fake = createFakeServices({ login: vi.fn(async () => Promise.reject(new Error("popup closed"))) });
    renderApp(fake.services);
    act(() => fake.pushUser(null));
    fireEvent.click(screen.getByRole("button", { name: "Google でログイン" }));
    expect((await screen.findByRole("alert")).textContent).toContain("ログインできませんでした");
  });

  it("YouTube 未連携なら連携画面を表示し、ボタンで Google の認可画面へ移動する", async () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: false, lastSyncedAt: null }));
    expect(screen.getByRole("heading", { name: "YouTube と連携する" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "YouTube と連携する" }));
    await vi.waitFor(() => expect(fake.services.navigate).toHaveBeenCalledWith("https://accounts.google.com/auth"));
  });

  it("以前連携していて権限が切れた場合は再連携を求める", () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: false, lastSyncedAt: new Date() }));
    expect(screen.getByRole("heading", { name: "YouTube にもう一度連携してください" })).toBeTruthy();
  });

  it("連携の開始に失敗したらメッセージを表示する", async () => {
    const fake = createFakeServices({
      startYoutubeLink: vi.fn(async () => Promise.reject(new BackendError("unavailable"))),
    });
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: false, lastSyncedAt: null }));
    fireEvent.click(screen.getByRole("button", { name: "YouTube と連携する" }));
    expect((await screen.findByRole("alert")).textContent).toContain("時間をおいて");
    expect(fake.services.navigate).not.toHaveBeenCalled();
  });

  it("連携画面からキャンセルで戻ったら、その旨を表示し URL から結果を消す", () => {
    window.history.replaceState(null, "", "/?link=cancelled");
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: false, lastSyncedAt: null }));
    expect(screen.getByRole("alert").textContent).toContain("キャンセル");
    expect(window.location.search).toBe("");
  });

  it("プロフィールを読めなければエラーを表示する", () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.failProfile());
    expect(screen.getByRole("alert").textContent).toContain("読み込みに失敗しました");
  });

  it("連携済みならフィード画面。チャンネル・設定ボタンでそれぞれの画面に切り替わる", async () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: true, lastSyncedAt: new Date() }));
    expect(screen.getByRole("heading", { name: "フィード" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "チャンネル" }));
    expect(screen.getByRole("heading", { name: /登録チャンネル/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "フィード" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(await screen.findByRole("heading", { name: "フィード" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    expect(screen.getByRole("heading", { name: "設定" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(await screen.findByRole("heading", { name: "フィード" })).toBeTruthy();
  });

  it("登録チャンネルの画面の「更新」で見つかった新着は、フィードに戻ると一覧の上に出る", async () => {
    const videos = [feedVideo("v1", "UC1", 60)];
    const fake = createFakeServices({}, videos);
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: true, lastSyncedAt: new Date() }));
    act(() => fake.pushSubscriptions([{ channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" }]));
    await screen.findByText("動画 v1");

    fireEvent.click(screen.getByRole("button", { name: "チャンネル" }));
    videos.push(feedVideo("n1", "UC1", 1));
    fake.services.refreshFeed = vi.fn(async () => 1);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("status")).textContent).toContain("新着 1 本。");
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));

    await screen.findByText("動画 n1");
    const titles = screen
      .getAllByRole("button", { name: /^動画 / })
      .map((b) => b.querySelector(".video-title")?.textContent);
    expect(titles).toEqual(["動画 n1", "動画 v1"]);
  });

  it("連携画面からもログアウトできる", () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: false, lastSyncedAt: null }));
    fireEvent.click(screen.getByRole("button", { name: "ログアウト" }));
    expect(fake.services.logout).toHaveBeenCalled();
  });
});

describe("ブラウザ・スマホの「戻る」", () => {
  function signedIn() {
    const fake = createFakeServices({}, [feedVideo("v1", "UC1", 1), feedVideo("v2", "UC1", 2)]);
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: true, lastSyncedAt: new Date() }));
    act(() => fake.pushSubscriptions(subs));
    return fake;
  }
  const subs = [{ channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" }];
  /** 登録チャンネル画面を開く（偽の Services は最後に監視を始めた画面に通知するので、開いてから届ける）。 */
  function openChannels(fake: ReturnType<typeof signedIn>) {
    fireEvent.click(screen.getByRole("button", { name: "チャンネル" }));
    act(() => fake.pushSubscriptions(subs));
  }
  const heading = (name: string | RegExp) => screen.queryByRole("heading", { level: 2, name });

  it("登録チャンネル・設定の画面から、ブラウザの「戻る」でフィードに戻る", async () => {
    signedIn();
    fireEvent.click(screen.getByRole("button", { name: "チャンネル" }));
    expect(heading(/登録チャンネル/)).toBeTruthy();
    await browserBack();
    expect(heading("フィード")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    expect(heading("設定")).toBeTruthy();
    await browserBack();
    expect(heading("フィード")).toBeTruthy();
    expect(heading("設定")).toBeNull();
  });

  it("フィード → 登録チャンネル → チャンネル → 動画詳細と開き、「戻る」で 1 つずつ戻る", async () => {
    const fake = signedIn();
    await screen.findByText("動画 v1");
    openChannels(fake);
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    expect(heading("チャンネル1")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /動画 v2/ }));
    expect(heading("動画 v2")).toBeTruthy();

    await browserBack();
    expect(heading("動画 v2")).toBeNull();
    expect(heading("チャンネル1")).toBeTruthy();

    await browserBack();
    expect(heading("チャンネル1")).toBeNull();
    expect(heading(/登録チャンネル/)).toBeTruthy();

    await browserBack();
    expect(heading(/登録チャンネル/)).toBeNull();
    expect(heading("フィード")).toBeTruthy();
  });

  it("画面の「戻る」ボタンでも同じ順に戻り、ブラウザの履歴も 1 つずつ戻る", async () => {
    const fake = signedIn();
    openChannels(fake);
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    fireEvent.click(await screen.findByRole("button", { name: /動画 v1/ }));
    expect(window.history.state).toEqual({ xyLiteView: "channels", xyLiteChannel: "UC1", xyLitePlayer: "v1" });

    fireEvent.click(screen.getByRole("button", { name: "← 戻る" }));
    expect(await screen.findByRole("heading", { level: 2, name: "チャンネル1" })).toBeTruthy();
    expect(window.history.state).toEqual({ xyLiteView: "channels", xyLiteChannel: "UC1" });

    fireEvent.click(screen.getByRole("button", { name: /登録チャンネルに戻る/ }));
    expect(await screen.findByRole("heading", { level: 2, name: /登録チャンネル/ })).toBeTruthy();
    expect(window.history.state).toEqual({ xyLiteView: "channels" });
  });
});
