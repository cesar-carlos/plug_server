import { z } from "zod";
import { percentile } from "../../src/shared/utils/percentile";

export const datasetProfiles = [
  { dataset: "vendas", pageSize: 250, grants: 1 },
  { dataset: "estoque", pageSize: 250, grants: 1 },
  { dataset: "vendas", pageSize: 1000, grants: 200 },
  { dataset: "estoque", pageSize: 1000, grants: 200 },
] as const;
export type DatasetProfile = (typeof datasetProfiles)[number];
export const warmups = 8;
export const samples = 48;
const profile = z.strictObject({
  dataset: z.string(),
  pageSize: z.number().int(),
  grants: z.number().int(),
  extractionMs: z.array(z.number().finite().positive()).length(samples),
  dispatches: z.literal(samples * 2),
  rows: z.number().int().positive(),
});
const schema = z.strictObject({
  version: z.literal(1),
  node: z.literal(process.version),
  platform: z.literal(process.platform),
  arch: z.literal(process.arch),
  warmups: z.literal(warmups),
  profiles: z.array(profile).length(datasetProfiles.length),
});
export type DatasetBenchReport = z.infer<typeof schema>;

export function summarizeDatasetBench(input: unknown): {
  dataset: string;
  pageSize: number;
  grants: number;
  p50: number;
  p95: number;
  p99: number;
  rowsPerSecond: number;
}[] {
  const report = schema.parse(input);
  return report.profiles.map(({ dataset, pageSize, grants, rows, extractionMs }, i) => {
    const expected = datasetProfiles[i]!;
    if (
      dataset !== expected.dataset ||
      pageSize !== expected.pageSize ||
      grants !== expected.grants ||
      rows !== pageSize * 2 * samples
    )
      throw new Error("Invalid dataset benchmark profile");
    return {
      dataset,
      pageSize,
      grants,
      p50: percentile(extractionMs, 50),
      p95: percentile(extractionMs, 95),
      p99: percentile(extractionMs, 99),
      rowsPerSecond: (rows * 1000) / extractionMs.reduce((a, b) => a + b, 0),
    };
  });
}

export function datasetRegressions(input: unknown, baseline: unknown): string[] {
  const before = summarizeDatasetBench(baseline);
  return summarizeDatasetBench(input).flatMap((after, i) => {
    const reference = before[i]!;
    const label = after.dataset + "/" + after.pageSize;
    return [
      ...(after.p95 > reference.p95 * 1.05 ? [label + " p95"] : []),
      ...(after.rowsPerSecond < reference.rowsPerSecond * 0.85 ? [label + " throughput"] : []),
    ];
  });
}
