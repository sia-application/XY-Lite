import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkedVideoIds } from "../feed";
import { BackendError, ServicesContext, type FeedVideo, type Services } from "../services";
import { browserBack } from "../testing/history";
import { createFakeServices, feedVideo } from "../testing/fakeServices";
import FeedScreen from "./FeedScreen";

const subs = [
  { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "", position: 0 },
  { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "", position: 1 },
];

function setup(videos: FeedVideo[], overrides: Partial<Services> = {}) {
  const fake = createFakeServices(overrides, videos);
  const view = (active: boolean) => (
    <ServicesContext.Provider value={fake.services}>
      <FeedScreen uid="alice" notice={null} active={active} />
    </ServicesContext.Provider>
  );
  const { rerender } = render(view(true));
  return { ...fake, setActive: (active: boolean) => rerender(view(active)) };
}

/** 結果をあとから決められる Promise（開いたときの新着の確認の結果を、一覧の表示のあとに返すため）。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const titles = () => screen.queryAllByRole("button", { name: /^動画 / }).map((b) => b.querySelector(".video-title")?.textContent);

let scrollTo: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  checkedVideoIds.clear();
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FeedScreen（フィード）", () => {
  it("登録チャンネルの動画を新しい順に、チャンネル名と公開日時つきで表示する", async () => {
    const fake = setup([feedVideo("v1", "UC1", 120), feedVideo("v2", "UC2", 5), feedVideo("x", "UC9", 1)]);
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v2");
    expect(titles()).toEqual(["動画 v2", "動画 v1"]);
    expect(screen.getByText(/チャンネル2/).textContent).toContain("5 分前");
    expect(screen.getByText(/チャンネル1/).textContent).toContain("2 時間前");
    expect(fake.services.fetchVideos).toHaveBeenCalledWith(["UC1", "UC2"], null, 30, undefined);
  });

  it("30 本より多ければ「もっと見る」で続きを読み込む", async () => {
    const videos = Array.from({ length: 35 }, (_, i) => feedVideo(`v${String(i).padStart(2, "0")}`, "UC1", i + 1));
    const fake = setup(videos);
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v00");
    expect(titles()).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: "もっと見る" }));
    await screen.findByText("動画 v34");
    expect(titles()).toHaveLength(35);
    expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
  });

  it("表示した動画を裏で確かめ、削除された動画を一覧から消す。同じ動画は二度確かめない", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1), feedVideo("v2", "UC1", 2)], {
      checkVideos: vi.fn(async () => ["v2"]),
    });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");
    await vi.waitFor(() => expect(screen.queryByText("動画 v2")).toBeNull());
    expect(fake.services.checkVideos).toHaveBeenCalledWith(["v1", "v2"]);

    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await screen.findByRole("status");
    await vi.waitFor(() => expect(fake.services.fetchVideos).toHaveBeenCalledTimes(2));
    expect(fake.services.checkVideos).toHaveBeenCalledTimes(1);
  });

  it("確かめるのに失敗しても、一覧はそのまま", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1)], {
      checkVideos: vi.fn(async () => Promise.reject(new BackendError("quota_exceeded"))),
    });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");
    await vi.waitFor(() => expect(fake.services.checkVideos).toHaveBeenCalled());
    expect(screen.getByText("動画 v1")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("読み込みに失敗したらメッセージを出し、もう一度読み込める", async () => {
    let fail = true;
    const fake = createFakeServices({}, [feedVideo("v1", "UC1", 1)]);
    const ok = fake.services.fetchVideos;
    fake.services.fetchVideos = vi.fn(async (...args: Parameters<Services["fetchVideos"]>) => {
      if (fail) throw new Error("offline");
      return ok(...args);
    });
    render(
      <ServicesContext.Provider value={fake.services}>
        <FeedScreen uid="alice" notice={null} />
      </ServicesContext.Provider>,
    );
    act(() => fake.pushSubscriptions(subs));
    expect((await screen.findByRole("alert")).textContent).toContain("動画を読み込めませんでした");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    await screen.findByText("動画 v1");
  });

  it("動画がなければ、取り込み中かどうかで案内を変える", async () => {
    const fake = setup([]);
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画がありません。");
    act(() =>
      fake.pushChannels([
        { channelId: "UC1", status: "running", videoCount: 0, resumeAt: null },
        { channelId: "UC2", status: "done", videoCount: 0, resumeAt: null },
      ]),
    );
    expect(screen.getByText(/過去動画を取り込み中です/)).toBeTruthy();
    expect(screen.getByText("過去動画の取り込み: 1 / 2 チャンネル完了（計 0 本）")).toBeTruthy();
  });

  it("登録チャンネルが 0 件なら案内を表示する", async () => {
    const fake = setup([]);
    act(() => fake.pushSubscriptions([]));
    expect(screen.getByText(/登録チャンネルがありません/)).toBeTruthy();
    expect(fake.services.fetchVideos).not.toHaveBeenCalled();
  });

  it("登録チャンネルを読み込めなければエラーを表示する", () => {
    const fake = setup([]);
    act(() => fake.failSubscriptions());
    expect(screen.getByRole("alert").textContent).toContain("登録チャンネルを読み込めませんでした");
  });

  it("開いたときに裏で新着を確かめ、新着があれば一覧の上に重複なく足して確かめる", async () => {
    const videos = [feedVideo("v1", "UC1", 60), feedVideo("v2", "UC2", 30)];
    const result = deferred<number>();
    const fake = setup(videos, { refreshFeed: vi.fn(() => result.promise) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v2");
    expect(fake.services.refreshFeed).toHaveBeenCalledWith(false);

    videos.push(feedVideo("n1", "UC1", 2), feedVideo("n2", "UC2", 1));
    await act(async () => result.resolve(2));
    await screen.findByText("動画 n2");
    expect(titles()).toEqual(["動画 n2", "動画 n1", "動画 v2", "動画 v1"]);
    await vi.waitFor(() => expect(fake.services.checkVideos).toHaveBeenCalledWith(["n2", "n1"]));
    // 足すときは一覧を読み直さない（最初の 1 回と、新着の問い合わせの 1 回）
    expect(fake.services.fetchVideos).toHaveBeenCalledTimes(2);
  });

  it("新着がない・確かめられなかったときは何も変えない", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1)], { refreshFeed: vi.fn(async () => Promise.reject(new Error("x"))) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith("refreshFeed failed", expect.any(Error)));
    expect(fake.services.fetchVideos).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("新着が 30 本を超えるときは、間が抜けないよう最初から読み直す", async () => {
    const videos = [feedVideo("v1", "UC1", 600)];
    const result = deferred<number>();
    const fake = setup(videos, { refreshFeed: vi.fn(() => result.promise) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");

    videos.push(...Array.from({ length: 31 }, (_, i) => feedVideo(`n${String(i).padStart(2, "0")}`, "UC1", i + 1)));
    await act(async () => result.resolve(31));
    await screen.findByText("動画 n00");
    expect(titles()).toHaveLength(30);
    expect(titles()[29]).toBe("動画 n29");
    expect(screen.getByRole("button", { name: "もっと見る" })).toBeDefined();
  });

  it("下にスクロールして読んでいる途中なら、足した分だけスクロール位置をずらす", async () => {
    const videos = [feedVideo("v1", "UC1", 60)];
    const result = deferred<number>();
    const fake = setup(videos, { refreshFeed: vi.fn(() => result.promise) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");

    vi.spyOn(window, "scrollY", "get").mockReturnValue(500);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValueOnce(1000).mockReturnValue(1300);
    videos.push(feedVideo("n1", "UC1", 1));
    await act(async () => result.resolve(1));
    await screen.findByText("動画 n1");
    expect(scrollTo).toHaveBeenLastCalledWith(0, 800);
  });

  it("ほかの画面・動画詳細画面を開いている間は新着を足さず、戻ってから足す", async () => {
    const videos = [feedVideo("v1", "UC1", 60)];
    const result = deferred<number>();
    const fake = setup(videos, { refreshFeed: vi.fn(() => result.promise) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");

    // 登録チャンネル・設定の画面を開いている
    fake.setActive(false);
    videos.push(feedVideo("n1", "UC1", 1));
    await act(async () => result.resolve(1));
    await vi.waitFor(() => expect(fake.services.fetchVideos).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("動画 n1")).toBeNull();
    fake.setActive(true);
    await screen.findByText("動画 n1");
  });

  it("更新で同期のあとに新着を確かめ、同期が失敗しても新着は確かめる", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1)], { refreshFeed: vi.fn(async () => 0) });
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");

    fake.services.refreshFeed = vi.fn(async () => 2);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("status")).textContent).toBe("登録チャンネルを更新しました（3 件）。新着 2 本。");
    expect(fake.services.refreshFeed).toHaveBeenCalledWith(true);

    fake.services.syncSubscriptions = vi.fn(async () => Promise.reject(new BackendError("relink_required")));
    fake.services.refreshFeed = vi.fn(async () => 0);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("alert")).textContent).toContain("新着はありません。");
    expect(screen.getByRole("alert").textContent).toContain("連携が切れています");
    expect(fake.services.refreshFeed).toHaveBeenCalledWith(true);

    fake.services.syncSubscriptions = vi.fn(async () => 3);
    fake.services.refreshFeed = vi.fn(async () => Promise.reject(new BackendError("unavailable")));
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "登録チャンネルを更新しました（3 件）。新着を確認できませんでした。",
      ),
    );
  });

  it("更新で同期してフィードを読み直し、失敗したらその旨を表示する", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1)]);
    act(() => fake.pushSubscriptions(subs));
    await screen.findByText("動画 v1");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("status")).textContent).toContain("3 件");
    await vi.waitFor(() => expect(fake.services.fetchVideos).toHaveBeenCalledTimes(2));

    fake.services.syncSubscriptions = vi.fn(async () => Promise.reject(new BackendError("quota_exceeded")));
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("alert")).textContent).toContain("利用上限");
  });

  it("動画を選ぶとフィードから動画詳細画面に切り替わり、戻るとフィードの同じ位置に戻る", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1)]);
    act(() => fake.pushSubscriptions(subs));
    Object.defineProperty(window, "scrollY", { configurable: true, value: 1234 });
    fireEvent.click(await screen.findByRole("button", { name: /動画 v1/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "動画 v1" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "フィード" })).toBeNull();
    expect(fake.services.createPlayer).toHaveBeenCalledWith(expect.any(HTMLElement), "v1", expect.anything());
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

    await browserBack();
    expect(screen.queryByRole("heading", { level: 2, name: "動画 v1" })).toBeNull();
    expect(screen.getByRole("heading", { name: "フィード" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /動画 v1/ })).toBeTruthy();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 1234);
    expect(fake.services.fetchVideos).toHaveBeenCalledTimes(1);
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  });

  it("詳細画面で削除が確かめられた動画は、フィードからも消える", async () => {
    const fake = setup([feedVideo("v1", "UC1", 1), feedVideo("v2", "UC1", 2)]);
    act(() => fake.pushSubscriptions(subs));
    await vi.waitFor(() => expect(fake.services.checkVideos).toHaveBeenCalledTimes(1));
    fake.services.checkVideos = vi.fn(async () => ["v1"]);
    fireEvent.click(await screen.findByRole("button", { name: /動画 v1/ }));
    act(() => fake.playerError(100));
    await vi.waitFor(() => expect(fake.services.checkVideos).toHaveBeenCalledWith(["v1"]));
    await browserBack();
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: /動画 v1/ })).toBeNull());
    expect(screen.getByRole("button", { name: /動画 v2/ })).toBeTruthy();
  });
});
