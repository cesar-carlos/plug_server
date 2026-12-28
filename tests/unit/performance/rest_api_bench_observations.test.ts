import { expect, it } from "vitest";
import {
  observeBlock,
  tailSignals,
  validateWarmup,
} from "../../performance/rest_api_bench_observations";
import { report } from "./rest_report_fixture";
import { restApiBenchComparisonErrors } from "../../performance/rest_api_bench_reports";

it("separates GC outside the request clock and retains both 64-request windows", () => {
  const result = observeBlock(
    [...Array<number>(64).fill(6), ...Array<number>(64).fill(1)],
    [
      { startTime: 2, duration: 15 },
      { startTime: 10, duration: 2 },
      { startTime: 20, duration: 5 },
    ],
    10,
    10,
  );
  expect(result).toEqual({ firstP95Ms: 6, lastP95Ms: 1, gcCount: 1, gcMs: 2 });
});
it("raises a p99 warning even when p95 is flat", () => {
  const base = report(),
    head = report();
  const scenario = head.scenarios[0]!;
  for (const leaf of scenario.repetitions!) {
    const samples = [...leaf.latencySamplesMs];
    samples[samples.length - 1] = 13;
    Object.assign(leaf, { latencySamplesMs: samples, p99Ms: 13 });
  }
  Object.assign(scenario, {
    latencySamplesMs: scenario.repetitions!.flatMap((r) => r.latencySamplesMs),
    p99Ms: 13,
  });
  expect(restApiBenchComparisonErrors(head, base)).toEqual([]);
  const signals = tailSignals(base, head);
  expect(signals[0]).toMatchObject({ name: "remote_presence", warning: true, p99Ratio: 1.3 });
});
it("fails a warmup with an unexpected HTTP status", () => {
  expect(() => validateWarmup("etag_poll", 304, [{ status: 304 }, { status: 500 }])).toThrow(
    "warmup",
  );
  expect(() => validateWarmup("etag_poll", 304, { status: 304 })).not.toThrow();
});
