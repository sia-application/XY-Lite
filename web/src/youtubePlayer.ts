import type { PlayerHandle, PlayerHandlers } from "./services";

/** IFrame Player API のうち、使う部分だけの型。 */
interface YTPlayer {
  destroy(): void;
}
interface YTNamespace {
  Player: new (
    element: HTMLElement,
    options: {
      host: string;
      videoId: string;
      width: string;
      height: string;
      playerVars: Record<string, number | string>;
      events: { onError: (event: { data: number }) => void };
    },
  ) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;

/** YouTube 公式の IFrame Player API を一度だけ読み込む。 */
function loadApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (window.YT) resolve(window.YT);
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      apiPromise = null;
      reject(new Error("failed to load the YouTube player"));
    };
    document.head.appendChild(script);
  });
  return apiPromise;
}

/** container の中に埋め込みプレーヤーを作る（プライバシー強化モード、終了後のおすすめは同じチャンネルのみ）。 */
export function createYoutubePlayer(container: HTMLElement, videoId: string, handlers: PlayerHandlers): PlayerHandle {
  let player: YTPlayer | null = null;
  let destroyed = false;
  const target = document.createElement("div");
  container.appendChild(target);
  loadApi()
    .then((YT) => {
      if (destroyed) return;
      player = new YT.Player(target, {
        host: "https://www.youtube-nocookie.com",
        videoId,
        width: "100%",
        height: "100%",
        playerVars: { autoplay: 1, rel: 0, playsinline: 1 },
        events: { onError: (event) => handlers.onError(event.data) },
      });
    })
    .catch((error: unknown) => {
      console.error(error);
      if (!destroyed) handlers.onError(-1);
    });
  return {
    destroy: () => {
      destroyed = true;
      player?.destroy();
      container.replaceChildren();
    },
  };
}
