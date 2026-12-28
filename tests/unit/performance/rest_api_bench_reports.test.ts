import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { restBenchProfiles } from "../../performance/rest_api_bench_groups";
import type { RestApiBenchReport } from "../../performance/rest_api_bench_harness";
import {
  aggregateRestApiBenchReports,
  restApiBenchComparisonErrors,
  restApiBenchVariability,
  REST_BENCH_COMPARISON_SCHEDULE,
} from "../../performance/rest_api_bench_reports";

const report = (): RestApiBenchReport => {
  const config = {
    warmup: 16,
    iterations: 64,
    repeats: 9,
    agents: 1000,
    registry: 10000,
    refreshConcurrency: "4",
    scenarioFilter: "all",
    measurementOrder: "standalone" as const,
    cpuAffinity: "unavailable",
    gcPolicy: "predictable" as const,
    scenarioProfiles: restBenchProfiles,
  };
  const result: RestApiBenchReport = {
    harnessVersion: 6,
    config,
    configFingerprint: createHash("sha256").update(JSON.stringify(config)).digest("hex"),
    nodeVersion: "v24.21.0",
    platform: "linux",
    versions: { prisma: "test", postgres: "test", redis: "test" },
    scenarios: [
      {
        name: "remote_presence",
        p50Ms: 5,
        p95Ms: 10,
        p99Ms: 15,
        latencySamplesMs: Array.from({ length: config.iterations * config.repeats }, () => 10),
        throughputPerSec: 100,
        heapGrowthBytes: 1000,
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
        responseDigest: "unchanged-response",
        refreshWaitMs: 0,
        refreshWaitingPeak: 0,
        timeouts: 0,
      },
    ],
  };
  const scenario = result.scenarios[0]!;
  result.scenarios[0] = {
    ...scenario,
    repetitions: Array.from({ length: config.repeats }, (_, index) => ({
      ...scenario,
      latencySamplesMs: scenario.latencySamplesMs.slice(
        index * config.iterations,
        (index + 1) * config.iterations,
      ),
    })),
  };
  return result;
};

