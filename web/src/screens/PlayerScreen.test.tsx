import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServicesContext, type Services } from "../services";
import { browserBack } from "../testing/history";
import { createFakeServices, feedVideo } from "../testing/fakeServices";
import PlayerScreen from "./PlayerScreen";

const video = feedVideo("abcdefghijk", "UC1", 30);

function setup(overrides: Partial<Services> = {}) {
  const fake = createFakeServices(overrides, [video]);
  const onBack = vi.fn();
  const onRemoved = vi.fn();
  const view = render(
    <ServicesContext.Provider value={fake.services}>
      <PlayerScreen uid="alice" video={video} channelTitle="チャンネル1" onBack={onBack} onRemoved={onRemoved} />
    </ServicesContext.Provider>,
  );
  return { fake, onBack, onRemoved, view };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PlayerScreen（動画詳細画面）", () => {
  it("埋め込みプレーヤーを作り、タイトル・チャンネル名・YouTube へのリンクを表示する", () => {
    const { fake, view } = setup();
    expect(fake.services.createPlayer).toHaveBeenCalledWith(expect.any(HTMLElement), "abcdefghijk", expect.anything());
    expect(screen.getByRole("heading", { name: video.title })).toBeTruthy();
    expect(screen.getByText(/チャンネル1 ・ 30 分前/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "YouTube で開く" }).getAttribute("href")).toBe(
      "https://www.youtube.com/watch?v=abcdefghijk",
    );
    view.unmount();
    expect(fake.destroyPlayer).toHaveBeenCalled();
  });

  it("重ね表示ではなく 1 つの画面として表示し、動画のタイトルを見出しにする", () => {
    setup();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: video.title })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: video.title })).toBeTruthy();
  });

  it("開くと履歴を 1 つ積み、ブラウザの「戻る」で元の画面に戻る", async () => {
    const { onBack } = setup();
    expect(window.history.state).toEqual({ xyLitePlayer: "abcdefghijk" });
    await browserBack();
    expect(onBack).toHaveBeenCalled();
  });

  it("「戻る」ボタンは、積んだ履歴を戻して元の画面に戻る", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    setup();
    fireEvent.click(screen.getByRole("button", { name: "← 戻る" }));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("積んだ履歴がなくなっていれば、「戻る」ボタンでそのまま戻る", () => {
    const { onBack } = setup();
    window.history.replaceState(null, "");
    fireEvent.click(screen.getByRole("button", { name: "← 戻る" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("「見つからない」エラーなら、サーバーで確かめてから削除を伝える", async () => {
    const { fake, onRemoved } = setup({ checkVideos: vi.fn(async () => ["abcdefghijk"]) });
    act(() => fake.playerError(100));
    expect(screen.getByRole("alert").textContent).toContain("削除されたか、非公開");
    await vi.waitFor(() => expect(onRemoved).toHaveBeenCalledWith("abcdefghijk"));
    expect(fake.services.checkVideos).toHaveBeenCalledWith(["abcdefghijk"]);
  });

  it("サーバーが「まだ見られる」と答えたら削除しない。確認の失敗も無視する", async () => {
    const first = setup({ checkVideos: vi.fn(async () => []) });
    act(() => first.fake.playerError(100));
    await vi.waitFor(() => expect(first.fake.services.checkVideos).toHaveBeenCalled());
    expect(first.onRemoved).not.toHaveBeenCalled();
    cleanup();

    const second = setup({ checkVideos: vi.fn(async () => Promise.reject(new Error("quota"))) });
    act(() => second.fake.playerError(100));
    await vi.waitFor(() => expect(second.fake.services.checkVideos).toHaveBeenCalled());
    expect(second.onRemoved).not.toHaveBeenCalled();
  });

  it("埋め込み不可（101 / 150）は削除せず、YouTube で開くよう案内する。その他のエラーも案内する", () => {
    const { fake } = setup();
    act(() => fake.playerError(150));
    expect(screen.getByRole("alert").textContent).toContain("アプリ内で再生できません");
    act(() => fake.playerError(101));
    expect(screen.getByRole("alert").textContent).toContain("アプリ内で再生できません");
    act(() => fake.playerError(5));
    expect(screen.getByRole("alert").textContent).toContain("再生できませんでした");
    expect(fake.services.checkVideos).not.toHaveBeenCalled();
  });

  it("お気に入りに追加・解除でき、ボタンの表示が変わる（FR2.6）", async () => {
    const { fake } = setup();
    const button = () => screen.getByRole("button", { name: /お気に入り/ });
    expect(button().textContent).toBe("☆ お気に入りに追加");
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(fake.services.watchFavorite).toHaveBeenCalledWith("alice", "abcdefghijk", expect.any(Function), expect.any(Function));

    fireEvent.click(button());
    await vi.waitFor(() => expect(button().textContent).toBe("★ お気に入り"));
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(fake.services.setFavorite).toHaveBeenCalledWith("abcdefghijk", true);
    // 保存が終わるまでは押せない（二重に送らない）
    await vi.waitFor(() => expect((button() as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(button());
    await vi.waitFor(() => expect(button().textContent).toBe("☆ お気に入りに追加"));
    expect(fake.services.setFavorite).toHaveBeenLastCalledWith("abcdefghijk", false);
  });

  it("お気に入りの変更に失敗したら表示を元に戻し、その旨を出す", async () => {
    setup({ setFavorite: vi.fn(async () => Promise.reject(new Error("offline"))) });
    fireEvent.click(screen.getByRole("button", { name: /お気に入り/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("お気に入りを変更できませんでした");
    expect(screen.getByRole("button", { name: /お気に入り/ }).textContent).toBe("☆ お気に入りに追加");
  });

  it("見られなくなったと確かめられたお気に入りの動画は、お気に入りからも外す", async () => {
    const { fake, onRemoved } = setup({ checkVideos: vi.fn(async () => ["abcdefghijk"]) });
    fireEvent.click(screen.getByRole("button", { name: /お気に入り/ }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: /お気に入り/ }).textContent).toBe("★ お気に入り"));
    act(() => fake.playerError(100));
    await vi.waitFor(() => expect(onRemoved).toHaveBeenCalledWith("abcdefghijk"));
    await vi.waitFor(() => expect(fake.services.setFavorite).toHaveBeenLastCalledWith("abcdefghijk", false));
  });
});
