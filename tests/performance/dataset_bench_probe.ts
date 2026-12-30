import { AsyncLocalStorage } from "node:async_hooks";
import { getPrismaPool } from "../../src/infrastructure/database/prisma/client";
import { PrismaDatasetRepository } from "../../src/infrastructure/repositories/prisma_dataset.repository";
import { pagePhases, type PagePhases } from "./dataset_bench_phases";
import type { DatasetProbe } from "./dataset_bench_workload";

type Pool = Awaited<ReturnType<typeof getPrismaPool>>;
type Callback = Parameters<Pool["connect"]>[0];
type PoolClient = NonNullable<Parameters<Callback>[1]>;

interface GrantTime {
  client?: PoolClient;
  acquired: number;
  elapsed: number;
  overlap: boolean;
}

// pg can hand a queued checkout to its caller from another client's release.
// Capture ownership when connect is requested, then time only the delivered client.
function trackCheckouts(pool: Pool, scope: AsyncLocalStorage<GrantTime>): () => void {
  const original = pool.connect;
  const connect = original.bind(pool);
  function checkout(): Promise<PoolClient>;
  function checkout(callback: Callback): void;
  function checkout(callback?: Callback): Promise<PoolClient> | void {
    const check = scope.getStore();
    if (!check) return callback ? connect(callback) : connect();
    const acquired = (client: PoolClient): PoolClient => {
      if (check.client) check.overlap = true;
      check.client = client;
      check.acquired = performance.now();
      return client;
    };
    if (!callback) return connect().then(acquired);
    connect((error, client, done) => {
      if (client) acquired(client);
      callback(error, client, done);
    });
  }
  pool.connect = checkout;
  return () => {
    pool.connect = original;
    scope.disable();
  };
}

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
  const scope = new AsyncLocalStorage<GrantTime>();
  const restore = trackCheckouts(pool, scope);
  let start = NaN,
    agent = NaN;
  repo.resolve = async function (...args) {
    const from = performance.now();
    const check: GrantTime = { acquired: NaN, elapsed: 0, overlap: false };
    const release = (_error: unknown, client: PoolClient): void => {
      if (client !== check.client) return;
      check.elapsed += performance.now() - check.acquired;
      delete check.client;
    };
    pool.on("release", release);
    try {
      const result = await scope.run(check, () => resolve.apply(this, args));
      if (check.overlap || check.client || !(check.elapsed > 0))
        throw new Error("Invalid dataset grant checkout timeline");
      checks.push({ start: from, end: performance.now(), pg: check.elapsed });
      return result;
    } finally {
      pool.off("release", release);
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
      restore();
    },
  };
}
