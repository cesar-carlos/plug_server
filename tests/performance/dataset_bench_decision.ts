import { percentile } from "../../src/shared/utils/percentile";
import { measurementPairs, shadowWarmups, shadowSamples } from "./dataset_bench_schedule";
import { datasetProfiles } from "./dataset_bench_report";
import { readDatasetRound, type ShadowProfile } from "./dataset_bench_evidence";

const latencyLimit = 1.05;
const rateFloor = 0.85;
type Status = "passed" | "failed" | "inconclusive";

interface Measurements {
  p50: number;
  p95: number;
  p99: number;
  rate: number;
  firstHalf: number;
  lastHalf: number;
  initial: number;
  before: number;
  after: number;
  postgres: number;
  outbound: number;
  inbound: number;
  firstPage: number;
  continuation: number;
  gcPages: number;
}
interface Range {
  noise: number;
  lower: number;
  upper: number;
}
interface Result {
  panels?: (Result & { pooled: Distribution })[];
  latency: Range;
  rate: Range;
  stable: boolean;
  status: Status;
}
interface Observation extends Ratio {
  group: "control" | "change";
  base: Measurements;
  head: Measurements;
}
interface Assessment {
  status: Status;
  profiles: (Result & {
    dataset: string;
    pageSize: number;
    observations: Observation[];
    pooled: Distribution;
    control?: Distribution;
  })[];
}

interface Distribution extends Ratio {
  samples: number;
  baseP95: number;
  headP95: number;
  baseRate: number;
  headRate: number;
}

function sample(profile: ShadowProfile): Measurements {
  const times = profile.extractionMs;
  const rate = (profile.rows * 1000) / times.reduce((sum, x) => sum + x, 0);
  const pages = profile.pages.slice(shadowWarmups * 2);
  const phase = (key: keyof (typeof pages)[number]): number =>
    percentile(
      pages.map((p) => p[key]),
      95,
    );
  return {
    p95: percentile(times, 95),
    p50: percentile(times, 50),
    p99: percentile(times, 99),
    rate,
    firstHalf: percentile(times.slice(0, times.length / 2), 95),
    lastHalf: percentile(times.slice(times.length / 2), 95),
    initial: phase("initial"),
    before: phase("before"),
    after: phase("after"),
    postgres: phase("postgres"),
    outbound: phase("outbound"),
    inbound: phase("inbound"),
    firstPage: percentile(
      pages.filter((_, i) => i % 2 === 0).map((p) => p.page),
      95,
    ),
    continuation: percentile(
      pages.filter((_, i) => i % 2 === 1).map((p) => p.page),
      95,
    ),
    gcPages: profile.gcMs.slice(shadowWarmups * 2).filter((ms) => ms > 0).length,
  };
}
interface Ratio {
  latency: number;
  rate: number;
}

