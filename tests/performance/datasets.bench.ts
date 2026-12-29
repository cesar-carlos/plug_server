import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";
import { env } from "../../src/shared/config/env";
import { overrideEnv } from "../helpers/override_env";
import { createTestServer } from "../helpers/test_server";
import { measure } from "./dataset_bench_workload";
import {
  datasetProfiles,
  datasetRegressions,
  summarizeDatasetBench,
  warmups,
  type DatasetBenchReport,
} from "./dataset_bench_report";

it("measures complete verified two-page extractions through PostgreSQL, HTTP and Socket.IO", async () => {
  const previous = env.datasetTokens;
  const server = await createTestServer();
  const report: DatasetBenchReport = {
    version: 1,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    warmups,
    profiles: [],
  };
  try {
    for (const profile of datasetProfiles)
      report.profiles.push(await measure(server.getUrl(), profile));
  } finally {
    overrideEnv("datasetTokens", previous);
    await server.close();
  }
  const path = process.env.DATASETS_BENCH_REPORT_PATH ?? "tmp/datasets-bench.json";
  const baseline = process.env.DATASETS_BENCH_BASELINE_PATH;
  if (baseline && resolve(path) === resolve(baseline))
    throw new Error("Use a separate report path");
  const reference: unknown = baseline ? JSON.parse(await readFile(baseline, "utf8")) : undefined;
  process.stdout.write(JSON.stringify(summarizeDatasetBench(report)) + "\n");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(report));
  if (baseline) expect(datasetRegressions(report, reference)).toEqual([]);
});
