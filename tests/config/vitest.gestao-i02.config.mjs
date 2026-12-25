import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: ["default"],
    setupFiles: [
      "tests/setup/vitest.gestao_i02_env.ts",
      "tests/setup/vitest.rate_limits.ts",
      "tests/setup/vitest.uploads_dir.ts",
    ],
    globals: true,
    environment: "node",
    root: ".",
    include: ["tests/integration/gestao_i02_isolated.integration.test.ts"],
    exclude: ["node_modules", "dist"],
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 45_000,
  },
});