describe("REST benchmark comparison", () => {
  it("reports trial dispersion without discarding the slow trial or relaxing the gate", () => {
    const base = report();
    const trials = [10, 10, 12, 20].map((p95Ms) => {
      const trial = report();
      trial.scenarios[0] = { ...trial.scenarios[0]!, p95Ms };
      return trial;
    });
    const head = aggregateRestApiBenchReports(trials);
    expect(restApiBenchVariability(head)[0]).toEqual({
      name: "remote_presence",
      p95ByTrialMs: [10, 10, 12, 20],
      medianP95Ms: 11,
      medianAbsoluteDeviationMs: 1,
      rangeMs: 10,
    });
    expect(
      restApiBenchComparisonErrors(head, aggregateRestApiBenchReports([base, base, base, base])),
    ).toContain("remote_presence: p95 11 > 10.5");
  });
  it("should compare a Prisma dependency update while preserving each revision's version evidence", () => {
    const base = report();
    const head = report();
    base.versions.prisma = "7.10.0";
    head.versions.prisma = "7.10.1";
    expect(restApiBenchComparisonErrors(head, base)).toEqual([]);
    expect(base.versions.prisma).toBe("7.10.0");
    expect(head.versions.prisma).toBe("7.10.1");
    expect(() => aggregateRestApiBenchReports([base, base, head, base])).toThrow("same harness");
  });

  it.each(["postgres", "redis"] as const)(
    "should reject changes to external %s infrastructure between revisions",
    (key) => {
      const base = report();
      const head = report();
      head.versions[key] = "different-server-version";
      expect(restApiBenchComparisonErrors(head, base)).toContain(`Mismatched versions.${key}`);
    },
  );

  it.each([
    ["p95Ms", 10.6, "p95"],
    ["throughputPerSec", 84, "throughput"],
    ["heapGrowthBytes", 1101, "heap"],
  ] as const)("should still reject %s regression when Prisma changes", (key, value, message) => {
    const base = report();
    const head = report();
    base.versions.prisma = "7.10.0";
    head.versions.prisma = "7.10.1";
    head.scenarios[0] = { ...head.scenarios[0]!, [key]: value };
    expect(restApiBenchComparisonErrors(head, base).join("\n")).toContain(message);
  });

  it("should balance trial count and position without result-dependent retries", () => {
    const positions = (label: string): number[] =>
      REST_BENCH_COMPARISON_SCHEDULE.flatMap((value, index) => (value === label ? [index] : []));
    expect(positions("base")).toHaveLength(4);
    expect(positions("head")).toHaveLength(4);
    expect(positions("base").reduce((sum, index) => sum + index, 0)).toBe(
      positions("head").reduce((sum, index) => sum + index, 0),
    );
  });

  it("should retain every trial and use the median rather than the fastest", () => {
    const trials = [10, 12, 14, 100].map((p95Ms) => {
      const trial = report();
      trial.scenarios[0] = { ...trial.scenarios[0]!, p95Ms };
      return trial;
    });
    const result = aggregateRestApiBenchReports(trials);
    expect(result.scenarios[0]!.p95Ms).toBe(13);
    expect(result.scenarios[0]!.repetitions).toEqual(trials.map((trial) => trial.scenarios[0]));
    expect(result.scenarios[0]!.latencySamplesMs).toHaveLength(4 * 9 * 64);
    expect(restApiBenchComparisonErrors(result)).toEqual([]);
    expect(() => aggregateRestApiBenchReports(trials.slice(0, 3))).toThrow("exactly four");
  });

  it.each([
    ["p95Ms", 10.6, "p95"],
    ["throughputPerSec", 84, "throughput"],
    ["heapGrowthBytes", 1101, "heap"],
  ] as const)(
    "should reject a consistent %s regression after aggregation",
    (key, value, message) => {
      const base = aggregateRestApiBenchReports(Array.from({ length: 4 }, report));
      const head = aggregateRestApiBenchReports(
        Array.from({ length: 4 }, () => {
          const trial = report();
          trial.scenarios[0] = { ...trial.scenarios[0]!, [key]: value };
          return trial;
        }),
      );
      expect(restApiBenchComparisonErrors(head, base).join("\n")).toContain(message);
    },
  );

  it("should preserve one failed response or timeout even when other trials pass", () => {
    const trials = Array.from({ length: 4 }, report);
    trials[2]!.scenarios[0] = { ...trials[2]!.scenarios[0]!, errors: 1, timeouts: 1 };
    expect(restApiBenchComparisonErrors(aggregateRestApiBenchReports(trials))).toEqual([
      "remote_presence: response errors",
      "remote_presence: timeouts",
    ]);
  });

  it("should reject lost, negative and non-finite latency samples", () => {
    for (const samples of [[], [-1], [Number.NaN], [Number.POSITIVE_INFINITY]]) {
      const trial = report();
      trial.scenarios[0] = {
        ...trial.scenarios[0]!,
        latencySamplesMs: samples.length
          ? [...trial.scenarios[0]!.latencySamplesMs.slice(1), samples[0]!]
          : [],
      };
      expect(restApiBenchComparisonErrors(trial)).toContain(
        "remote_presence: missing or invalid latency samples",
      );
      expect(() => aggregateRestApiBenchReports([trial, report(), report(), report()])).toThrow(
        "retain every latency sample",
      );
    }
  });

  it.each([
    ["catalog_small", 768],
    ["catalog_many", 1024],
    ["registry_page", 1024],
    ["refresh_mixed", 256],
    ["etag_poll", 1024],
    ["managed_clients", 768],
    ["idempotency_capacity", 256],
  ] as const)(
    "should require all %s observations in each %i-sample repetition",
    (name, iterations) => {
      const trial = report();
      trial.scenarios[0] = { ...trial.scenarios[0]!, name };
      expect(restApiBenchComparisonErrors(trial)).toContain(
        `${name}: missing or invalid latency samples`,
      );
      trial.scenarios[0] = {
        ...trial.scenarios[0]!,
        latencySamplesMs: Array.from({ length: 9 * iterations }, () => 10),
        repetitions: trial.scenarios[0]!.repetitions!.map((repetition) => ({
          ...repetition,
          latencySamplesMs: Array.from({ length: iterations }, () => 10),
        })),
      };
      expect(restApiBenchComparisonErrors(trial)).toEqual([]);
      const complete = trial.scenarios[0]!;
      const first = complete.repetitions![0]!;
      trial.scenarios[0] = {
        ...complete,
        repetitions: [
          { ...first, latencySamplesMs: first.latencySamplesMs.slice(1) },
          ...complete.repetitions!.slice(1),
        ],
      };
      expect(restApiBenchComparisonErrors(trial)).toContain(
        `${name}: missing or invalid latency samples`,
      );
    },
  );

  it("should reject a missing repetition even when the flattened sample count is correct", () => {
    const trial = report();
    trial.scenarios[0] = {
      ...trial.scenarios[0]!,
      repetitions: trial.scenarios[0]!.repetitions!.slice(1),
    };
    expect(restApiBenchComparisonErrors(trial)).toContain(
      "remote_presence: missing or invalid latency samples",
    );
  });

  it("should reject a summary that differs from the original repetition samples", () => {
    const trial = report();
    trial.scenarios[0] = {
      ...trial.scenarios[0]!,
      latencySamplesMs: [11, ...trial.scenarios[0]!.latencySamplesMs.slice(1)],
    };
    expect(restApiBenchComparisonErrors(trial)).toContain(
      "remote_presence: missing or invalid latency samples",
    );
  });

  it("should reject changed response contents and mismatched trial configurations", () => {
    const trials = Array.from({ length: 4 }, report);
    trials[1]!.scenarios[0] = { ...trials[1]!.scenarios[0]!, responseDigest: "changed" };
    expect(() => aggregateRestApiBenchReports(trials)).toThrow("response changed");
    trials[1] = { ...report(), nodeVersion: "v26.0.0" };
    expect(() => aggregateRestApiBenchReports(trials)).toThrow("same harness");
  });

  it("should refuse database orchestration without isolated-test authorization", () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/run-rest-bench-comparison.mjs", "--base", "."],
      {
        encoding: "utf8",
        env: { ...process.env, NODE_ENV: "production", REST_BENCH_ISOLATED_DATABASE: "false" },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("explicit isolated database opt-in");
  });

  it("allows the complete REST test to finish before the worker watchdog fires", () => {
    const runner = readFileSync("scripts/run-rest-bench-comparison.mjs", "utf8");
    const test = readFileSync("tests/performance/rest_api_bench.test.ts", "utf8");
    const watchdog = runner.match(/\}, ([\d_]+)\);/);
    const testTimeout = test.match(/timeout: ([\d_]+)/);
    expect(watchdog).not.toBeNull();
    expect(testTimeout).not.toBeNull();
    expect(Number(watchdog![1]!.replaceAll("_", ""))).toBeGreaterThan(
      Number(testTimeout![1]!.replaceAll("_", "")),
    );
  });

  it("should refuse paired workers without a dedicated Redis service", () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/run-rest-bench-comparison.mjs", "--base", "."],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_ENV: "test",
          REST_BENCH_ISOLATED_DATABASE: "true",
          REST_BENCH_ISOLATED_REDIS: "false",
        },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("explicit isolated Redis opt-in");
  });
});
