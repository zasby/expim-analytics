import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // все тесты работают с одной тестовой БД и очищают её перед каждым тестом
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
