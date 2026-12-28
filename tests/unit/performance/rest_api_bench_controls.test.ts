import { expect, it } from "vitest";
import {
  aggregateRestApiBenchReports,
  restApiBenchComparisonErrors,
} from "../../performance/rest_api_bench_reports";
import {
  assertIdenticalSources,
  injectLatency,
  runRestBenchControls,
} from "../../performance/rest_api_bench_controls";
import { report } from "./rest_report_fixture";

const reference = (): ReturnType<typeof report> =>
  aggregateRestApiBenchReports(Array.from({ length: 4 }, () => report()));
it("refuses different revisions for a real A/A control", () => {
  expect(() => assertIdenticalSources({ base: "a", head: "b" })).toThrow("identical");
  expect(() => assertIdenticalSources({ base: "a", head: "a" })).not.toThrow();
});
it("recomputes an injected breach from raw samples and keeps the reference untouched", () => {
  const base = reference();
  const snapshot = JSON.stringify(base);
  const scenarios = base.scenarios.map((s) => injectLatency(s, 1.051));
  expect(scenarios[0]!.latencySamplesMs[33]).toBeCloseTo(10.51);
  expect(restApiBenchComparisonErrors({ ...base, scenarios }, base)).toHaveLength(1);
  expect(restApiBenchComparisonErrors({ ...base, scenarios }, base)[0]).toContain("p95");
  const result = runRestBenchControls(base);
  expect(result.map((c) => c.percent)).toEqual([0, 4, 5.1, 8, 10]);
  expect(result.map((c) => c.detected.length)).toEqual([0, 0, 1, 1, 1]);
  expect(JSON.stringify(base)).toBe(snapshot);
});
it("refuses corrupt control input rather than repairing it", () => {
  const base = reference();
  Object.assign(base.scenarios[0]!, { p95Ms: 1 });
  expect(() => runRestBenchControls(base)).toThrow("invalid");
});
