import { writeFile } from "node:fs/promises";
import { PerformanceObserver } from "node:perf_hooks";
import { it } from "vitest";
import { env } from "../../src/shared/config/env";
import { overrideEnv } from "../helpers/override_env";
import { createTestServer } from "../helpers/test_server";
import { measure } from "./dataset_bench_workload";
import { datasetProfiles } from "./dataset_bench_report";
import { shadowWarmups, shadowSamples, datasetSchedule } from "./dataset_bench_schedule";
import { observeGrants } from "./dataset_bench_probe";

it("records both verified pages with all three live permission checks", async () => {
  const path = process.env.DATASETS_BENCH_REPORT_PATH;
  const pair = datasetSchedule()[Number(process.env.DATASET_PAIR)];
  const run = process.env.DATASET_TRIAL;
  if (!path || !pair || !run) throw new Error("Missing shadow destination or schedule");
  const previous = env.datasetTokens;
  const server = await createTestServer();
  const profiles = [];
  const gc: { at: number; duration: number }[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) gc.push({ at: e.startTime, duration: e.duration });
  });
  observer.observe({ entryTypes: ["gc"] });
  try {
    for (const index of pair.order) {
      const profile = datasetProfiles[index]!;
      const probe = await observeGrants();
      try {
        const result = await measure(server.getUrl(), profile, probe, shadowWarmups, shadowSamples);
        await new Promise<void>((done) => setImmediate(done));
        const pages = probe.pages;
        const windows = probe.windows.map(([start, end]) =>
          gc.reduce(
            (sum, { at, duration }) =>
              sum + Math.max(0, Math.min(end, at + duration) - Math.max(start, at)),
            0,
          ),
        );
        profiles.push({ ...result, pages, gcMs: windows });
      } finally {
        probe.close();
      }
    }
  } finally {
    observer.disconnect();
    overrideEnv("datasetTokens", previous);
    await server.close();
  }
  await writeFile(
    path,
    JSON.stringify({
      run,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      profiles,
      warmups: shadowWarmups,
      samples: shadowSamples,
    }),
    { flag: "wx" },
  );
});
