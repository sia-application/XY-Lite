import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

afterEach(cleanup);

describe("App", () => {
  it("見出しと空のフィードを表示する", () => {
    render(<App checkHealth={() => new Promise(() => {})} />);
    expect(screen.getByRole("heading", { name: "XY Lite" })).toBeTruthy();
    expect(screen.getByRole("main", { name: "フィード" }).textContent).toContain("まだ動画がありません");
  });

  it("サーバーの応答を待つ間は確認中と表示する", () => {
    render(<App checkHealth={() => new Promise(() => {})} />);
    expect(screen.getByRole("status").textContent).toBe("サーバー: 確認中…");
  });

  it("サーバーが応答したら接続OKと表示する", async () => {
    render(<App checkHealth={async () => ({ ok: true, time: "2026-12-03T00:00:00.000Z" })} />);
    expect((await screen.findByText(/サーバー: 接続OK/)).textContent).toContain("2026");
  });

  it("サーバーに接続できないときはその旨を表示する", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<App checkHealth={() => Promise.reject(new Error("down"))} />);
    expect(await screen.findByText("サーバー: 接続できません")).toBeTruthy();
    log.mockRestore();
  });
});
