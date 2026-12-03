import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * 一覧から別の画面に切り替えて戻るときのスクロール位置を扱う。
 * 切り替える直前に返り値の関数を呼んで位置を覚えておくと、
 * 別の画面は一番上から表示し、一覧に戻ったら覚えた位置までスクロールする。
 */
export function useScrollRestore(subScreenOpen: boolean): () => void {
  const saved = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (saved.current === null) return;
    if (subScreenOpen) {
      window.scrollTo(0, 0);
    } else {
      window.scrollTo(0, saved.current);
      saved.current = null;
    }
  }, [subScreenOpen]);

  return useCallback(() => {
    saved.current = window.scrollY;
  }, []);
}
