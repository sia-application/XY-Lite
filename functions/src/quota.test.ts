import { describe, expect, it } from "vitest";
import { nextQuotaReset, pacificDate } from "./quota.js";

describe("pacificDate", () => {
  it("太平洋時間の日付を返す", () => {
    expect(pacificDate(new Date("2026-12-03T09:00:00Z"))).toBe("2026-12-03");
    expect(pacificDate(new Date("2026-12-03T07:59:00Z"))).toBe("2026-12-02");
    expect(pacificDate(new Date("2026-07-01T06:59:00Z"))).toBe("2026-06-30");
    expect(pacificDate(new Date("2026-07-01T07:00:00Z"))).toBe("2026-07-01");
  });
});

describe("nextQuotaReset", () => {
  it("冬時間: 翌日の 0 時 5 分（太平洋標準時）", () => {
    expect(nextQuotaReset(new Date("2026-12-03T09:00:00Z")).toISOString()).toBe("2026-12-04T08:05:00.000Z");
    expect(nextQuotaReset(new Date("2026-12-04T07:59:00Z")).toISOString()).toBe("2026-12-04T08:05:00.000Z");
  });

  it("夏時間: 翌日の 0 時 5 分（太平洋夏時間）", () => {
    expect(nextQuotaReset(new Date("2026-07-01T20:00:00Z")).toISOString()).toBe("2026-07-02T07:05:00.000Z");
  });

  it("夏時間に切り替わる日をまたいでも正しい", () => {
    expect(nextQuotaReset(new Date("2026-03-07T12:00:00Z")).toISOString()).toBe("2026-03-08T08:05:00.000Z");
    expect(nextQuotaReset(new Date("2026-03-08T12:00:00Z")).toISOString()).toBe("2026-03-09T07:05:00.000Z");
    expect(nextQuotaReset(new Date("2026-10-31T12:00:00Z")).toISOString()).toBe("2026-11-01T07:05:00.000Z");
    expect(nextQuotaReset(new Date("2026-11-01T12:00:00Z")).toISOString()).toBe("2026-11-02T08:05:00.000Z");
  });
});
