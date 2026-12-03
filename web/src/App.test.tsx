import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { BackendError, ServicesContext, type Services } from "./services";
import { alice, createFakeServices } from "./testing/fakeServices";

function renderApp(services: Services) {
  return render(
    <ServicesContext.Provider value={services}>
      <App />
    </ServicesContext.Provider>,
  );
}

beforeEach(() => {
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

  it("連携済みならフィード画面、設定ボタンで設定画面に切り替わる", () => {
    const fake = createFakeServices();
    renderApp(fake.services);
    act(() => fake.pushUser(alice));
    act(() => fake.pushProfile({ youtubeLinked: true, lastSyncedAt: new Date() }));
    expect(screen.getByRole("heading", { name: /登録チャンネル/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    expect(screen.getByRole("heading", { name: "設定" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByRole("heading", { name: /登録チャンネル/ })).toBeTruthy();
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
