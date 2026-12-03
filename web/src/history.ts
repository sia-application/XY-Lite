import { useCallback, useEffect, useRef } from "react";

type HistoryState = Record<string, unknown> | null;

/** 画面の重なりを表す履歴の印の頭。ページを読み込み直したときに古い印を消すのに使う。 */
const KEY_PREFIX = "xyLite";

function currentState(): HistoryState {
  return (window.history.state as HistoryState) ?? null;
}

/**
 * フィードの上に重ねて開く画面（登録チャンネル、設定、チャンネルごとの動画、動画詳細）を、
 * ブラウザ・スマホの「戻る」で閉じられるようにする。
 *
 * 画面を開くと、今の履歴の印に自分の印（key = value）を足した履歴を 1 つ積む。
 * 「戻る」で自分の印がなくなったら onPop を呼ぶ。画面が重なっていても、
 * 閉じるのは印がなくなった一番上の画面だけになる。
 *
 * value が null の間は閉じている。返り値の関数は画面の「戻る」ボタン用で、
 * 積んだ履歴があればブラウザの「戻る」と同じにし（onPop は popstate から呼ばれる）、なければそのまま onPop を呼ぶ。
 */
export function useHistoryLayer(name: string, value: string | null, onPop: () => void): () => void {
  const key = `${KEY_PREFIX}${name}`;
  const onPopRef = useRef(onPop);
  onPopRef.current = onPop;

  useEffect(() => {
    if (value === null) return;
    // 同じ画面で二重には積まない（React の開発時の二重実行や、再描画で呼ばれても 1 つだけ）
    if (currentState()?.[key] !== value) {
      window.history.pushState({ ...currentState(), [key]: value }, "");
    }
    const onPopState = () => {
      if (currentState()?.[key] !== value) onPopRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [key, value]);

  return useCallback(() => {
    if (value !== null && currentState()?.[key] === value) window.history.back();
    else onPopRef.current();
  }, [key, value]);
}

/**
 * ページを読み込み直したときに残っている画面の印を消す（読み込み直すとフィードから始まるため）。
 * 消さないと、次の「戻る」が何も閉じない空振りになる。
 */
export function clearHistoryLayers(): void {
  const state = currentState();
  if (state && Object.keys(state).some((k) => k.startsWith(KEY_PREFIX))) {
    window.history.replaceState(null, "");
  }
}
