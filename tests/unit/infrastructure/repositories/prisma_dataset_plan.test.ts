import { expect, it, vi } from "vitest";
import { PrismaDatasetRepository } from "../../../../src/infrastructure/repositories/prisma_dataset.repository";

const getPool = vi.hoisted(() => vi.fn());
vi.mock("../../../../src/infrastructure/database/prisma/client", () => ({
  getPrismaPool: getPool,
}));

const target = { agentId: "agent", datasetId: "vendas" };
const failure = (code: string): Error => Object.assign(new Error("Query failed"), { code });
const valid = {
  rows: [{ ...target, channel: "mcp", template: "vendas-v1", dialect: "sybase" }],
};

it.each(["42P05", "26000"])(
  "uses fresh unnamed checks on the affected pool after %s",
  async (code) => {
    const repo = new PrismaDatasetRepository();
    const query = vi
      .fn()
      .mockRejectedValueOnce(failure(code))
      .mockResolvedValueOnce(valid)
      .mockResolvedValue({ rows: [] });
    getPool.mockResolvedValue({ query });
    expect(await repo.resolve("first", target)).toEqual(valid.rows);
    await expect(repo.resolve("withdrawn", target)).rejects.toMatchObject({ statusCode: 401 });
    expect(query).toHaveBeenCalledTimes(3);
    const plan = query.mock.calls[0]![0] as { name: string; text: string; values: unknown[] };
    expect(plan.name).toBeTruthy();
    expect(plan.text).not.toContain("first");
    expect(plan.values).toContain("first");
    expect(query).toHaveBeenNthCalledWith(2, plan.text, plan.values);
    expect(query).toHaveBeenNthCalledWith(3, plan.text, ["withdrawn", ...plan.values.slice(1)]);
    const replacement = vi.fn().mockResolvedValue(valid);
    getPool.mockResolvedValue({ query: replacement });
    await repo.resolve("first", target);
    expect(replacement).toHaveBeenCalledWith(plan);
  },
);

it("does not reuse grants after a failed authorization read or retry arbitrary errors", async () => {
  const error = failure("42501");
  const query = vi.fn().mockResolvedValueOnce(valid).mockRejectedValue(error);
  getPool.mockResolvedValue({ query });
  const repo = new PrismaDatasetRepository();
  await repo.resolve("hash", target);
  await expect(repo.resolve("hash", target)).rejects.toBe(error);
  expect(query).toHaveBeenCalledTimes(2);
});
