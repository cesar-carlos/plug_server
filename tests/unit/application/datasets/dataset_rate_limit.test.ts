import { it, expect, vi } from "vitest";
import { DatasetRateLimit } from "../../../../src/application/datasets/dataset_rate_limit";
it("isolates agents, preserves the longer cooldown and never consumes a refused slot", () => {
  const gate = new DatasetRateLimit();
  const clock = vi.spyOn(Date, "now").mockReturnValue(200);
  try {
    const take = vi.fn();
    gate.pause("one", 60001);
    gate.pause("one", 20);
    gate.admit("two", take);
    clock.mockReturnValue(60200);
    expect(() => gate.admit("one", take)).toThrow(
      expect.objectContaining({ statusCode: 429, details: { retry_after_ms: 1 } }),
    );
    expect(take).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(60201);
    gate.admit("one", take);
    expect(take).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});
