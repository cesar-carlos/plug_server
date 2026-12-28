import { createHash } from "node:crypto";
import { percentile } from "../../src/shared/utils/percentile";
import { restBenchGroups, restBenchProfiles } from "./rest_api_bench_groups";
import { blockDigest } from "./rest_api_bench_digest";

import type { RestApiBenchReport, ScenarioResult } from "./rest_api_bench_harness";

export const REST_BENCH_COMPARISON_SCHEDULE = [
  "base",
  "head",
  "head",
  "base",
  "head",
  "base",
  "base",
  "head",
] as const;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
};

/** Diagnostic only: retain every trial and keep pass/fail limits independent of dispersion. */
export const restApiBenchVariability = (
  report: RestApiBenchReport,
): Array<{
  name: string;
  p95ByTrialMs: number[];
  medianP95Ms: number;
  medianAbsoluteDeviationMs: number;
  rangeMs: number;
}> =>
  report.scenarios.map((scenario) => {
    const p95ByTrialMs = (scenario.repetitions ?? [scenario]).map((trial) => trial.p95Ms);
    const medianP95Ms = median(p95ByTrialMs);
    return {
      name: scenario.name,
      p95ByTrialMs,
      medianP95Ms,
      medianAbsoluteDeviationMs: median(p95ByTrialMs.map((value) => Math.abs(value - medianP95Ms))),
      rangeMs: Math.max(...p95ByTrialMs) - Math.min(...p95ByTrialMs),
    };
  });

const hasCompleteLatencyTree = (
  scenario: ScenarioResult,
  iterations: number,
  groups: readonly number[],
): boolean => {
  const expected = groups.reduce((total, count) => total * count, iterations);
  if (
    !Number.isSafeInteger(expected) ||
    !Number.isSafeInteger(iterations) ||
    iterations <= 0 ||
    !/^[a-f0-9]{64}$/.test(scenario.responseDigest) ||
    ![scenario.errors, scenario.timeouts].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    !Number.isFinite(scenario.throughputPerSec) ||
    scenario.throughputPerSec <= 0 ||
    !Number.isFinite(scenario.heapGrowthBytes) ||
    scenario.heapGrowthBytes < 0 ||
    expected <= 0 ||
    !Array.isArray(scenario.latencySamplesMs) ||
    scenario.latencySamplesMs.length !== expected ||
    !scenario.latencySamplesMs.every((sample) => Number.isFinite(sample) && sample >= 0)
  )
    return false;
  if (groups.length === 0)
    return (
      scenario.repetitions === undefined &&
      scenario.elapsedMs !== undefined &&
      scenario.elapsedMs > 0 &&
      scenario.throughputPerSec === (iterations * 1000) / scenario.elapsedMs &&
      scenario.heapPeakBytes !== undefined &&
      scenario.heapGrowthBytes === scenario.heapPeakBytes - scenario.heapStartBytes &&
      scenario.p50Ms === percentile(scenario.latencySamplesMs, 50) &&
      scenario.p95Ms === percentile(scenario.latencySamplesMs, 95) &&
      scenario.p99Ms === percentile(scenario.latencySamplesMs, 99)
    );
  const repetitions = scenario.repetitions;
  if (
    scenario.elapsedMs !== undefined ||
    scenario.heapPeakBytes !== undefined ||
    !Array.isArray(repetitions) ||
    repetitions.length !== groups[0] ||
    !repetitions.every(
      (child: ScenarioResult) =>
        child.name === scenario.name &&
        (groups.length === 1 || child.responseDigest === scenario.responseDigest) &&
        hasCompleteLatencyTree(child, iterations, groups.slice(1)),
    )
  )
    return false;
  if (groups.length === 1 && blockDigest(repetitions) !== scenario.responseDigest) return false;
  // The worker uses nearest rank across repetitions. The cross-trial
  // aggregate averages the two central values of the four sorted trials.
  const summarize = groups.length === 1 ? (values: number[]) => percentile(values, 50) : median;
  for (const key of ["p50Ms", "p95Ms", "p99Ms", "throughputPerSec", "heapGrowthBytes"] as const)
    if (scenario[key] !== summarize(repetitions.map((child: ScenarioResult) => child[key])))
      return false;
  for (const key of ["errors", "timeouts"] as const)
    if (
      scenario[key] !== repetitions.reduce((n: number, child: ScenarioResult) => n + child[key], 0)
    )
      return false;
  const flattened = repetitions.flatMap((child) => child.latencySamplesMs);
  return flattened.every((sample, index) => sample === scenario.latencySamplesMs[index]);
};

