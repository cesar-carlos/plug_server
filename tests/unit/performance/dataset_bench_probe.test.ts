import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { PrismaDatasetRepository } from "../../../src/infrastructure/repositories/prisma_dataset.repository";
import { observeGrants } from "../../performance/dataset_bench_probe";

const getPool = vi.hoisted(() => vi.fn());
vi.mock("../../../src/infrastructure/database/prisma/client", () => ({ getPrismaPool: getPool }));
vi.mock("../../../src/infrastructure/repositories/prisma_dataset.repository", () => ({
  PrismaDatasetRepository: { prototype: { resolve: vi.fn() } },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("should measure only the grant checkout when another pool client overlaps it", async () => {
  const repo = PrismaDatasetRepository.prototype;
  const original = repo.resolve;
  const pool = new EventEmitter();
  type Callback = (error: undefined, client: object, done: () => void) => void;
  const pending: Callback[] = [];
  const connect = (cb: Callback): void => {
    pending.push(cb);
  };
  const driver = Object.assign(pool, { connect });
  getPool.mockResolvedValue(driver);
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const grant = {},
    unrelated = {};
  const checkout = (client: object): void => {
    driver.emit("acquire", client);
    pending.shift()!(undefined, client, () => driver.emit("release", undefined, client));
  };
  const release: (() => void)[] = [];
  repo.resolve = () =>
    new Promise((finish) => {
      driver.connect((_, _client, done) => {
        release.push(() => {
          done();
          finish([]);
        });
      });
    });
  const probe = await observeGrants();
  try {
    probe.start(now);
    for (let i = 0; i < 3; i++) {
      now++;
      const check = repo.resolve("fixture");
      driver.connect((_, _client, done) => release.push(done));
      // The pool may grant a queued checkout in an unrelated async context.
      now++;
      checkout(grant);
      now++;
      checkout(unrelated);
      now++;
      release.pop()!();
      now++;
      release.pop()!();
      await check;
      if (i === 1) probe.agent();
    }
    probe.page(++now);
    expect(probe.pages[0]!.postgres).toBe(9);
  } finally {
    probe.close();
    repo.resolve = original;
  }
  expect(driver.connect).toBe(connect);
  expect(driver.listenerCount("acquire")).toBe(0);
  expect(driver.listenerCount("release")).toBe(0);
});

it.each(["overlap", "missing release", "no checkout"])(
  "should reject an invalid grant timeline and restore the pool after %s",
  async (fault) => {
    const repo = PrismaDatasetRepository.prototype;
    const original = repo.resolve;
    const driver = Object.assign(new EventEmitter(), {
      connect: async (): Promise<object> => ({}),
    });
    const connect = driver.connect;
    getPool.mockResolvedValue(driver);
    repo.resolve = async () => {
      if (fault === "no checkout") return [];
      const first = await driver.connect();
      if (fault === "overlap") {
        const second = await driver.connect();
        driver.emit("release", undefined, first);
        driver.emit("release", undefined, second);
      }
      return [];
    };
    const probe = await observeGrants();
    try {
      await expect(repo.resolve("fixture")).rejects.toThrow(/checkout timeline/);
      expect(driver.listenerCount("release")).toBe(0);
    } finally {
      probe.close();
      repo.resolve = original;
    }
    expect(driver.connect).toBe(connect);
  },
);
