import { getPrismaPool } from "../../src/infrastructure/database/prisma/client";
import { PrismaDatasetRepository } from "../../src/infrastructure/repositories/prisma_dataset.repository";
import { pagePhases, type PagePhases } from "./dataset_bench_phases";
import type { DatasetProbe } from "./dataset_bench_workload";

// One serial extraction in an isolated Vitest worker. Never retain query arguments or results.
export async function observeGrants(): Promise<
  DatasetProbe & { pages: PagePhases[]; windows: [number, number][]; close(): void }
> {
  const pool = await getPrismaPool();
  const repo = PrismaDatasetRepository.prototype;
  const resolve = repo.resolve;
  const pages: PagePhases[] = [];
  const windows: [number, number][] = [];
  const checks: { start: number; end: number; pg: number }[] = [];
  let start = NaN,
    agent = NaN,
    acquired = NaN,
    pg = 0;
  const acquire = (): void => {
    if (!Number.isNaN(acquired)) throw new Error("Overlapping pool usage");
    acquired = performance.now();
  };
  const release = (): void => {
    pg += performance.now() - acquired;
    acquired = NaN;
  };
  repo.resolve = async function (...args) {
    const from = performance.now();
    acquired = NaN;
    pg = 0;
    pool.on("acquire", acquire);
    pool.on("release", release);
    try {
      return await resolve.apply(this, args);
    } finally {
      pool.off("acquire", acquire);
      pool.off("release", release);
      checks.push({ start: from, end: performance.now(), pg });
    }
  };
  return {
    pages,
    windows,
    start(at) {
      start = at;
    },
    agent() {
      agent = performance.now();
    },
    page(at) {
      pages.push(pagePhases(start, at, checks, agent));
      windows.push([start, at]);
      start = at;
      agent = NaN;
      checks.length = 0;
    },
    close() {
      repo.resolve = resolve;
    },
  };
}
