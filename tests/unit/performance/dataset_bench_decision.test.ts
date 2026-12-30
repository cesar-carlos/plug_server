import { randomUUID } from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { expect, it, vi } from "vitest";
import { verifyControls, verifyProfileControls } from "../../performance/dataset_bench_controls";
import type { ShadowPair } from "../../performance/dataset_bench_evidence";
import {
  assessDatasetRound,
  classifyProfile,
  confirmDatasetRound,
} from "../../performance/dataset_bench_decision";
import {
  datasetSchedule,
  measurementPairs,
  preparationSamples,
  shadowSamples,
  shadowWarmups,
} from "../../performance/dataset_bench_schedule";
import { datasetProfiles } from "../../performance/dataset_bench_report";

function trial(order: number[]): ShadowPair["base"] {
  const preparation = datasetProfiles.map((p) => ({
    ...p,
    dispatches: preparationSamples * 2,
    rows: preparationSamples * 2 * p.pageSize,
    extractionMs: Array.from({ length: preparationSamples }, () => 100),
  }));
  return {
    run: randomUUID(),
    affinity: process.platform === "linux" ? "0" : "unbound",
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    warmups: shadowWarmups,
    samples: shadowSamples,
    preparation,
    profiles: order.map((index) => {
      const profile = datasetProfiles[index]!;
      return {
        ...profile,
        dispatches: shadowSamples * 2,
        rows: shadowSamples * 2 * profile.pageSize,
        extractionMs: Array.from({ length: shadowSamples }, () => 100),
        pages: Array.from({ length: 2 * (shadowSamples + shadowWarmups) }, () => ({
          page: 50,
          initial: 3,
          before: 2,
          after: 4,
          postgres: 6,
          outbound: 1,
          inbound: 1,
        })),
        gcMs: Array.from({ length: 2 * (shadowSamples + shadowWarmups) }, () => 0),
      };
    }),
  };
}
function round(official = false): ShadowPair[] {
  return measurementPairs(official).map((s) => ({
    base: trial(s.order),
    head: trial(s.order),
  }));
}
const ratios = (latency = 1, rate = 1): { latency: number; rate: number }[] =>
  Array.from({ length: 4 }, () => ({ latency, rate }));

it.each([
  [5.4375, 97.55514705882354, "passed"],
  [5.4375, 97.55514705882354 + 0.00001, "failed"],
  [5.4375, 97.55514705882354 - 0.00001, "passed"],
  [15.33, 15.33 * 1.05, "passed"],
  [15.33, 15.33 * 1.05 + 0.00001, "failed"],
] as const)("preserves the exact multiplication boundary for %s and %s", (ms, last, status) => {
  const data = round();
  for (const [i, pair] of data.entries())
    for (const side of ["base", "head"] as const) {
      const p = pair[side].profiles.find((v) => v.dataset === "vendas" && v.pageSize === 250)!;
      const candidate = side === "head" && datasetSchedule()[i]!.group === "change";
      p.extractionMs = p.extractionMs.map((_, n) =>
        candidate && (ms === 15.33 || n % 96 === 95) ? last : ms,
      );
      p.pages = p.pages.map((_, n) => ({
        page: (p.extractionMs[Math.floor(n / 2) - shadowWarmups] ?? ms) / 2,
        initial: 0.2,
        before: 0.3,
        after: 0.1,
        postgres: 0.45,
        outbound: 0.2,
        inbound: 0.2,
      }));
    }
  expect(assessDatasetRound(data).status).toBe(status);
});

it("accepts equality at both boundaries and detects stable degradation", () => {
  expect(classifyProfile(ratios(), ratios(1.05, 0.85)).status).toBe("passed");
  expect(classifyProfile(ratios(), ratios(1.051)).status).toBe("failed");
  expect(classifyProfile(ratios(), ratios(1, 0.849)).status).toBe("failed");
  expect(assessDatasetRound(round()).status).toBe("passed");
});
it("blocks contradictory evidence, including a three-to-one vote with noisy controls", () => {
  const control = ratios(1.14);
  control[3]!.latency = 1.01;
  expect(classifyProfile(control, ratios(1.11)).status).toBe("inconclusive");
  for (const latency of [0.86, 1.14])
    expect(classifyProfile(ratios(latency), ratios()).status).toBe("inconclusive");
  expect(classifyProfile(ratios(1.03), ratios(1.04)).status).toBe("inconclusive");
  const one = ratios();
  one[0]!.rate = 0.84;
  expect(classifyProfile(ratios(), one).status).toBe("inconclusive");
  expect(() => classifyProfile([], ratios())).toThrow();
  expect(() => classifyProfile(ratios(), ratios(NaN))).toThrow();
});
it("should reject an unprepared gate even when Estoque/250 timings are identical", () => {
  const pairs = round(true);
  for (const pair of pairs) {
    Reflect.deleteProperty(pair.head, "preparation");
    Reflect.deleteProperty(pair.base, "preparation");
  }
  expect(() => assessDatasetRound(pairs, new Set(), true)).toThrow(/preparation/);
});

it("should keep the Estoque/250 gate inconclusive if only pooled p95 exceeds 105%", () => {
  const pairs = round(true);
  for (const [i, pair] of pairs.entries()) {
    pair.base.preparation[1]!.extractionMs.fill(500);
    const stock = pair.head.profiles.find((p) => p.dataset === "estoque" && p.pageSize === 250)!;
    // 58 slow samples reach the pooled p95 but only one pair's own p95.
    for (let j = 0; j < (i === 0 ? 16 : 14); j++) {
      stock.extractionMs[j] = 105.27;
      stock.pages[2 * (shadowWarmups + j)]!.page += 5.27;
    }
  }
  const result = assessDatasetRound(pairs, new Set(), true);
  const stock = result.profiles[1]!;
  expect(stock.pooled).toMatchObject({ samples: 1152, baseP95: 100, headP95: 105.27 });
  expect(stock.status).toBe("inconclusive");
  expect(result.status).toBe("inconclusive");
});

