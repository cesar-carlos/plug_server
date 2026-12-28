import { createHash } from "node:crypto";
import { restBenchProfiles } from "../../performance/rest_api_bench_groups";
import { blockDigest } from "../../performance/rest_api_bench_digest";
import type { RestApiBenchReport } from "../../performance/rest_api_bench_harness";
export const report = (
  value = 10,
  throughputPerSec = 100,
  heapGrowthBytes = 1000,
): RestApiBenchReport => {
  const config = {
    warmup: 16,
    iterations: 64,
    repeats: 9,
    agents: 1000,
    registry: 10000,
    refreshConcurrency: "4",
    scenarioFilter: "remote_presence",
    measurementOrder: "standalone" as const,
    cpuAffinity: "unavailable",
    gcPolicy: "predictable" as const,
    scenarioProfiles: restBenchProfiles,
  };
  const result: RestApiBenchReport = {
    harnessVersion: 18,
    config,
    configFingerprint: createHash("sha256").update(JSON.stringify(config)).digest("hex"),
    nodeVersion: "v24.21.0",
    platform: "linux",
    versions: { prisma: "test", postgres: "test", redis: "test" },
    scenarios: [
      {
        name: "remote_presence",
        p50Ms: value,
        p95Ms: value,
        p99Ms: value,
        latencySamplesMs: Array.from({ length: config.iterations * config.repeats }, () => value),
        throughputPerSec,
        heapGrowthBytes,
        retainedHeapGrowthBytes: 100,
        heapStartBytes: 2000,
        heapAfterGcBytes: 2100,
        rssPeakBytes: 5000,
        cpuUserMs: 1,
        cpuSystemMs: 1,
        eventLoopDelayP95Ms: 1,
        sqlQueries: 128,
        redisCommands: 0,
        peakActiveRpcs: 0,
        errors: 0,
        responseDigest: "a".repeat(64),
        refreshWaitMs: 0,
        refreshWaitingPeak: 0,
        timeouts: 0,
      },
    ],
  };
  const scenario = result.scenarios[0]!;
  result.scenarios[0] = {
    ...scenario,
    responseDigest: blockDigest(Array.from({ length: config.repeats }, () => scenario)),
    repetitions: Array.from({ length: config.repeats }, (_, index) => ({
      ...scenario,
      elapsedMs: (config.iterations * 1000) / throughputPerSec,
      heapPeakBytes: scenario.heapStartBytes + heapGrowthBytes,
      latencySamplesMs: scenario.latencySamplesMs.slice(
        index * config.iterations,
        (index + 1) * config.iterations,
      ),
    })),
  };
  return result;
};
