import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/integration/datasets.postgres.ts"],
    setupFiles: ["tests/setup/vitest.rate_limits.ts", "tests/setup/vitest.uploads_dir.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