it("requires exactly the four matched revision pairs in the official gate", () => {
  const pairs = round(true);
  expect(pairs).toHaveLength(4);
  expect(assessDatasetRound(pairs, new Set(), true).status).toBe("passed");
  expect(verifyControls(pairs, true)).toHaveLength(24);
  expect(() => assessDatasetRound(round(), new Set(), true)).toThrow();
  expect(() => assessDatasetRound(pairs.slice(1), new Set(), true)).toThrow();
  pairs[1]!.head.affinity = "1";
  expect(() => assessDatasetRound(pairs, new Set(), true)).toThrow();
}, 15000);
it("should reject an unprimed diagnostic even with perfectly equal timed samples", () => {
  const data = round();
  Reflect.deleteProperty(data[0]!.head, "preparation");
  expect(() => assessDatasetRound(data)).toThrow(/preparation/);
});

it("should keep the Estoque/250 panel breach visible after priming both revisions", () => {
  const data = round();
  const schedule = datasetSchedule();
  for (const [i, pair] of data.entries()) {
    // A slow preparation must not inflate the reference p95.
    pair.base.preparation[1]!.extractionMs.fill(500);
    if (schedule[i]!.group !== "change") continue;
    const stock = pair.head.profiles[schedule[i]!.order.indexOf(1)]!;
    const delay = i < 8 ? 5.46 : 0.71;
    for (let k = 0; k < Math.ceil(shadowSamples * 0.06); k++) {
      stock.extractionMs[k] = 100 + delay;
      stock.pages[(shadowWarmups + k) * 2]!.page += delay;
    }
  }
  const result = assessDatasetRound(data);
  const stock = result.profiles[1]!;
  expect(stock.pooled.baseP95).toBe(100);
  expect(stock.pooled.headP95).toBeCloseTo(100.71);
  expect(stock.panels?.map((p) => p.status)).toEqual(["failed", "passed"]);
  expect(stock.status).toBe("inconclusive");
  expect(result.status).toBe("inconclusive");
});

it("never accepts an incomplete, corrupt, duplicated or misplaced trial", () => {
  const data = round(),
    seen = new Set<string>();
  assessDatasetRound(data, seen);
  expect(() => assessDatasetRound(data, seen)).toThrow();
  expect(() => assessDatasetRound(data.slice(1))).toThrow();
  for (const corrupt of [
    (r: ReturnType<typeof trial>) => r.preparation.reverse(),
    (r: ReturnType<typeof trial>) => r.preparation[1]!.extractionMs.pop(),
    (r: ReturnType<typeof trial>) => r.preparation[1]!.dispatches--,
    (r: ReturnType<typeof trial>) => r.preparation[1]!.rows--,
    (r: ReturnType<typeof trial>) => r.profiles.reverse(),
    (r: ReturnType<typeof trial>) => r.profiles[0]!.dispatches--,
    (r: ReturnType<typeof trial>) => (r.profiles[0]!.extractionMs[1] = 105),
    (r: ReturnType<typeof trial>) => r.profiles[0]!.pages.pop(),
    (r: ReturnType<typeof trial>) => (r.profiles[0]!.pages[1]!.postgres = 30),
    (r: ReturnType<typeof trial>) => (r.profiles[0]!.gcMs[2] = 60),
    (r: ReturnType<typeof trial>) => r.profiles[0]!.rows--,
    (r: ReturnType<typeof trial>) => (r.run = data[0]!.base.run),
  ]) {
    const copy = structuredClone(data);
    corrupt(copy[1]!.head);
    expect(() => assessDatasetRound(copy)).toThrow();
  }
});
it("confirms only uncertainty once, without promotion or retries after an error", async () => {
  for (const status of ["failed", "passed"] as const) {
    const run = vi.fn(async () => status);
    expect(await confirmDatasetRound(run)).toBe(status);
    expect(run).toHaveBeenCalledTimes(1);
  }
  for (const second of ["passed", "failed", "inconclusive"] as const) {
    const run = vi.fn(async () => second).mockResolvedValueOnce("inconclusive");
    expect(await confirmDatasetRound(run)).toBe(second === "failed" ? "failed" : "inconclusive");
    expect(run).toHaveBeenCalledTimes(2);
  }
  const aborted = vi.fn(async () => {
    throw new Error("interrupted");
  });
  await expect(confirmDatasetRound(aborted)).rejects.toThrow("interrupted");
  expect(aborted).toHaveBeenCalledTimes(1);
});

it.each(datasetProfiles.map((profile, index) => ({ ...profile, index })))(
  "calibrates $dataset/$pageSize independently on copies, including a throughput-only stall",
  ({ dataset, pageSize, index }) => {
    const data = round();
    const original = structuredClone(data);
    const checks = verifyProfileControls(data, index);
    expect(checks).toEqual(
      ["equal", "within", "over", "eight", "ten", "stall"].map((mode) => ({
        target: dataset + "/" + pageSize,
        mode,
        status: mode === "equal" || mode === "within" ? "passed" : "failed",
      })),
    );
    // Compare the entire nested report without per-field matcher overhead.
    deepStrictEqual(data, original);
  },
  15000,
);