const hasCompleteLatencySamples = (
  report: RestApiBenchReport,
  scenario: ScenarioResult,
): boolean => {
  const iterations =
    report.config.scenarioProfiles?.[scenario.name]?.iterations ?? report.config.iterations;
  const groups =
    report.config.comparisonTrials === undefined
      ? [report.config.repeats]
      : [report.config.comparisonTrials, report.config.repeats];
  return (
    (report.config.comparisonTrials === undefined || report.config.comparisonTrials === 4) &&
    Number.isSafeInteger(report.config.repeats) &&
    report.config.repeats > 0 &&
    hasCompleteLatencyTree(scenario, iterations, groups)
  );
};

const validManifest = (report: RestApiBenchReport): boolean => {
  const { scenarioFilter, measurementOrder, repeats } = report.config;
  const actual = report.scenarios.map((s) => s.name);
  const expected =
    scenarioFilter === "all"
      ? Object.values(restBenchGroups).flat()
      : scenarioFilter.startsWith("group:")
        ? restBenchGroups[scenarioFilter.slice(6)]
        : scenarioFilter.split(",");
  return (
    report.harnessVersion === 18 &&
    (measurementOrder === "standalone" ||
      (measurementOrder === "paired-repetitions-v1" &&
        repeats === 9 &&
        JSON.stringify(report.config.scenarioProfiles) === JSON.stringify(restBenchProfiles))) &&
    Array.isArray(expected) &&
    actual.length > 0 &&
    new Set(actual).size === actual.length &&
    actual.length === expected.length &&
    actual.every(
      (n) => expected.includes(n) && Object.values(restBenchGroups).flat().includes(n),
    ) &&
    createHash("sha256").update(JSON.stringify(report.config)).digest("hex") ===
      report.configFingerprint
  );
};

/** All fixed-schedule trials contribute; never select the fastest or retry a failing trial. */
export const aggregateRestApiBenchReports = (
  reports: readonly RestApiBenchReport[],
): RestApiBenchReport => {
  if (reports.length !== 4)
    throw new Error("REST comparison requires exactly four trials per revision");
  const first = reports[0]!;
  for (const report of reports) {
    if (
      report.harnessVersion !== first.harnessVersion ||
      report.configFingerprint !== first.configFingerprint ||
      JSON.stringify(report.config) !== JSON.stringify(first.config) ||
      JSON.stringify(report.versions) !== JSON.stringify(first.versions) ||
      report.nodeVersion !== first.nodeVersion ||
      report.platform !== first.platform ||
      JSON.stringify(report.scenarios.map((scenario) => scenario.name)) !==
        JSON.stringify(first.scenarios.map((scenario) => scenario.name))
    ) {
      throw new Error("REST trials must use the same harness, configuration and scenarios");
    }
    if (!validManifest(report) || report.config.comparisonTrials !== undefined)
      throw new Error("Invalid trial manifest");
    if (report.scenarios.some((scenario) => !hasCompleteLatencySamples(report, scenario)))
      throw new Error("REST trials must retain every latency sample");
  }
  const config = { ...first.config, comparisonTrials: reports.length };
  return {
    ...first,
    config,
    configFingerprint: createHash("sha256").update(JSON.stringify(config)).digest("hex"),
    scenarios: first.scenarios.map((scenario, index): ScenarioResult => {
      const trials = reports.map((report) => report.scenarios[index]!);
      if (trials.some((trial) => trial.responseDigest !== scenario.responseDigest)) {
        throw new Error(`REST response changed between trials: ${scenario.name}`);
      }
      return {
        ...scenario,
        repetitions: trials,
        latencySamplesMs: trials.flatMap((trial) => trial.latencySamplesMs),
        p50Ms: median(trials.map((trial) => trial.p50Ms)),
        p95Ms: median(trials.map((trial) => trial.p95Ms)),
        p99Ms: median(trials.map((trial) => trial.p99Ms)),
        throughputPerSec: median(trials.map((trial) => trial.throughputPerSec)),
        heapGrowthBytes: median(trials.map((trial) => trial.heapGrowthBytes)),
        retainedHeapGrowthBytes: median(trials.map((trial) => trial.retainedHeapGrowthBytes)),
        heapStartBytes: median(trials.map((trial) => trial.heapStartBytes)),
        heapAfterGcBytes: median(trials.map((trial) => trial.heapAfterGcBytes)),
        rssPeakBytes: Math.max(...trials.map((trial) => trial.rssPeakBytes)),
        cpuUserMs: median(trials.map((trial) => trial.cpuUserMs)),
        cpuSystemMs: median(trials.map((trial) => trial.cpuSystemMs)),
        eventLoopDelayP95Ms: median(trials.map((trial) => trial.eventLoopDelayP95Ms)),
        sqlQueries: median(trials.map((trial) => trial.sqlQueries)),
        redisCommands: median(trials.map((trial) => trial.redisCommands)),
        refreshWaitMs: median(trials.map((trial) => trial.refreshWaitMs)),
        refreshWaitingPeak: Math.max(...trials.map((trial) => trial.refreshWaitingPeak)),
        peakActiveRpcs: Math.max(...trials.map((trial) => trial.peakActiveRpcs)),
        errors: trials.reduce((sum, trial) => sum + trial.errors, 0),
        timeouts: trials.reduce((sum, trial) => sum + trial.timeouts, 0),
      };
    }),
  };
};

