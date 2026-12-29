import { expect, it } from "vitest";
import {
  datasetProfiles,
  datasetRegressions,
  samples,
  summarizeDatasetBench,
  warmups,
  type DatasetBenchReport,
} from "../../performance/dataset_bench_report";

function report(): DatasetBenchReport {
  return {
    version: 1,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    warmups,
    profiles: datasetProfiles.map((profile) => ({
      ...profile,
      dispatches: samples * 2,
      rows: samples * 2 * profile.pageSize,
      extractionMs: Array.from({ length: samples }, () => 100),
    })),
  };
}

it("checks every dataset profile, including the exact p95 boundary", () => {
  const baseline = report();
  expect(datasetRegressions(report(), baseline)).toEqual([]);
  for (const [index, profile] of datasetProfiles.entries()) {
    const next = report();
    next.profiles[index]!.extractionMs.fill(105);
    expect(datasetRegressions(next, baseline)).toEqual([]);
    next.profiles[index]!.extractionMs.fill(105.1);
    expect(datasetRegressions(next, baseline)).toEqual([
      profile.dataset + "/" + profile.pageSize + " p95",
    ]);
  }
});
it("reports lost throughput even when only one extraction stalls", () => {
  const candidate = report();
  candidate.profiles[0]!.extractionMs[0] = 2000;
  expect(datasetRegressions(candidate, report())).toEqual(["vendas/250 throughput"]);
  expect(summarizeDatasetBench(candidate)[0]?.p99).toBe(2000);
});
it("refuses missing, duplicated, incompatible and incomplete samples on either side", () => {
  const corruptions: Array<(r: DatasetBenchReport) => void> = [
    (r) => {
      r.profiles.pop();
    },
    (r) => {
      r.profiles[1] = r.profiles[0]!;
    },
    (r) => {
      r.profiles[0]!.extractionMs.pop();
    },
    (r) => {
      r.profiles[0]!.extractionMs[0] = NaN;
    },
    (r) => {
      r.profiles[0]!.rows--;
    },
    (r) => {
      r.profiles[0]!.dispatches--;
    },
    (r) => {
      Object.assign(r, { node: "different" });
    },
  ];
  for (const corrupt of corruptions) {
    const broken = report();
    corrupt(broken);
    expect(() => datasetRegressions(broken, report())).toThrow();
    expect(() => datasetRegressions(report(), broken)).toThrow();
  }
});
