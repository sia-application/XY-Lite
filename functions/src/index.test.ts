import { describe, expect, it, vi } from "vitest";
import { health } from "./index.js";

function fakeResponse() {
  const res = {
    set: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  };
  res.set.mockReturnValue(res);
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

describe("health (HTTP)", () => {
  it("GET に 200 と JSON で応答する", async () => {
    const res = fakeResponse();
    await health({ method: "GET" } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(res.set).not.toHaveBeenCalled();
  });

  it("GET 以外には Allow ヘッダー付きの 405 で応答する", async () => {
    const res = fakeResponse();
    await health({ method: "DELETE" } as never, res as never);
    expect(res.set).toHaveBeenCalledWith({ Allow: "GET" });
    expect(res.status).toHaveBeenCalledWith(405);
  });
});
