import { expect, it } from "vitest";
import {
  datasetBlocks,
  datasetSchedule,
  datasetStages,
  preparationSamples,
  verifyTurns,
  shadowSamples,
  shadowWarmups,
} from "../../performance/dataset_bench_schedule";
import { compareDistributions } from "../../performance/dataset_bench_decision";
import { datasetProfiles } from "../../performance/dataset_bench_report";
import { datasetFailureLocation } from "../../performance/dataset_bench_evidence";

const stock = datasetProfiles.findIndex((p) => p.dataset === "estoque" && p.pageSize === 1000);

it("retains only a known benchmark source location from a failed worker", () => {
  expect(datasetFailureLocation("unrelated file.ts:10:2\nprivate text")).toBeUndefined();
  expect(
    datasetFailureLocation(
      "private text\n ❯ measure /local/tests/performance/dataset_bench_workload.ts:\x1b[33m302:26\x1b[0m private text",
    ),
  ).toBe("dataset_bench_workload.ts:302:26");
});

it("keeps gate, preparation, warmup and all other diagnostic block boundaries fixed", () => {
  const fixed = (size: number, total: number): number[] =>
    Array.from({ length: total / size + 1 }, (_, i) => i * size);
  for (const i of datasetProfiles.keys()) {
    expect([...datasetBlocks(i, "gate").keys()]).toEqual(fixed(16, 352));
    expect([...datasetBlocks(i, "gate", "prime").keys()]).toEqual(fixed(16, 80));
    expect([...datasetBlocks(i, "diagnostic", "prime").keys()]).toEqual(fixed(4, 80));
    const offsets = [...datasetBlocks(i, "diagnostic").keys()];
    const end = i === stock ? 64 : 352;
    expect(offsets.filter((n) => n <= end)).toEqual(fixed(4, end));
  }
});

it("should not align every handoff with the same four-extraction GC phase in Estoque/1000", () => {
  const starts = [...datasetBlocks(stock, "diagnostic").keys()]
    .filter((i) => i >= shadowWarmups)
    .map((i) => i - shadowWarmups);
  expect(starts[0]).toBe(0);
  expect(starts.at(-1)).toBe(288);
  expect(starts).toHaveLength(73);
  for (const side of [0, 1]) {
    const handoffs = [0, 0, 0, 0];
    const counts = [0, 0, 0, 0];
    for (const [i, offset] of starts.slice(0, -1).entries()) {
      if (i % 2 !== side) continue;
      const end = starts[i + 1]!;
      expect(end - offset).toBeGreaterThanOrEqual(3);
      expect(end - offset).toBeLessThanOrEqual(5);
      handoffs[offset % 4]!++;
      for (let j = offset; j < end; j++) counts[j % 4]!++;
    }
    expect(handoffs).toEqual([9, 9, 9, 9]);
    expect(counts).toEqual([36, 36, 36, 36]);
  }
});

it("separates different GC phases from a sustained p95 regression in Estoque/1000", () => {
  const starts = [...datasetBlocks(stock, "diagnostic").keys()].filter(
    (i) => i >= shadowWarmups && i < shadowWarmups + shadowSamples,
  );
  // Simulate one pause every four extractions plus the cost of resuming second.
  const panel = (side: number, delay = 1): number[][] =>
    [0, 1, 1, 0].map((parity) => {
      const resumed = new Set(starts.filter((_, i) => i % 2 === (parity + side) % 2));
      return Array.from({ length: shadowSamples }, (_, i) => {
        const gc = i % 4 === side ? 20 : 0;
        return (100 + gc + (resumed.has(shadowWarmups + i) ? 10 : 0)) * delay;
      });
    });
  const reference = panel(1);
  const result = compareDistributions(reference, panel(0), 1000);
  expect(result.pooled).toMatchObject({ baseP95: 120, headP95: 120, samples: 1152 });
  expect(result.status).toBe("passed");
  expect(compareDistributions(reference, panel(0, 1.051), 1000).status).toBe("failed");
});

it("should prepare the same four fixtures before Estoque/250 in every gate rotation", () => {
  const prime = Array.from({ length: 24 }, (_, i) => "prime:" + i);
  for (const pair of datasetSchedule().filter((p) => p.group === "change")) {
    const original = pair.order.flatMap((index) =>
      Array.from({ length: 23 }, (_, i) => "profile:" + (index * 23 + i)),
    );
    expect(datasetStages(pair.order, "gate")).toEqual([...prime, ...original]);
  }
});

