import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendError, ServicesContext, type Services } from "../services";
import { browserBack } from "../testing/history";
import { createFakeServices, feedVideo } from "../testing/fakeServices";
import ChannelsScreen from "./ChannelsScreen";

function renderFeed(services: Services, onBack = () => {}) {
  return render(
    <ServicesContext.Provider value={services}>
      <ChannelsScreen uid="alice" onBack={onBack} />
    </ServicesContext.Provider>,
  );
}

let scrollTo: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  localStorage.clear();
  cleanup();
  vi.restoreAllMocks();
});

describe("ChannelsScreen（登録チャンネル一覧）", () => {
  it("登録チャンネルを件数つきで表示する", () => {
    const fake = createFakeServices();
    const onBack = vi.fn();
    renderFeed(fake.services, onBack);
    expect(screen.getByText("読み込み中…")).toBeTruthy();
    act(() =>
      fake.pushSubscriptions([
        { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "https://img/1" },
        { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" },
      ]),
    );
    expect(screen.getByRole("heading", { name: "登録チャンネル（2 件）" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(onBack).toHaveBeenCalled();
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

  it("更新ボタンでは、フィードと同じく同期のあとに新着も確かめ、新着があればフィードに知らせる", async () => {
    const onNewVideos = vi.fn();
    const fake = createFakeServices({ refreshFeed: vi.fn(async () => 2) });
    render(
      <ServicesContext.Provider value={fake.services}>
        <ChannelsScreen uid="alice" onBack={() => {}} onNewVideos={onNewVideos} />
      </ServicesContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect((await screen.findByRole("status")).textContent).toBe("登録チャンネルを更新しました（3 件）。新着 2 本。");
    expect(fake.services.refreshFeed).toHaveBeenCalledWith(true);
    expect(onNewVideos).toHaveBeenCalledOnce();

    fake.services.refreshFeed = vi.fn(async () => 0);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toContain("新着はありません。"));
    expect(onNewVideos).toHaveBeenCalledOnce();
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

describe("チャンネルごとの動画（FR2.4）", () => {
  const subs = [
    { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "https://img/1" },
    { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" },
  ];
  const videoTitles = () =>
    screen.queryAllByRole("button", { name: /^動画 / }).map((b) => b.querySelector(".video-title")?.textContent);

  function setupWithVideos() {
    const fake = createFakeServices({}, [
      feedVideo("a-old", "UC1", 300),
      feedVideo("b-new", "UC2", 1),
      feedVideo("a-new", "UC1", 10),
    ]);
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    act(() => fake.pushChannels([{ channelId: "UC1", status: "done", videoCount: 2, resumeAt: null }]));
    return fake;
  }

  it("チャンネルを選ぶと、そのチャンネルの動画だけが新しい順に表示される", async () => {
    const fake = setupWithVideos();
    Object.defineProperty(window, "scrollY", { configurable: true, value: 500 });
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));

    expect(screen.getByRole("heading", { level: 2, name: "チャンネル1" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /登録チャンネル（/ })).toBeNull();
    await screen.findByText("動画 a-new");
    expect(videoTitles()).toEqual(["動画 a-new", "動画 a-old"]);
    expect(fake.services.fetchVideos).toHaveBeenCalledWith(["UC1"], null, 30, "video");
    expect(screen.getByRole("heading", { level: 2, name: "チャンネル1" }).parentElement?.textContent).toContain("2 本");
    expect(screen.getByRole("link", { name: "YouTube で開く" }).getAttribute("href")).toBe(
      "https://www.youtube.com/channel/UC1",
    );
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
  });

  it("「登録チャンネルに戻る」で一覧の同じ位置に戻る", async () => {
    setupWithVideos();
    Object.defineProperty(window, "scrollY", { configurable: true, value: 500 });
    fireEvent.click(screen.getByRole("button", { name: /チャンネル2/ }));
    await screen.findByText("動画 b-new");
    fireEvent.click(screen.getByRole("button", { name: /登録チャンネルに戻る/ }));
    expect(await screen.findByRole("heading", { name: "登録チャンネル（2 件）" })).toBeTruthy();
    expect(screen.queryByText("動画 b-new")).toBeNull();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 500);
  });

  it("チャンネルの動画から動画詳細画面を開き、戻るとチャンネルの動画に戻る", async () => {
    const fake = setupWithVideos();
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    fireEvent.click(await screen.findByRole("button", { name: /動画 a-new/ }));
    expect(fake.services.createPlayer).toHaveBeenCalledWith(expect.any(HTMLElement), "a-new", expect.anything());
    expect(screen.getByRole("heading", { level: 2, name: "動画 a-new" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "チャンネル1" })).toBeNull();

    await browserBack();
    expect(screen.getByRole("heading", { level: 2, name: "チャンネル1" })).toBeTruthy();
    expect(videoTitles()).toEqual(["動画 a-new", "動画 a-old"]);
  });

  it("動画がなければ案内を出す。取り込み中ならその旨を出す", async () => {
    const fake = createFakeServices();
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    act(() => fake.pushChannels([{ channelId: "UC2", status: "running", videoCount: 0, resumeAt: null }]));
    fireEvent.click(screen.getByRole("button", { name: /チャンネル2/ }));
    expect(await screen.findByText(/過去動画を取り込み中です/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /登録チャンネルに戻る/ }));
    await screen.findByRole("heading", { name: "登録チャンネル（2 件）" });

    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    expect(await screen.findByText("動画がありません。")).toBeTruthy();
  });

  it("動画を読み込めなければエラーを出し、もう一度読み込める", async () => {
    const fetchVideos = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ videos: [], last: null });
    const fake = createFakeServices({ fetchVideos });
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("動画を読み込めませんでした");
    fireEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    expect(await screen.findByText("動画がありません。")).toBeTruthy();
  });
});

describe("通常動画・ショート・ライブ配信の切り替え（FR2.5）", () => {
  const subs = [{ channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" }];
  const videoTitles = () =>
    screen.queryAllByRole("button", { name: /^動画 / }).map((b) => b.querySelector(".video-title")?.textContent);

  function openChannel(
    videos = [feedVideo("v1", "UC1", 5), feedVideo("s1", "UC1", 1), feedVideo("s2", "UC1", 10), feedVideo("l1", "UC1", 3)],
  ) {
    const fake = createFakeServices({}, videos);
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    act(() => fake.pushChannels([{ channelId: "UC1", status: "done", videoCount: videos.length, resumeAt: null }]));
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    return fake;
  }

  it("最初は通常動画だけを表示し、「ショート」タブでショートだけを縦長のカードで表示する", async () => {
    const fake = openChannel();
    await screen.findByText("動画 v1");
    expect(videoTitles()).toEqual(["動画 v1"]);
    expect(screen.getByRole("tab", { name: "動画" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "ショート" }));
    await screen.findByText("動画 s1");
    expect(videoTitles()).toEqual(["動画 s1", "動画 s2"]);
    expect(screen.getByRole("tab", { name: "ショート" }).getAttribute("aria-selected")).toBe("true");
    expect(fake.services.fetchVideos).toHaveBeenLastCalledWith(["UC1"], null, 30, "short");
    const card = screen.getByRole("button", { name: /動画 s1/ });
    expect(card.closest("ul")?.className).toContain("shorts");
    expect(card.querySelector("img")?.getAttribute("src")).toBe("https://i.ytimg.com/vi/s1/hqdefault.jpg");

    fireEvent.click(screen.getByRole("tab", { name: "動画" }));
    await screen.findByText("動画 v1");
    expect(videoTitles()).toEqual(["動画 v1"]);
  });

  it("タブは「動画」「ショート」「ライブ」「お気に入り」の順。「ライブ」タブでライブ配信だけを通常の大きさのカードで表示する", async () => {
    const fake = openChannel();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["動画", "ショート", "ライブ", "お気に入り"]);
    fireEvent.click(screen.getByRole("tab", { name: "ライブ" }));
    await screen.findByText("動画 l1");
    expect(videoTitles()).toEqual(["動画 l1"]);
    expect(fake.services.fetchVideos).toHaveBeenLastCalledWith(["UC1"], null, 30, "live");
    const card = screen.getByRole("button", { name: /動画 l1/ });
    expect(card.closest("ul")?.className).toBe("video-grid");
    expect(card.querySelector("img")?.getAttribute("src")).toBe("https://img/l1");
  });

  it("ショートを再生して戻ると、ショートのタブのまま", async () => {
    const fake = openChannel();
    fireEvent.click(screen.getByRole("tab", { name: "ショート" }));
    fireEvent.click(await screen.findByRole("button", { name: /動画 s2/ }));
    expect(fake.services.createPlayer).toHaveBeenCalledWith(expect.any(HTMLElement), "s2", expect.anything());
    await browserBack();
    expect(screen.getByRole("tab", { name: "ショート" }).getAttribute("aria-selected")).toBe("true");
    expect(videoTitles()).toEqual(["動画 s1", "動画 s2"]);
  });

  it("ショート・ライブ配信がなければ案内を出す", async () => {
    openChannel([feedVideo("v1", "UC1", 5)]);
    fireEvent.click(screen.getByRole("tab", { name: "ショート" }));
    expect(await screen.findByText("ショートはありません。")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "ライブ" }));
    expect(await screen.findByText("ライブ配信はありません。")).toBeTruthy();
  });
});

describe("お気に入り（FR2.6）", () => {
  const subs = [
    { channelId: "UC1", channelTitle: "チャンネル1", thumbnailUrl: "" },
    { channelId: "UC2", channelTitle: "チャンネル2", thumbnailUrl: "" },
  ];
  const videos = [
    feedVideo("v1", "UC1", 5),
    feedVideo("v2", "UC1", 6),
    feedVideo("s1", "UC1", 1),
    feedVideo("l1", "UC1", 3),
    feedVideo("v9", "UC2", 1),
  ];

  function setup() {
    const fake = createFakeServices({}, videos);
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    return fake;
  }
  const section = (name: RegExp) => screen.getByRole("region", { name });
  const titlesIn = (el: HTMLElement) => [...el.querySelectorAll(".video-title")].map((t) => t.textContent);

  it("お気に入りがなければ案内を出す", async () => {
    setup();
    fireEvent.click(screen.getByRole("tab", { name: "お気に入り" }));
    expect(await screen.findByText(/お気に入りはまだありません/)).toBeTruthy();
  });

  it("このチャンネルのお気に入りを、動画・ショート・ライブに分けて、追加した新しい順に表示する", async () => {
    const fake = setup();
    await act(async () => {
      await fake.services.setFavorite("v1", true);
      await fake.services.setFavorite("s1", true);
      await fake.services.setFavorite("v2", true);
      await fake.services.setFavorite("l1", true);
      await fake.services.setFavorite("v9", true);
    });
    fireEvent.click(screen.getByRole("tab", { name: "お気に入り" }));
    expect(screen.getByRole("tab", { name: "お気に入り" }).getAttribute("aria-selected")).toBe("true");
    expect(fake.services.watchFavorites).toHaveBeenCalledWith("alice", "UC1", expect.any(Function), expect.any(Function));

    expect(titlesIn(section(/^動画（2）/))).toEqual(["動画 v2", "動画 v1"]);
    expect(titlesIn(section(/^ショート（1）/))).toEqual(["動画 s1"]);
    expect(section(/^ショート/).querySelector("ul")?.className).toContain("shorts");
    expect(titlesIn(section(/^ライブ（1）/))).toEqual(["動画 l1"]);
    // ほかのチャンネルのお気に入りは出ない
    expect(screen.queryByText("動画 v9")).toBeNull();
  });

  it("お気に入りから開いた動画を解除して戻ると、一覧から消えている。種類がなければ「ありません」", async () => {
    const fake = setup();
    await act(async () => {
      await fake.services.setFavorite("l1", true);
    });
    fireEvent.click(screen.getByRole("tab", { name: "お気に入り" }));
    expect(titlesIn(section(/^動画（0）/))).toEqual([]);
    expect(section(/^動画（0）/).textContent).toContain("ありません。");

    fireEvent.click(screen.getByRole("button", { name: /動画 l1/ }));
    expect(screen.getByRole("heading", { level: 2, name: "動画 l1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "★ お気に入り" }));
    await vi.waitFor(() => expect(fake.services.setFavorite).toHaveBeenLastCalledWith("l1", false));
    await browserBack();
    expect(await screen.findByText(/お気に入りはまだありません/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "お気に入り" }).getAttribute("aria-selected")).toBe("true");
  });

  it("お気に入りを読み込めなければエラーを表示する", async () => {
    const fake = createFakeServices({
      watchFavorites: vi.fn((_uid, _channelId, _cb, onError) => {
        onError(new Error("denied"));
        return () => {};
      }),
    });
    renderFeed(fake.services);
    act(() => fake.pushSubscriptions(subs));
    fireEvent.click(screen.getByRole("button", { name: /チャンネル1/ }));
    fireEvent.click(screen.getByRole("tab", { name: "お気に入り" }));
    expect((await screen.findByRole("alert")).textContent).toContain("お気に入りを読み込めませんでした");
  });
});
