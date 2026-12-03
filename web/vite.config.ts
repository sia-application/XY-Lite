import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// 開発サーバー（npm run dev）では /api を Functions エミュレーターに転送する。
// 本番では Firebase Hosting の rewrites（firebase.json）が同じ役割をする。
const FUNCTIONS_EMULATOR = "http://127.0.0.1:5001/demo-xy-lite/asia-northeast1";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api/health": {
        target: FUNCTIONS_EMULATOR,
        changeOrigin: true,
        rewrite: () => "/demo-xy-lite/asia-northeast1/health",
      },
    },
  },
  test: {
    environment: "jsdom",
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/youtubePlayer.ts", "src/**/*.test.{ts,tsx}", "src/main.tsx", "src/firebaseServices.ts", "src/testing/**"],
      thresholds: { lines: 80 },
    },
  },
});
