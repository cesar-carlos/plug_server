import config from "./vitest.datasets-perf.config.mjs";
export default {
  ...config,
  test: { ...config.test, include: ["tests/performance/datasets_shadow.bench.ts"] },
};
