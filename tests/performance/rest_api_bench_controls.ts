import { percentile } from "../../src/shared/utils/percentile";
import type { RestApiBenchReport, ScenarioResult } from "./rest_api_bench_harness";
import { restApiBenchComparisonErrors } from "./rest_api_bench_reports";

export function assertIdenticalSources(fingerprints: {
  readonly base: string;
  readonly head: string;
}): void {
  if (!fingerprints.base || fingerprints.base !== fingerprints.head)
    throw new Error("A/A requires identical source fingerprints");
}

interface Control {
  readonly percent: number;
  readonly detected: string[];
}

// Synthetic evidence only. Do not substitute these reports for worker output.
export function injectLatency(s: ScenarioResult, factor: number): ScenarioResult {
  const children = s.repetitions?.map((child) => injectLatency(child, factor));
  const values = s.latencySamplesMs.map((t) => t * factor);
  const quantile = (key: "p50Ms" | "p95Ms" | "p99Ms", q: number): number => {
    if (!children) return percentile(values, q);
    const ordered = children.map((c) => c[key]).sort((a, b) => a - b);
    return (
      (ordered[Math.floor((ordered.length - 1) / 2)]! + ordered[Math.floor(ordered.length / 2)]!) /
      2
    );
  };
  return {
    ...s,
    ...(children ? { repetitions: children } : {}),
    latencySamplesMs: values,
    p50Ms: quantile("p50Ms", 50),
    p95Ms: quantile("p95Ms", 95),
    p99Ms: quantile("p99Ms", 99),
  };
}

export function runRestBenchControls(base: RestApiBenchReport): Control[] {
  if (
    restApiBenchComparisonErrors(base).length ||
    base.config.comparisonTrials !== 4 ||
    base.config.repeats !== 9
  )
    throw new Error("Cannot calibrate against invalid REST evidence");
  return [0, 4, 5.1, 8, 10].map((percent) => {
    const scenarios = base.scenarios.map((s) => injectLatency(s, 1 + percent / 100));
    const errors = restApiBenchComparisonErrors({ ...base, scenarios }, base);
    const expected =
      percent > 5 ? scenarios.filter((s) => s.name !== "refresh_saturated").map((s) => s.name) : [];
    if (
      errors.length !== expected.length ||
      expected.some((name) => !errors.some((e) => e.startsWith(name + ": p95 ")))
    )
      throw new Error("REST comparator failed synthetic latency control at " + percent + "%");
    return { percent, detected: expected };
  });
}
