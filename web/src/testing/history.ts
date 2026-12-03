import { act } from "@testing-library/react";

/** ブラウザの「戻る」を押したときと同じように、履歴を 1 つ戻し、popstate が届くまで待つ。 */
export async function browserBack(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
      window.history.back();
    });
  });
}