// The pooled distribution retains every observation, including stalls. The
// second signal is paired by process so a single noisy trial cannot decide p95.
function center(ratios: Ratio[], key: keyof Ratio): number {
  const sorted = ratios.map((r) => r[key]).sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function classifyProfile(
  control: Ratio[] | undefined,
  change: Ratio[],
  pooled?: Ratio,
  aa?: Ratio,
): Result {
  for (const group of [change, ...(control ? [control] : [])]) {
    if (
      (group.length !== 4 && group.length !== 8) ||
      group.length !== change.length ||
      group.some((r) => ![r.latency, r.rate].every((n) => Number.isFinite(n) && n > 0))
    )
      throw new Error("Invalid paired ratios");
  }
  const range = (key: keyof Ratio): Range => {
    const mid = center(change, key);
    const raw = pooled?.[key] ?? mid;
    const reference = control ? center(control, key) : 1;
    const calibration = aa?.[key] ?? reference;
    const noise = Math.max(reference, 1 / reference, calibration, 1 / calibration);
    return { noise, lower: Math.min(mid, raw) / noise, upper: Math.max(mid, raw) * noise };
  };
  const latency = range("latency"),
    rate = range("rate");
  const stable = latency.noise <= latencyLimit && 1 / rate.noise >= rateFloor;
  let status: Status = "inconclusive";
  if (stable) {
    if (
      latency.lower > latencyLimit ||
      rate.upper < rateFloor ||
      (pooled && pooled.rate < rateFloor)
    )
      status = "failed";
    else if (
      latency.upper <= latencyLimit &&
      rate.lower >= rateFloor &&
      change.every((c) => c.rate >= rateFloor)
    )
      status = "passed";
  }
  return { latency, rate, stable, status };
}

// Preserve the official comparison by multiplication even when division
// rounds an exact boundary outwards (or hides the first value beyond it).
function relative(head: number, base: number, limit: number): number {
  const boundary = base * limit;
  if (head === boundary) return limit;
  if (base === head * limit) return 1 / limit;
  const ratio = head / base;
  if (ratio !== limit) return ratio;
  return head > boundary ? limit * (1 + Number.EPSILON) : limit * (1 - Number.EPSILON);
}

function distribution(base: number[][], head: number[][], pageSize: number): Distribution {
  const stats = (sets: number[][]): { p95: number; rate: number } => {
    if (
      (sets.length !== 4 && sets.length !== 8) ||
      sets.length !== base.length ||
      sets.some(
        (values) =>
          values.length !== shadowSamples || values.some((v) => !Number.isFinite(v) || v <= 0),
      )
    )
      throw new Error("Missing or invalid paired samples");
    const values = sets.flat();
    const totals = sets.map((s) => s.reduce((sum, x) => sum + x, 0));
    const total =
      totals.slice(0, 4).reduce((s, t) => s + t, 0) + totals.slice(4).reduce((s, t) => s + t, 0);
    const rate = (values.length * 2 * pageSize * 1000) / total;
    if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid extraction rate");
    return { p95: percentile(values, 95), rate };
  };
  const a = stats(base),
    b = stats(head);
  return {
    samples: shadowSamples * base.length,
    baseP95: a.p95,
    headP95: b.p95,
    baseRate: a.rate,
    headRate: b.rate,
    latency: relative(b.p95, a.p95, latencyLimit),
    rate: relative(b.rate, a.rate, rateFloor),
  };
}
export function compareDistributions(
  base: number[][],
  head: number[][],
  pageSize = 250,
  calibration?: { ratios: Ratio[]; pooled: Distribution },
): { pooled: Distribution } & Result {
  const pooled = distribution(base, head, pageSize);
  const ratios = base.map((times, i) => {
    const target = head[i]!;
    const speed = (v: number[]): number =>
      (v.length * 2 * pageSize * 1000) / v.reduce((s, n) => s + n, 0);
    return {
      latency: relative(percentile(target, 95), percentile(times, 95), latencyLimit),
      rate: relative(speed(target), speed(times), rateFloor),
    };
  });
  const result = classifyProfile(calibration?.ratios, ratios, pooled, calibration?.pooled);
  if (base.length === 4) return { pooled, ...result };
  // Each half must independently meet the official limits. A faster half
  // cannot compensate for a real regression in the other half.
  const panels = [0, 4].map((start) => {
    const subset = distribution(
      base.slice(start, start + 4),
      head.slice(start, start + 4),
      pageSize,
    );
    return {
      pooled: subset,
      ...classifyProfile(undefined, ratios.slice(start, start + 4), subset),
    };
  });
  if (result.status === "passed" && panels.some((p) => p.status !== "passed"))
    result.status = "inconclusive";
  return { pooled, ...result, panels };
}

export function assessDatasetRound(
  input: unknown,
  seen = new Set<string>(),
  official = false,
): Assessment {
  const pairs = readDatasetRound(input, seen, official);
  const schedule = measurementPairs(official);
  const profiles = datasetProfiles.map(({ dataset, pageSize }, index) => {
    const observations = pairs.map((p, i) => {
      const position = schedule[i]!.order.indexOf(index);
      const base = sample(p.base.profiles[position]!);
      const head = sample(p.head.profiles[position]!);
      return {
        group: schedule[i]!.group,
        base,
        head,
        latency: relative(head.p95, base.p95, latencyLimit),
        rate: relative(head.rate, base.rate, rateFloor),
      };
    });
    const collect = (group: "change" | "control", side: "base" | "head"): number[][] =>
      pairs.flatMap((p, i) =>
        schedule[i]!.group === group
          ? [p[side].profiles[schedule[i]!.order.indexOf(index)]!.extractionMs]
          : [],
      );
    const control = official
      ? undefined
      : distribution(collect("control", "base"), collect("control", "head"), pageSize);
    const ranges = compareDistributions(
      collect("change", "base"),
      collect("change", "head"),
      pageSize,
      control
        ? { ratios: observations.filter((o) => o.group === "control"), pooled: control }
        : undefined,
    );
    return { dataset, pageSize, observations, ...(control ? { control } : {}), ...ranges };
  });
  const status: Status = profiles.some((p) => p.status === "failed")
    ? "failed"
    : profiles.every((p) => p.status === "passed")
      ? "passed"
      : "inconclusive";
  return { status, profiles };
}

export async function confirmDatasetRound(run: () => Promise<Status>): Promise<Status> {
  const first = await run();
  if (first !== "inconclusive") return first;
  return (await run()) === "failed" ? "failed" : "inconclusive";
}
