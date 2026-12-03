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

  it("一覧を読み込めなければエラーを表示する", () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() => fake.failSubscriptions());
    expect(screen.getByRole("alert").textContent).toContain("読み込めませんでした");
  });
});
