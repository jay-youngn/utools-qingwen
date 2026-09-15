import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  base: "./",
  build: { target: "chrome100" },
  test: { environment: "jsdom", restoreMocks: true, testTimeout: 10000 },
});
