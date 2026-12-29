import { expect, it } from "vitest";
import {
  datasetSchedule,
  datasetStages,
  verifyTurns,
  shadowSamples,
  shadowWarmups,
} from "../../performance/dataset_bench_schedule";
import { compareDistributions } from "../../performance/dataset_bench_decision";

it("pairs all short blocks without omitting slow extractions or accepting the wrong side", () => {
  const pair = datasetSchedule()[0]!;
  const stages = datasetStages(pair.order);
  const turns = stages.flatMap((stage, i) =>
    (i % 2 ? ["head", "base"] : ["base", "head"]).map((label) => ({
      label,
      stage,
      completedAt: "done",
    })),
  );
  expect(shadowWarmups).toBeGreaterThanOrEqual(48);
  expect(shadowSamples).toBeGreaterThanOrEqual(192);
  expect(() => verifyTurns(pair, turns)).not.toThrow();
  expect(() => verifyTurns(pair, turns.slice(1))).toThrow();
  expect(() => verifyTurns({ ...pair, reverse: true }, turns)).toThrow();
  expect(() =>
    verifyTurns(
      pair,
      turns.map((t) => ({ ...t, completedAt: undefined })),
    ),
  ).toThrow();
});

const times = (value: number): number[] => Array.from({ length: shadowSamples }, () => value);
const four = (value: number): number[][] => Array.from({ length: 4 }, () => times(value));

it("distinguishes a noisy isolated process p95 from a sustained regression", () => {
  const base = four(100),
    head = four(100);
  head[0]!.fill(120, 0, Math.ceil(shadowSamples * 0.06));
  const result = compareDistributions(base, head);
  expect(result.status).toBe("passed");
  expect(result.pooled.headP95).toBe(100);
  expect(result.pooled.samples).toBe(shadowSamples * 4);
  expect(result.pooled.rate).toBeLessThan(1);
  expect(compareDistributions(base, four(105)).status).toBe("passed");
  expect(compareDistributions(base, four(105.1)).status).toBe("failed");
});

it("never passes a pooled p95 breach, inconsistent shifts or a severe stall", () => {
  const base = four(100);
  const mixed = four(100);
  mixed[0]!.fill(111, 0, Math.ceil(shadowSamples * 0.25));
  expect(compareDistributions(base, mixed).status).toBe("inconclusive");
  const stalled = four(100);
  stalled[3]![0] = 100 * shadowSamples;
  expect(compareDistributions(base, stalled).status).toBe("failed");
  const tail = four(100);
  for (const arr of tail) arr.fill(110, 0, Math.ceil(shadowSamples * 0.06));
  expect(compareDistributions(base, tail).status).toBe("failed");
  expect(() => compareDistributions(base, tail.slice(1))).toThrow();
});

it("blocks a repeated p95 shift even when it disappears from the pooled percentile", () => {
  const candidate = four(100);
  for (const trial of candidate.slice(0, 3)) {
    trial.fill(105.1, 0, Math.ceil(shadowSamples * 0.06));
  }
  const decision = compareDistributions(four(100), candidate);
  expect(decision.pooled.headP95).toBe(100);
  expect(decision.latency.upper).toBeGreaterThan(1.05);
  expect(decision.status).toBe("inconclusive");
});

it("keeps a noisy identical-code control visible even with an acceptable change", () => {
  const base = four(100);
  const control = compareDistributions(base, four(95.395));
  const candidate = four(102.776);
  expect(compareDistributions(base, candidate).status).toBe("passed");
  const diagnostic = compareDistributions(base, candidate, 250, {
    pooled: control.pooled,
    ratios: Array.from({ length: 4 }, () => ({ latency: 1, rate: 1 })),
  });
  expect(diagnostic.status).toBe("inconclusive");
});