it("should prime all four workloads before timing even when Estoque/250 opens the pair", () => {
  const pair = datasetSchedule().find((p) => p.order[0] === 1)!;
  const stages = datasetStages(pair.order, "diagnostic");
  const firstProfile = stages.findIndex((stage) => stage.startsWith("profile:"));
  // Four agents, each with 80 two-page extractions in blocks of four and a barrier.
  expect(firstProfile).toBe(4 * (80 / 4 + 1));
  expect((preparationSamples + shadowWarmups + shadowSamples) * 2).toBeLessThanOrEqual(960);
  const preparation = stages.slice(0, firstProfile);
  for (const p of datasetSchedule()) {
    expect(datasetStages(p.order, "diagnostic").slice(0, firstProfile)).toEqual(preparation);
  }
  const turns = stages.flatMap((stage, i) =>
    (Boolean(i % 2) === pair.reverse ? ["base", "head"] : ["head", "base"]).map((label) => ({
      label,
      stage,
      completedAt: "done",
    })),
  );
  expect(() => verifyTurns(pair, turns, "diagnostic")).not.toThrow();
  expect(() => verifyTurns(pair, turns.slice(firstProfile * 2), "diagnostic")).toThrow();
  const start = datasetBlocks(stock, "diagnostic").get(shadowWarmups)!;
  const next = turns.findIndex((t) => t.stage === start) + 2;
  const oldBoundary = "profile:" + (Number(start.split(":")[1]) + 4);
  turns[next]!.stage = turns[next + 1]!.stage = oldBoundary;
  expect(() => verifyTurns(pair, turns, "diagnostic")).toThrow();
});

it("shortens the diagnostic alternating window while preserving every extraction and the gate", () => {
  const pair = datasetSchedule()[0]!;
  const steps = datasetStages(pair.order, "diagnostic");
  expect(steps.filter((s) => s.startsWith("profile:"))).toHaveLength(
    4 * ((shadowSamples + shadowWarmups) / 4 + 1),
  );
  expect(new Set(steps).size).toBe(steps.length);
  const gate = datasetStages(pair.order);
  const gateTurns = gate.flatMap((stage, i) =>
    (i % 2 ? ["head", "base"] : ["base", "head"]).map((label) => ({
      label,
      stage,
      completedAt: "done",
    })),
  );
  expect(() => verifyTurns(pair, gateTurns, "diagnostic")).toThrow();
  expect(() =>
    verifyTurns(
      pair,
      gateTurns.filter((t) => !t.stage.startsWith("prime:")),
    ),
  ).toThrow();
});

it("should separate PostgreSQL from the measurement CPU, preferring a different core", async () => {
  const { chooseDatabaseCpu } = await import("../../performance/dataset_bench_cpu");
  expect(chooseDatabaseCpu("0-3", "0-1")).toBe("2");
  expect(chooseDatabaseCpu("2,6-7", "2,6")).toBe("7");
  expect(chooseDatabaseCpu("0-1", "0-1")).toBe("1");
  expect(() => chooseDatabaseCpu("0", "0")).toThrow();
  expect(() => chooseDatabaseCpu("0-3", "1,3")).toThrow();
  expect(() => chooseDatabaseCpu("0-3", "0,x")).toThrow();
});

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

it("requires both predeclared panels and never hides a failing half behind a faster half", () => {
  const schedule = datasetSchedule();
  expect(schedule).toHaveLength(16);
  for (const [i, pair] of schedule.slice(0, 8).entries())
    expect(schedule[15 - i]).toEqual({ ...pair, reverse: !pair.reverse });
  const base = [...four(100), ...four(100)];
  const head = [...four(100), ...four(100)];
  for (const trial of head.slice(0, 4)) trial.fill(106, 0, 18);
  const result = compareDistributions(base, head);
  expect(result.pooled.headP95).toBe(100);
  expect(result.status).not.toBe("passed");
  expect(compareDistributions(base, head.reverse()).status).not.toBe("passed");
  expect(() => compareDistributions(base, head.slice(1))).toThrow();
});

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
