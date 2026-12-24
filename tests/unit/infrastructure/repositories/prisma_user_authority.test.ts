import { describe, expect, it, vi } from "vitest";

import { PrismaUserRepository } from "../../../../src/infrastructure/repositories/prisma_user.repository";

const getPool = vi.hoisted(() => vi.fn());
vi.mock("../../../../src/infrastructure/database/prisma/client", () => ({
  getPrismaPool: getPool,
}));

const failure = (code: string): Error => Object.assign(new Error("Database error"), { code });

describe("PostgreSQL authority reads", () => {
  it.each(["26000", "42P05"])(
    "should retry a lost or conflicting plan (%s) only on the affected pool",
    async (code) => {
      const users = new PrismaUserRepository();
      const query = vi.fn().mockRejectedValueOnce(failure(code)).mockResolvedValue({ rows: [] });
      getPool.mockResolvedValue({ query });
      expect(await users.findActiveSnapshotById("first")).toBeNull();
      expect(await users.findActiveSnapshotById("second")).toBeNull();
      expect(query).toHaveBeenCalledTimes(3);
      const plan = query.mock.calls[0]![0] as { name: string; text: string; values: string[] };
      expect(plan.name).toBeTruthy();
      expect(plan.values).toEqual(["first"]);
      expect(query).toHaveBeenNthCalledWith(2, plan.text, ["first"]);
      expect(query).toHaveBeenNthCalledWith(3, plan.text, ["second"]);

      const replacement = vi.fn().mockResolvedValue({ rows: [] });
      getPool.mockResolvedValue({ query: replacement });
      await users.findActiveSnapshotById("first");
      expect(replacement).toHaveBeenCalledWith(plan);
    },
  );

  it.each([false, true])(
    "should propagate a failed read even after success (plan lost: %s)",
    async (lost) => {
      const users = new PrismaUserRepository();
      const denied = failure("42501");
      const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: "first", status: "active" }] });
      if (lost) query.mockRejectedValueOnce(failure("26000"));
      query.mockRejectedValueOnce(denied);
      getPool.mockResolvedValue({ query });
      expect(await users.findActiveSnapshotById("first")).toMatchObject({ status: "active" });
      await expect(users.findActiveSnapshotById("first")).rejects.toBe(denied);
      expect(query).toHaveBeenCalledTimes(lost ? 3 : 2);
    },
  );
});
