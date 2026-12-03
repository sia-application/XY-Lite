import { useCallback, useState } from "react";
import { useScrollRestore } from "../scroll";
import type { FeedVideo } from "../services";

/**
 * 一覧から動画詳細画面を開く・閉じる。開くときに一覧のスクロール位置を覚え、閉じたら元の位置に戻す。
 * 開いている間は playing に動画が入る（一覧は隠しておき、作り直さない）。
 */
export function usePlayerLayer() {
  const [playing, setPlaying] = useState<FeedVideo | null>(null);
  const rememberScroll = useScrollRestore(playing !== null);
  const open = useCallback(
    (video: FeedVideo) => {
      rememberScroll();
      setPlaying(video);
    },
    [rememberScroll],
  );
  const close = useCallback(() => setPlaying(null), []);
  return { playing, open, close };
}
