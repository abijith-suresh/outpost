import { defineConfig } from "vitest/config";

const ci = process.env.CI;
const limitWorkers =
  !(ci && ci !== "0" && ci.toLowerCase() !== "false") && process.env.OUTPOST_NO_TEST_LOCK !== "1";

export default defineConfig({
  test: {
    environment: "node",
    ...(limitWorkers ? { maxWorkers: 4 } : {}),
    include: ["tests/**/*.test.ts"],
  },
});
