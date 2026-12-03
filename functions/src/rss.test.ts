import { describe, expect, it, vi } from "vitest";
import { UpstreamError } from "./errors.js";
import { channelFeedUrl, decodeXml, fetchFeed, parseFeed, playlistFeedUrl } from "./rss.js";

function entry(videoId: string, published: string, title = `title ${videoId}`) {
  return `<entry>
  <id>yt:video:${videoId}</id>
  <yt:videoId>${videoId}</yt:videoId>
  <yt:channelId>UC_x5XG1OV2P6uZZ5FSM9Ttw</yt:channelId>
  <title>${title}</title>
  <published>${published}</published>
  <updated>2026-12-01T00:00:00+00:00</updated>
 </entry>`;
}

function feed(...entries: string[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <title>Channel &amp; title</title>
 <published>2007-08-23T00:34:43+00:00</published>
 ${entries.join("\n ")}
</feed>`;
}

describe("parseFeed", () => {
  it("動画 ID・タイトル・公開日時を新しい順のまま取り出す（チャンネル自体の title・published は使わない）", () => {
    const entries = parseFeed(
      feed(entry("aaaaaaaaaaa", "2026-12-02T10:00:00+00:00"), entry("bbbbbbbbbbb", "2026-12-01T09:30:00+09:00")),
    );
    expect(entries).toEqual([
      { videoId: "aaaaaaaaaaa", title: "title aaaaaaaaaaa", publishedAt: new Date("2026-12-02T10:00:00Z") },
      { videoId: "bbbbbbbbbbb", title: "title bbbbbbbbbbb", publishedAt: new Date("2026-12-01T00:30:00Z") },
    ]);
  });

  it("動画が 0 本の feed は空", () => {
    expect(parseFeed(feed())).toEqual([]);
  });

  it("タイトルの文字参照を戻す", () => {
    const [e] = parseFeed(
      feed(entry("aaaaaaaaaaa", "2026-12-02T10:00:00Z", "A &amp; B &lt;3&gt; &quot;x&quot; &#39;y&#x27; &#x1F600;")),
    );
    expect(e.title).toBe(`A & B <3> "x" 'y' 😀`);
  });

  it("項目が欠けた entry・形式の違う動画 ID・読めない日時の entry は飛ばす", () => {
    const entries = parseFeed(
      feed(
        entry("aaaaaaaaaaa", "2026-12-02T10:00:00Z"),
        entry("short", "2026-12-02T10:00:00Z"),
        entry("ccccccccccc", "not a date"),
        "<entry><yt:videoId>ddddddddddd</yt:videoId><title>no date</title></entry>",
      ),
    );
    expect(entries.map((e) => e.videoId)).toEqual(["aaaaaaaaaaa"]);
  });

  it("feed でない応答（HTML など）は失敗にする", () => {
    expect(() => parseFeed("<html><body>error</body></html>")).toThrow(UpstreamError);
  });
});

describe("decodeXml", () => {
  it("知らない参照・範囲外の数値はそのまま残す", () => {
    expect(decodeXml("&unknown; &#9999999999; &amp")).toBe("&unknown; &#9999999999; &amp");
  });
});

describe("feed の URL", () => {
  it("チャンネル・再生リストの RSS", () => {
    expect(channelFeedUrl("UC_x")).toBe("https://www.youtube.com/feeds/videos.xml?channel_id=UC_x");
    expect(playlistFeedUrl("UUSH_x")).toBe("https://www.youtube.com/feeds/videos.xml?playlist_id=UUSH_x");
  });
});

describe("fetchFeed", () => {
  const url = channelFeedUrl("UC1");

  it("200 なら読み取った動画を返す", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(feed(entry("aaaaaaaaaaa", "2026-12-02T10:00:00Z")), { status: 200 }),
    );
    await expect(fetchFeed(url, fetchImpl as never)).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("429（アクセスが多すぎる）なら少し待って 1 回だけ読み直す。2 回目も 429 なら UpstreamError", async () => {
    const ok = () => new Response(feed(entry("aaaaaaaaaaa", "2026-12-02T10:00:00Z")), { status: 200 });
    const busy = () => new Response("", { status: 429 });
    const once = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok());
    await expect(fetchFeed(url, once as never, 1000, 0)).resolves.toHaveLength(1);
    expect(once).toHaveBeenCalledTimes(2);

    const always = vi.fn(async () => busy());
    await expect(fetchFeed(url, always as never, 1000, 0)).rejects.toMatchObject({
      name: "UpstreamError",
      status: 429,
    });
    expect(always).toHaveBeenCalledTimes(2);
  });

  it("404（再生リストがない）は null", async () => {
    await expect(fetchFeed(url, (async () => new Response("", { status: 404 })) as never)).resolves.toBeNull();
  });

  it("500・通信の失敗・時間切れは UpstreamError", async () => {
    await expect(fetchFeed(url, (async () => new Response("", { status: 500 })) as never)).rejects.toMatchObject({
      name: "UpstreamError",
      status: 500,
    });
    await expect(
      fetchFeed(url, (async () => {
        throw new TypeError("fetch failed");
      }) as never),
    ).rejects.toThrow(UpstreamError);
    const hang = ((_: string, init: RequestInit) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      )) as never;
    await expect(fetchFeed(url, hang, 10)).rejects.toThrow(UpstreamError);
  });
});
