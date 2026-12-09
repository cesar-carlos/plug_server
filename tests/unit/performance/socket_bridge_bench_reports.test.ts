import { expect, it } from "vitest";

import {
  aggregateSocketBridgeRuns,
  SOCKET_BRIDGE_BENCH_CI_OPTIONS,
  type SocketBridgeBenchReport,
} from "../../performance/socket_bridge_bench_harness";

const trial = (p95Ms: number, chunksLost = 0): SocketBridgeBenchReport => ({
  harnessVersion: 6,
  configFingerprint: "fixture",
  config: SOCKET_BRIDGE_BENCH_CI_OPTIONS,
  nodeVersion: process.version,
  platform: process.platform,
  env: { nodeEnv: "test", inboundGuardMode: "observe", outboundMaxPendingBytes: "0" },
  heapUsedPeakBytes: 100,
  heapUsedGrowthPeakBytes: 10,
  scenarios: [
    {
      name: "relay_loopback_stream",
      samples: 128,
      p50Ms: 1,
      p95Ms,
      p99Ms: 12,
      throughputPerSec: 100,
      bytes: 20,
      originalBytes: 20,
      gzipFrames: 0,
      duplicateChunks: 0,
      chunksLost,
      orderOk: true,
    },
  ],
});

it("keeps the median latency and retains a delivery failure from the slowest trial", () => {
  const report = aggregateSocketBridgeRuns([trial(10, 1), trial(1), trial(4)]);
  expect(report.scenarios[0]).toMatchObject({ p95Ms: 4, chunksLost: 1 });
});

it("rejects separate workers with different measurement settings", () => {
  expect(() =>
    aggregateSocketBridgeRuns([trial(1), { ...trial(3), configFingerprint: "other" }, trial(2)]),
  ).toThrow("different measurement settings");
});
