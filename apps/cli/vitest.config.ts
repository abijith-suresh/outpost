import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: "tests/global-setup.ts",
    include: ["tests/**/*.test.ts"],
    maxWorkers: 4,
    // Starting many processes at once is slow on small Windows machines.
    testTimeout: 30_000,
  },
});
