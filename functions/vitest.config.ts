import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // エミュレーターのテストは同じデータベースを各テスト前に空にするため、ファイルを並列に実行しない
    fileParallelism: false,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/testing/**"],
      thresholds: { lines: 80 },
    },
  },
});
