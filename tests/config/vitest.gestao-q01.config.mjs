import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: ["default"],
    setupFiles: [
      "tests/setup/vitest.hub_evidence.ts",
      "tests/setup/vitest.gestao_q01_env.ts",
      "tests/setup/vitest.socket_snapshot_ttl.ts",
      "tests/setup/vitest.rate_limits.ts",
      "tests/setup/vitest.socket_consumer_roles.ts",
      "tests/setup/vitest.uploads_dir.ts",
      "tests/setup/vitest.prisma_test_cleanup.ts",
      "tests/setup/vitest.payload_frame_compression_cache.ts",
    ],
    globals: true,
    environment: "node",
    root: ".",
    include: [
      "tests/integration/gestao_q01_v04.integration.test.ts",
      "tests/integration/gestao_q01_v05.integration.test.ts",
      "tests/integration/gestao_q01_replicas.integration.test.ts",
      "tests/integration/gestao_q01_v22.integration.test.ts",
    ],
    exclude: ["node_modules", "dist"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
