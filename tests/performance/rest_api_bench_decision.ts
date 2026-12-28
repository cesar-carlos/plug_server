import type { RestApiBenchReport } from "./rest_api_bench_harness";
import { restApiBenchComparisonErrors } from "./rest_api_bench_reports";

export interface RestRound {
  readonly base: RestApiBenchReport;
  readonly head: RestApiBenchReport;
}
interface Diagnostic {
  readonly name: string;
  readonly pairedRatios: number[];
  readonly pairedMedian: number;
  readonly trialRatios: number[];
  readonly overLimit: boolean;
  readonly unstable: boolean;
}
interface Assessment {
  readonly status: "passed" | "failed" | "inconclusive";
  readonly errors: string[];
  readonly diagnostics: Diagnostic[];
}
interface Verdict {
  readonly status: Assessment["status"];
  readonly rounds: Assessment[];
}

export function assessRound({ base, head }: RestRound): Assessment {
  const errors = restApiBenchComparisonErrors(head, base);
  const diagnostics: Diagnostic[] = [];
  const fail = (): Assessment => ({ status: "failed", errors, diagnostics });
  if (
    base.config.comparisonTrials !== 4 ||
    head.config.comparisonTrials !== 4 ||
    head.config.repeats !== 9
  ) {
    errors.push("Expected four trials of nine repetitions");
    return fail();
  }
  // Only a p95 signal may need confirmation. All other violations are final.
  if (errors.some((error) => !head.scenarios.some((s) => error.startsWith(s.name + ": p95 "))))
    return fail();
  for (const [i, h] of head.scenarios.entries()) {
    const b = base.scenarios[i]!;
    if (h.name === "refresh_saturated") continue;
    const trialRatios = h.repetitions!.map((t, j) => t.p95Ms / b.repetitions![j]!.p95Ms);
    const pairedRatios = h.repetitions!.flatMap((t, j) =>
      t.repetitions!.map((r, k) => r.p95Ms / b.repetitions![j]!.repetitions![k]!.p95Ms),
    );
    if (![...trialRatios, ...pairedRatios].every((v) => Number.isFinite(v) && v > 0)) {
      errors.push(h.name + ": invalid p95 ratio");
      return fail();
    }
    const logs = pairedRatios.map((v) => Math.log(v)).sort((a, b) => a - b);
    const pairedMedian = Math.exp((logs[17]! + logs[18]!) / 2);
    const overLimit = h.p95Ms > b.p95Ms * 1.05;
    // The 36 observations are clustered, not independent votes. Require
    // agreement from at least three of the four process pairs.
    const support = trialRatios.filter((r) => r > 1.05 === overLimit).length;
    const unstable = support < 3 || pairedMedian > 1.05 !== overLimit;
    diagnostics.push({
      name: h.name,
      trialRatios,
      pairedRatios,
      pairedMedian,
      overLimit,
      unstable,
    });
  }
  if (diagnostics.some((d) => d.overLimit && !d.unstable)) return fail();
  return {
    status: diagnostics.some((d) => d.unstable) ? "inconclusive" : "passed",
    errors,
    diagnostics,
  };
}

// A second pass can corroborate a noisy measurement, never erase a breach.
// The caller persists each attempt before this function requests another.
export async function runWithConfirmation(
  run: (attempt: 1 | 2) => Promise<RestRound>,
  beforeConfirmation?: (first: Assessment) => void,
): Promise<Verdict> {
  const first = await run(1);
  const initial = assessRound(first);
  const rounds = [initial];
  if (initial.status !== "inconclusive") return { status: initial.status, rounds };
  beforeConfirmation?.(initial);
  const second = await run(2);
  const confirmation = assessRound(second);
  rounds.push(confirmation);
  for (const label of ["base", "head"] as const) {
    const a = first[label],
      b = second[label];
    if (
      a.configFingerprint !== b.configFingerprint ||
      a.harnessVersion !== b.harnessVersion ||
      a.nodeVersion !== b.nodeVersion ||
      a.platform !== b.platform ||
      JSON.stringify(a.versions) !== JSON.stringify(b.versions) ||
      a.scenarios.some(
        (s, i) =>
          s.responseDigest !== b.scenarios[i]?.responseDigest || s.name !== b.scenarios[i]?.name,
      )
    ) {
      rounds[1] = {
        ...confirmation,
        status: "failed",
        errors: [...confirmation.errors, "Confirmation changed inputs or responses: " + label],
      };
      return { status: "failed", rounds };
    }
  }
  if (confirmation.status === "failed") return { status: "failed", rounds };
  return {
    status:
      initial.errors.length || confirmation.status === "inconclusive" ? "inconclusive" : "passed",
    rounds,
  };
}
