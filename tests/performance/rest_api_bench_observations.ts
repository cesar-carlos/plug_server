import { PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";
import { percentile } from "../../src/shared/utils/percentile";
import { isRecord } from "../../src/shared/utils/rpc_types";
import type { RestApiBenchReport } from "./rest_api_bench_harness";

interface BlockObservation {
  readonly firstP95Ms: number;
  readonly lastP95Ms: number;
  readonly gcCount: number;
  readonly gcMs: number;
}
export interface WarmupObservation {
  readonly name: string;
  readonly requests: number;
  readonly elapsedMs: number;
  readonly p95Ms: number;
}

export function validateWarmup(name: string, status: number, response: unknown): void {
  const list = Array.isArray(response) ? response : [response];
  if (!list.length || list.some((entry: unknown) => !isRecord(entry) || entry.status !== status))
    throw new Error(name + ": unexpected warmup response");
}

export function observeBlock(
  samples: readonly number[],
  entries: readonly Pick<PerformanceEntry, "startTime" | "duration">[],
  started: number,
  elapsed: number,
): BlockObservation {
  const timed = entries.filter((e) => e.startTime >= started && e.startTime < started + elapsed);
  return {
    firstP95Ms: percentile(samples.slice(0, 64), 95),
    lastP95Ms: percentile(samples.slice(-64), 95),
    gcCount: timed.length,
    gcMs: timed.reduce((n, e) => n + e.duration, 0),
  };
}

export class RestGcMonitor {
  private entries: PerformanceEntry[] = [];
  private readonly observer = new PerformanceObserver((list) =>
    this.entries.push(...list.getEntries()),
  );
  constructor() {
    this.observer.observe({ entryTypes: ["gc"] });
  }
  finish(samples: readonly number[], started: number, elapsed: number): BlockObservation {
    const entries = this.entries;
    this.entries = [];
    entries.push(...this.observer.takeRecords());
    return observeBlock(samples, entries, started, elapsed);
  }
  close(): void {
    this.observer.disconnect();
    this.entries = [];
  }
}

interface TailSignal {
  readonly name: string;
  readonly p99Ratio: number | null;
  readonly warning: boolean;
}
export function tailSignals(base: RestApiBenchReport, head: RestApiBenchReport): TailSignal[] {
  return base.scenarios.map((b, i) => {
    const h = head.scenarios[i]!;
    const p99Ratio = b.p99Ms > 0 ? h.p99Ms / b.p99Ms : null;
    return { name: b.name, p99Ratio, warning: h.p99Ms > b.p99Ms * 1.05 };
  });
}
