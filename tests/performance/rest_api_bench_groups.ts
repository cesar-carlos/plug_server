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
