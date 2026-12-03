import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendError, ServicesContext, type Services } from "../services";
import { alice, createFakeServices } from "../testing/fakeServices";
import SettingsScreen from "./SettingsScreen";

function renderSettings(services: Services) {
  return render(
    <ServicesContext.Provider value={services}>
      <SettingsScreen user={alice} onBack={() => {}} />
    </ServicesContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SettingsScreen", () => {
  it("ログイン中のアカウントを表示し、ログアウトできる", () => {
    const fake = createFakeServices();
    renderSettings(fake.services);
    expect(screen.getByText(/alice@example.com/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "ログアウト" }));
    expect(fake.services.logout).toHaveBeenCalled();
  });

  it("削除は確認してから実行し、やめることもできる", async () => {
    const fake = createFakeServices();
    renderSettings(fake.services);
    fireEvent.click(screen.getByRole("button", { name: "アカウントとデータを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(fake.services.deleteMyData).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "アカウントとデータを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await vi.waitFor(() => expect(fake.services.deleteMyData).toHaveBeenCalledOnce());
  });

  it("削除に失敗したらメッセージを表示する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createFakeServices({
      deleteMyData: vi.fn(async () => Promise.reject(new BackendError("unauthenticated"))),
    });
    renderSettings(fake.services);
    fireEvent.click(screen.getByRole("button", { name: "アカウントとデータを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect((await screen.findByRole("alert")).textContent).toContain("もう一度ログイン");
  });
});
