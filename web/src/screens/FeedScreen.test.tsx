import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendError, ServicesContext, type Services } from "../services";
import { createFakeServices } from "../testing/fakeServices";
import FeedScreen from "./FeedScreen";

function renderFeed(services: Services, notice: { tone: "info" | "error"; text: string } | null = null) {
  return render(
    <ServicesContext.Provider value={services}>
      <FeedScreen uid="alice" notice={notice} />
    </ServicesContext.Provider>,
  );
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  localStorage.clear();
  cleanup();
  vi.restoreAllMocks();
});

describe("FeedScreen（登録チャンネル一覧）", () => {
  it("登録チャンネルを件数つきで表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services, { tone: "info", text: "YouTube と連携しました。" });
    expect(screen.getByText("読み込み中…")).toBeTruthy();
    act(() =>
      fake.pushSubscriptions([
        { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "https://img/1" },
        { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" },
      ]),
    );
    expect(screen.getByRole("heading", { name: "登録チャンネル（2 件）" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("status").textContent).toContain("連携しました");
  });

  it("登録が 0 件なら案内を表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions([]));
    expect(screen.getByText(/登録チャンネルがありません/)).toBeTruthy();
  });

  it("更新ボタンで同期し、件数を表示する", async () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("status")).textContent).toContain("3 件");
    expect(fake.services.syncSubscriptions).toHaveBeenCalledOnce();
  });

  it("上限超過で同期に失敗したら、その旨を表示する", async () => {
    const fake = createFakeServices({
      syncSubscriptions: vi.fn(async () => Promise.reject(new BackendError("quota_exceeded"))),
    });
    renderFeed(fake.services);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("alert")).textContent).toContain("利用上限");
  });

  it("チャンネルごとの取り込み状況と全体の進み具合を表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() =>
      fake.pushSubscriptions([
        { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" },
        { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" },
      ]),
    );
    expect(fake.services.watchChannels).toHaveBeenCalledWith(["UC1", "UC2"], expect.any(Function), expect.any(Function));
    act(() =>
      fake.pushChannels([
        { channelId: "UC1", status: "done", videoCount: 120, resumeAt: null },
        { channelId: "UC2", status: "running", videoCount: 50, resumeAt: null },
      ]),
    );
    expect(screen.getByText("120 本")).toBeTruthy();
    expect(screen.getByText("取り込み中（50 本）")).toBeTruthy();
    expect(screen.getByText("過去動画の取り込み: 1 / 2 チャンネル完了（計 170 本）")).toBeTruthy();
  });

  it("登録チャンネルの顔ぶれが変わらなければ、監視をやり直さない", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    const subs = [{ channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" }];
    act(() => fake.pushSubscriptions(subs));
    act(() => fake.pushSubscriptions([{ ...subs[0], channelTitle: "名前が変わった" }]));
    expect(fake.services.watchChannels).toHaveBeenCalledTimes(1);
    act(() => fake.pushSubscriptions([...subs, { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" }]));
    expect(fake.services.watchChannels).toHaveBeenCalledTimes(2);
  });

  it("取り込み状況を読み込めなければエラーを表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions([{ channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" }]));
    act(() => fake.failChannels());
    expect(screen.getByRole("alert").textContent).toContain("取り込み状況を読み込めませんでした");
  });

  it("最初は YouTube と同じ順に並び、名前順に切り替えると次回も名前順になる", () => {
    const fake = createFakeServices();
    const subs = [
      { channelId: "UC1", channelTitle: "あ", thumbnailUrl: "", position: 1 },
      { channelId: "UC2", channelTitle: "い", thumbnailUrl: "", position: 0 },
    ];
    const titles = () => screen.getAllByRole("listitem").map((li) => li.textContent);
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    expect(titles()).toEqual(["い", "あ"]);

    fireEvent.change(screen.getByRole("combobox", { name: /並び順/ }), { target: { value: "name" } });
    expect(titles()).toEqual(["あ", "い"]);

    cleanup();
    const again = createFakeServices();
    renderFeed(again.services);
    act(() => again.pushSubscriptions(subs));
    expect(titles()).toEqual(["あ", "い"]);
  });

  it("一覧を読み込めなければエラーを表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() => fake.failSubscriptions());
    expect(screen.getByRole("alert").textContent).toContain("読み込めませんでした");
  });
});