/** The original regression limits apply unchanged to individual or aggregated reports. */
export const restApiBenchComparisonErrors = (
  report: RestApiBenchReport,
  baseline?: RestApiBenchReport,
): string[] => {
  const errors: string[] = [];
  for (const scenario of report.scenarios) {
    if (!hasCompleteLatencySamples(report, scenario))
      errors.push(`${scenario.name}: missing or invalid latency samples`);
    if (scenario.errors !== 0) errors.push(`${scenario.name}: response errors`);
    if (scenario.timeouts !== 0) errors.push(`${scenario.name}: timeouts`);
  }
  if (!validManifest(report))
    errors.push("Invalid REST benchmark manifest or configuration fingerprint");
  if (!baseline) return errors;
  for (const error of restApiBenchComparisonErrors(baseline)) errors.push("baseline: " + error);
  for (const key of ["harnessVersion", "configFingerprint", "nodeVersion", "platform"] as const) {
    if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key]))
      errors.push(`Mismatched ${key}`);
  }
  // Prisma is part of the candidate being measured, so dependency upgrades may
  // differ across revisions. Retain its reported version and require it to stay
  // identical within each revision's four trials (aggregateRestApiBenchReports).
  // External services must remain identical across both revisions.
  for (const key of ["postgres", "redis"] as const) {
    if (report.versions[key] !== baseline.versions[key]) errors.push(`Mismatched versions.${key}`);
  }
  if (
    JSON.stringify(report.scenarios.map((scenario) => scenario.name)) !==
    JSON.stringify(baseline.scenarios.map((scenario) => scenario.name))
  ) {
    return [...errors, "Mismatched scenarios"];
  }
  for (const [index, scenario] of report.scenarios.entries()) {
    const reference = baseline.scenarios[index]!;
    if (scenario.responseDigest !== reference.responseDigest)
      errors.push(`${scenario.name}: response changed`);
    if (scenario.name === "refresh_saturated") continue;
    if (!(scenario.p95Ms <= reference.p95Ms * 1.05))
      errors.push(`${scenario.name}: p95 ${scenario.p95Ms} > ${reference.p95Ms * 1.05}`);
    if (!(scenario.throughputPerSec >= reference.throughputPerSec * 0.85))
      errors.push(
        `${scenario.name}: throughput ${scenario.throughputPerSec} < ${reference.throughputPerSec * 0.85}`,
      );
    if (!(scenario.heapGrowthBytes <= reference.heapGrowthBytes * 1.1))
      errors.push(
        `${scenario.name}: heap ${scenario.heapGrowthBytes} > ${reference.heapGrowthBytes * 1.1}`,
      );
  }
  return errors;
};
