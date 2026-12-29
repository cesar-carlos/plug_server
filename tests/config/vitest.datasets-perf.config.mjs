import { defineConfig } from "vitest/config";

// Isolate the load generator from the ordinary HTTP and Socket test suites.
process.env.REST_GLOBAL_RATE_LIMIT_MAX = "0";
process.env.E2E_SILENCE_LOGS = "true";
export default defineConfig({
  test: {
    include: ["tests/performance/datasets.bench.ts"],
    setupFiles: ["tests/setup/vitest.rate_limits.ts", "tests/setup/vitest.uploads_dir.ts"],
    testTimeout: 180_000,
  },
});
