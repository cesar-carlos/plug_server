// Fixed before either worker starts. At 768 requests the nearest-rank p95
// is the 39th largest observation instead of the 13th in a block of 256.
export const restBenchProfiles = {
  // The first route also warms the shared HTTP stack in every group.
  catalog_small: { warmup: 2304, iterations: 768 },
  catalog_many: { warmup: 256, iterations: 1024 },
  registry_page: { warmup: 256, iterations: 1024 },
  refresh_mixed: { warmup: 128, iterations: 256 },
  // The conditional 304 response has the most variable tail in this group.
  etag_poll: { warmup: 128, iterations: 1024 },
  managed_clients: { warmup: 128, iterations: 768 },
  // Keep the capacity transition in the first measured block after the 9,900-entry seed.
  idempotency_capacity: { warmup: 16, iterations: 256 },
} as const;

// Split by scenario, never by revision or trial. Each comparison stays on one host.
export const restBenchGroups: Readonly<Record<string, readonly string[]>> = {
  catalog: ["catalog_small", "catalog_many", "managed_clients", "etag_poll"],
  registry: ["registry_page", "remote_presence", "refresh_saturated"],
  refresh: ["refresh_mixed", "idempotency_capacity"],
};

export function selectRestBenchGroup(
  group: string,
  available: readonly string[],
): readonly string[] {
  const selected = restBenchGroups[group];
  if (!Object.hasOwn(restBenchGroups, group) || !selected?.length)
    throw new Error("Unknown REST benchmark group");
  const assigned = Object.values(restBenchGroups).flat();
  if (
    new Set(assigned).size !== assigned.length ||
    new Set(available).size !== available.length ||
    assigned.length !== available.length ||
    available.some((name) => !assigned.includes(name))
  ) {
    throw new Error("Each REST scenario must belong to exactly one benchmark group");
  }
  return selected;
}
