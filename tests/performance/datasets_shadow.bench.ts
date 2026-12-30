import { writeFile } from "node:fs/promises";
import { PerformanceObserver } from "node:perf_hooks";
import { it } from "vitest";
import { env } from "../../src/shared/config/env";
import { overrideEnv } from "../helpers/override_env";
import { createTestServer } from "../helpers/test_server";
import { measure, prepareDiagnostic } from "./dataset_bench_workload";
import { datasetProfiles } from "./dataset_bench_report";
import {
  shadowWarmups,
  preparationSamples,
  shadowSamples,
  datasetSchedule,
  datasetStages,
  blockSize,
} from "./dataset_bench_schedule";
import { createRestBenchTurnWaiter, readRestBenchCpuAffinity } from "./rest_api_bench_coordination";
import { observeGrants } from "./dataset_bench_probe";

it("records both verified pages with all three live permission checks", async () => {
  const path = process.env.DATASETS_BENCH_REPORT_PATH;
  const pair = datasetSchedule()[Number(process.env.DATASET_PAIR)];
  const run = process.env.DATASET_TRIAL;
  if (!path || !pair || !run) throw new Error("Missing shadow destination or schedule");
  if (!process.env.REST_BENCH_COORDINATOR_URL)
    throw new Error("Paired measurement requires a coordinator");
  const wait = createRestBenchTurnWaiter();
  const mode = process.env.DATASET_BENCH_MODE;
  if (mode !== "gate" && mode !== "diagnostic") throw new Error("Missing dataset benchmark mode");
  const stages = datasetStages(pair.order, mode);
  let stage = 0;
  const turns = { size: blockSize(mode), next: (): Promise<void> => wait(stages[stage++]!) };
  const previous = env.datasetTokens;
  const server = await createTestServer();
  const profiles = [];
  const preparation = [];
  const gc: { at: number; duration: number }[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) gc.push({ at: e.startTime, duration: e.duration });
  });
  observer.observe({ entryTypes: ["gc"] });
  try {
    const fixtures = mode === "diagnostic" ? await prepareDiagnostic() : undefined;
    if (fixtures) {
      for (const [index, profile] of datasetProfiles.entries()) {
        const probe = await observeGrants();
        try {
          preparation.push(
            await measure(server.getUrl(), profile, {
              fixture: fixtures[index]!,
              probe,
              warmups: 0,
              samples: preparationSamples,
              turns,
            }),
          );
        } finally {
          probe.close();
        }
      }
    }
    for (const index of pair.order) {
      const profile = datasetProfiles[index]!;
      const probe = await observeGrants();
      try {
        const result = await measure(server.getUrl(), profile, {
          ...(fixtures ? { fixture: fixtures[index]! } : {}),
          probe,
          warmups: shadowWarmups,
          samples: shadowSamples,
          turns,
        });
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
    await wait("complete");
  } finally {
    observer.disconnect();
    overrideEnv("datasetTokens", previous);
    await server.close();
  }
  await writeFile(
    path,
    JSON.stringify({
      run,
      affinity: process.platform === "linux" ? readRestBenchCpuAffinity() : "unbound",
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ...(mode === "diagnostic" ? { preparation } : {}),
      profiles,
      warmups: shadowWarmups,
      samples: shadowSamples,
    }),
    { flag: "wx" },
  );
});
