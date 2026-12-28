import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { blockDigest, RestResponseDigest } from "../../performance/rest_api_bench_digest";
import type { RestApiBenchReport } from "../../performance/rest_api_bench_harness";
import {
  aggregateRestApiBenchReports,
  restApiBenchComparisonErrors,
  restApiBenchVariability,
  REST_BENCH_COMPARISON_SCHEDULE,
} from "../../performance/rest_api_bench_reports";

import { report } from "./rest_report_fixture";
const metricReport = (key: string, value: number): RestApiBenchReport =>
  report(
    key === "p95Ms" ? value : 10,
    key === "throughputPerSec" ? value : 100,
    key === "heapGrowthBytes" ? value : 1000,
  );
describe("REST benchmark comparison", () => {
  it("hashes the first and middle responses even when the last is identical", () => {
    const digest = (items: number[]): string => {
      const h = new RestResponseDigest();
      for (const item of items) h.add({ item });
      return h.finish();
    };
    expect(digest([1, 2, 3])).not.toBe(digest([0, 2, 3]));
    expect(digest([1, 2, 3])).not.toBe(digest([1, 0, 3]));
  });
  it("allows changing idempotency responses in order but rejects reordered blocks", () => {
    const ordered = report(),
      changed = report();
    for (const [index, trial] of [ordered, changed].entries()) {
      const scenario = trial.scenarios[0]!;
      Object.assign(scenario.repetitions![index]!, { responseDigest: "c".repeat(64) });
      Object.assign(scenario, { responseDigest: blockDigest(scenario.repetitions!) });
      expect(restApiBenchComparisonErrors(trial)).toEqual([]);
    }
    expect(restApiBenchComparisonErrors(ordered, changed)).toContain(
      "remote_presence: response changed",
    );
  });
  it.each([
    "p50Ms",
    "p95Ms",
    "p99Ms",
    "throughputPerSec",
    "heapGrowthBytes",
    "errors",
    "timeouts",
    "responseDigest",
    "name",
  ] as const)("rejects a stale nested %s even on the reference side", (key) => {
    const source = report();
    const leaf = source.scenarios[0]!.repetitions![3]!;
    Object.assign(leaf, { [key]: typeof leaf[key] === "string" ? "changed" : 10000 });
    expect(restApiBenchComparisonErrors(source).length).toBeGreaterThan(0);
    expect(restApiBenchComparisonErrors(report(), source).length).toBeGreaterThan(0);
  });
  it("rejects a changed latency distribution even with matching flattened samples", () => {
    const source = report();
    const scenario = source.scenarios[0]!;
    for (const block of scenario.repetitions!)
      Object.assign(block, { latencySamplesMs: block.latencySamplesMs.map((x) => x * 1.3) });
    Object.assign(scenario, {
      latencySamplesMs: scenario.repetitions!.flatMap((b) => b.latencySamplesMs),
    });
    expect(restApiBenchComparisonErrors(source).length).toBeGreaterThan(0);
  });
  it("rejects an empty scenario list", () => {
    expect(restApiBenchComparisonErrors({ ...report(), scenarios: [] })).not.toEqual([]);
  });
  it("reports trial dispersion without discarding the slow trial or relaxing the gate", () => {
    const base = report();
    const trials = [10, 10, 12, 20].map((p95Ms) => {
      return report(p95Ms);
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
    const head = metricReport(key, value);
    base.versions.prisma = "7.10.0";
    head.versions.prisma = "7.10.1";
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
      return report(p95Ms);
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
      const base = aggregateRestApiBenchReports(Array.from({ length: 4 }, () => report()));
      const head = aggregateRestApiBenchReports(
        Array.from({ length: 4 }, () => {
          return metricReport(key, value);
        }),
      );
      expect(restApiBenchComparisonErrors(head, base).join("\n")).toContain(message);
    },
  );

  it("should preserve one failed response or timeout even when other trials pass", () => {
    const trials = Array.from({ length: 4 }, () => report());
    Object.assign(trials[2]!.scenarios[0]!.repetitions![2]!, { errors: 1, timeouts: 1 });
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
      trial.config.scenarioFilter = name;
      trial.configFingerprint = createHash("sha256")
        .update(JSON.stringify(trial.config))
        .digest("hex");
      expect(restApiBenchComparisonErrors(trial)).toContain(
        `${name}: missing or invalid latency samples`,
      );
      trial.scenarios[0] = {
        ...trial.scenarios[0]!,
        latencySamplesMs: Array.from({ length: 9 * iterations }, () => 10),
        repetitions: trial.scenarios[0]!.repetitions!.map((repetition) => ({
          ...repetition,
          name,
          elapsedMs: (iterations * 1000) / repetition.throughputPerSec,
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
    const trials = Array.from({ length: 4 }, () => report());
    const changed = trials[1]!.scenarios[0]!;
    for (const child of changed.repetitions!)
      Object.assign(child, { responseDigest: "b".repeat(64) });
    Object.assign(changed, { responseDigest: blockDigest(changed.repetitions!) });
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
