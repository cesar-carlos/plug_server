import { assessDatasetRound } from "./dataset_bench_decision";
import { datasetSchedule, shadowWarmups } from "./dataset_bench_schedule";
import { datasetProfiles } from "./dataset_bench_report";
import type { ShadowPair } from "./dataset_bench_evidence";

type Mode = "equal" | "within" | "over" | "eight" | "ten" | "stall";
const modes = { equal: 1, within: 1.04, over: 1.051, eight: 1.08, ten: 1.1, stall: 1 } as const;

// Keep the measured distribution, including its slowest samples. Inject delay in
// a single profile on a copy. Reconcile the corresponding page for each sample.
export function injectDelay(
  pairs: ShadowPair[],
  target: number,
  mode: Mode,
  official = false,
): ShadowPair[] {
  const schedule = datasetSchedule().filter((p) => !official || p.group === "change");
  const copy = structuredClone(pairs);
  for (const [i, pair] of copy.entries()) {
    pair.head.profiles = structuredClone(pair.base.profiles);
    if (schedule[i]!.group === "control") continue;
    const profile = pair.head.profiles[schedule[i]!.order.indexOf(target)]!;
    const times = profile.extractionMs;
    const total = times.reduce((a, b) => a + b, 0);
    const slowest = times.indexOf(Math.max(...times));
    for (const [k, ms] of times.entries()) {
      const delay = mode === "stall" ? (k === slowest ? total : 0) : ms * (modes[mode] - 1);
      times[k] = ms + delay;
      profile.pages[2 * (k + shadowWarmups)]!.page += delay;
    }
  }
  return copy;
}

export function verifyControls(
  pairs: ShadowPair[],
  official = false,
): { mode: Mode; target: string; status: string }[] {
  const checks = [];
  for (const [index, { dataset, pageSize }] of datasetProfiles.entries()) {
    for (const mode of Object.keys(modes) as Mode[]) {
      const result = assessDatasetRound(
        injectDelay(pairs, index, mode, official),
        new Set(),
        official,
      );
      const expected = mode === "equal" || mode === "within" ? "passed" : "failed";
      if (
        result.status !== expected ||
        result.profiles.some((p, j) => p.status !== (index === j ? expected : "passed"))
      )
        throw new Error("Dataset control mismatch: " + dataset + "/" + pageSize + " " + mode);
      checks.push({ mode, target: dataset + "/" + pageSize, status: result.status });
    }
  }
  return checks;
}
