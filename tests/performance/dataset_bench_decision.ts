import { percentile } from "../../src/shared/utils/percentile";
import { datasetSchedule, shadowWarmups } from "./dataset_bench_schedule";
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
  profiles: (Result & { dataset: string; pageSize: number; observations: Observation[] })[];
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

// Empirical range, not a confidence interval. Identical-source noise can only
// widen the observed range. Never average away a violation in another process.
export function classifyProfile(control: Ratio[], change: Ratio[]): Result {
  if (
    [control, change].some(
      (group) =>
        group.length !== 4 ||
        group.some((r) => ![r.latency, r.rate].every((x) => Number.isFinite(x) && x > 0)),
    )
  )
    throw new Error("Invalid paired ratios");
  const range = (key: keyof Ratio): Range => {
    const noise = Math.max(...control.flatMap((r) => [r[key], 1 / r[key]]));
    const values = change.map((r) => r[key]);
    return { noise, lower: Math.min(...values) / noise, upper: Math.max(...values) * noise };
  };
  const latency = range("latency");
  const rate = range("rate");
  const stable = latency.noise <= latencyLimit && 1 / rate.noise >= rateFloor;
  let status: Status = "inconclusive";
  if (stable) {
    if (latency.lower > latencyLimit || rate.upper < rateFloor) status = "failed";
    else if (latency.upper <= latencyLimit && rate.lower >= rateFloor) status = "passed";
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

export function assessDatasetRound(input: unknown, seen = new Set<string>()): Assessment {
  const pairs = readDatasetRound(input, seen);
  const schedule = datasetSchedule();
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
    const ranges = classifyProfile(
      observations.filter((o) => o.group === "control"),
      observations.filter((o) => o.group === "change"),
    );
    return { dataset, pageSize, observations, ...ranges };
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
