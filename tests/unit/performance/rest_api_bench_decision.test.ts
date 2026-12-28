import { expect, it, vi } from "vitest";
import { report } from "./rest_report_fixture";
import { aggregateRestApiBenchReports as aggregate } from "../../performance/rest_api_bench_reports";
import {
  assessRound,
  runWithConfirmation,
  type RestRound,
} from "../../performance/rest_api_bench_decision";
const make = (values: number[]): RestRound => ({
  base: aggregate(values.map(() => report())),
  head: aggregate(values.map((value) => report(value))),
});
const fast = (): RestRound => make([10, 10, 10, 10]);
const noisy = (): RestRound => make([9, 10, 12, 13]);
it("passes the exact 5% boundary and fails a consistent +5.1% without retry", async () => {
  for (const [value, status] of [
    [10.5, "passed"],
    [10.51, "failed"],
  ] as const) {
    const run = vi.fn(async () => make([value, value, value, value]));
    expect((await runWithConfirmation(run)).status).toBe(status);
    expect(run).toHaveBeenCalledTimes(1);
  }
});
it("retains the original breach when a single confirmation passes", async () => {
  const run = vi.fn(async (n) => (n === 1 ? noisy() : fast()));
  const verdict = await runWithConfirmation(run);
  expect(verdict.status).toBe("inconclusive");
  expect(verdict.rounds).toHaveLength(2);
  expect(verdict.rounds[0]!.errors.join(" ")).toContain("p95");
  expect(verdict.rounds[0]!.diagnostics[0]!.pairedRatios).toHaveLength(36);
  expect(run).toHaveBeenCalledTimes(2);
});
it("never retries a hard failure or invalid evidence", async () => {
  for (const key of ["throughputPerSec", "p95Ms", "responseDigest"] as const) {
    const trial = noisy();
    Object.assign(trial.head.scenarios[0]!, { [key]: key === "responseDigest" ? "bad" : 1 });
    const run = vi.fn(async () => trial);
    expect((await runWithConfirmation(run)).status).toBe("failed");
    expect(run).toHaveBeenCalledTimes(1);
  }
});
it("blocks unresolved noise and never asks for a third pass", async () => {
  const run = vi.fn(async () => noisy());
  expect((await runWithConfirmation(run)).status).toBe("inconclusive");
  expect(run).toHaveBeenCalledTimes(2);
});
it("requires four complete paired trials", () => {
  expect(assessRound({ base: report(), head: report() }).status).toBe("failed");
});
it("never uses a fast confirmation with a different configuration", async () => {
  const verdict = await runWithConfirmation(async (attempt) => {
    const round = attempt === 1 ? noisy() : fast();
    if (attempt === 2) round.base.versions.prisma = "changed";
    return round;
  });
  expect(verdict.status).toBe("failed");
  expect(verdict.rounds[1]!.errors.join(" ")).toContain("Confirmation changed");
});
it("only accepts noisy under-limit measurements when a stable pass confirms them", async () => {
  const uncertain = (): RestRound => make([8, 9, 11, 12]);
  const verdict = await runWithConfirmation(async (attempt) =>
    attempt === 1 ? uncertain() : fast(),
  );
  expect(verdict.status).toBe("passed");
  expect(verdict.rounds.map((r) => r.status)).toEqual(["inconclusive", "passed"]);
});
it("never ignores a confirmed breach or a crashed confirmation", async () => {
  const saved = vi.fn();
  const verdict = await runWithConfirmation(async (attempt) =>
    attempt === 1 ? noisy() : make([11, 11, 11, 11]),
  );
  expect(verdict.status).toBe("failed");
  await expect(
    runWithConfirmation(async (attempt) => {
      if (attempt === 2) {
        expect(saved).toHaveBeenCalledWith(expect.objectContaining({ status: "inconclusive" }));
        throw new Error("worker failed");
      }
      return noisy();
    }, saved),
  ).rejects.toThrow("worker failed");
});
it("blocks an aggregate breach even with a fast paired median", async () => {
  const trial = {
    base: aggregate([1, 2, 4, 5].map((v) => report(v))),
    head: aggregate([1, 3, 4, 5].map((v) => report(v))),
  };
  const result = assessRound(trial);
  expect(result.status).toBe("inconclusive");
  expect(result.diagnostics[0]!.pairedMedian).toBe(1);
  expect(result.diagnostics[0]!.overLimit).toBe(true);
});
