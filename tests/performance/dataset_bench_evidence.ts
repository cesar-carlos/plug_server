import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { datasetProfiles } from "./dataset_bench_report";
import { pageSchema } from "./dataset_bench_phases";
import {
  measurementPairs,
  preparationSamples,
  shadowSamples,
  shadowWarmups,
} from "./dataset_bench_schedule";

// Worker output can contain credentials. Only retain a known file, line and column.
export function datasetFailureLocation(stderr: string): string | undefined {
  const frame =
    /tests\/performance\/(dataset(?:s_shadow\.bench|_bench_(?:workload|probe|phases|schedule))\.ts:\d{1,5}:\d{1,5})\b/;
  return frame.exec(stripVTControlCharacters(stderr).replaceAll("\\", "/"))?.[1];
}

const pageCount = 2 * (shadowWarmups + shadowSamples);
const workload = {
  dataset: z.string(),
  pageSize: z.number().int().positive(),
  grants: z.number().int().positive(),
  rows: z.number().int().positive(),
};
const durations = z.array(z.number().positive().finite());
const preparation = z
  .array(
    z.strictObject({
      ...workload,
      dispatches: z.literal(preparationSamples * 2),
      extractionMs: durations.length(preparationSamples),
    }),
  )
  .length(datasetProfiles.length)
  .refine((results) =>
    datasetProfiles.every((expected, i) => {
      const p = results[i];
      return (
        p?.dataset === expected.dataset &&
        p.pageSize === expected.pageSize &&
        p.grants === expected.grants &&
        p.rows === p.pageSize * p.dispatches
      );
    }),
  );
const profileSchema = z
  .strictObject({
    ...workload,
    dispatches: z.literal(shadowSamples * 2),
    extractionMs: durations.length(shadowSamples),
    pages: z.array(pageSchema).length(pageCount),
    gcMs: z.array(z.number().finite().nonnegative()).length(pageCount),
  })
  .superRefine((p, ctx) => {
    if (p.rows !== p.pageSize * p.dispatches)
      ctx.addIssue({ code: "custom", message: "Missing rows" });
    for (const [i, ms] of p.extractionMs.entries()) {
      const offset = 2 * (shadowWarmups + i);
      const sum = (p.pages[offset]?.page ?? 0) + (p.pages[offset + 1]?.page ?? 0);
      if (Math.abs(ms - sum) > 1e-7)
        ctx.addIssue({ code: "custom", message: "Page and extraction times disagree" });
    }
    if (p.gcMs.some((ms, i) => ms > (p.pages[i]?.page ?? 0) + 1e-7))
      ctx.addIssue({ code: "custom", message: "Invalid GC overlap" });
  });
const trial = z.strictObject({
  run: z.uuid(),
  affinity: process.platform === "linux" ? z.string().regex(/^\d+$/) : z.literal("unbound"),
  node: z.literal(process.version),
  platform: z.literal(process.platform),
  arch: z.literal(process.arch),
  warmups: z.literal(shadowWarmups),
  samples: z.literal(shadowSamples),
  preparation: preparation.optional(),
  profiles: z.array(profileSchema).length(datasetProfiles.length),
});
const pair = z.strictObject({ base: trial, head: trial });
export type ShadowPair = z.infer<typeof pair>;
export type ShadowProfile = z.infer<typeof profileSchema>;

export function readDatasetRound(
  input: unknown,
  seen: Set<string>,
  official = false,
): ShadowPair[] {
  const schedule = measurementPairs(official);
  const pairs = z.array(pair).length(schedule.length).parse(input);
  for (const [i, p] of pairs.entries())
    for (const report of [p.base, p.head]) {
      const prepared = report.preparation !== undefined;
      if (official ? prepared : !prepared)
        throw new Error("Unexpected dataset preparation for benchmark mode");
      if (seen.has(report.run)) throw new Error("Reused trial");
      if (report.affinity !== pairs[0]!.base.affinity)
        throw new Error("Workers ran on different CPUs");
      seen.add(report.run);
      for (const [j, profile] of report.profiles.entries()) {
        const expected = datasetProfiles[schedule[i]!.order[j]!]!;
        if (
          profile.dataset !== expected.dataset ||
          profile.pageSize !== expected.pageSize ||
          profile.grants !== expected.grants
        )
          throw new Error("Wrong profile or order");
      }
    }
  return pairs;
}
