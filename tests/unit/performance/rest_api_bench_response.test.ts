import { expect, it } from "vitest";
import { restBenchResponseShape } from "../../performance/rest_api_bench_response";

const legacy = { agentId: "bench", isHubConnected: true, sqlOperations: null };
const current = { capabilityScope: "local", sourceDiscovery: null, ...legacy };
const detail = (agent: object): { status: number; data: { agent: object } } => ({
  status: 200,
  data: { agent },
});
const list = { status: 200, data: { agents: [legacy] } };

for (const [name, count] of [
  ["refresh_mixed", 1],
  ["refresh_saturated", 8],
] as const) {
  const batch = (last: object, others: object = current): unknown[] => [
    list,
    ...Array.from({ length: count - 1 }, () => detail(others)),
    detail(last),
  ];
  it(`should not report response changed for ${name} across REST 2.3 and 2.4`, () => {
    const previous = restBenchResponseShape(name, batch(legacy, legacy), "2.3.0");
    const candidate = restBenchResponseShape(name, batch(current));
    expect(JSON.stringify(previous)).toEqual(JSON.stringify(candidate));
    expect(candidate).toEqual(batch(current));
    expect(restBenchResponseShape(name, batch(current), "2.4.0")).toEqual(candidate);
  });

  it(`should reject missing or contradictory capabilities on every ${name} detail`, () => {
    for (const agent of [
      legacy,
      { ...legacy, capabilityScope: "local" },
      { ...legacy, sourceDiscovery: null },
      { ...current, capabilityScope: "remote" },
      { ...current, sourceDiscovery: 1 },
      { ...current, isHubConnected: false },
    ]) {
      expect(() => restBenchResponseShape(name, batch(agent))).toThrow(/detail/);
      expect(() => restBenchResponseShape(name, batch(agent), "2.4.0")).toThrow(/detail/);
    }
    expect(() => restBenchResponseShape(name, batch(current), "2.3.0")).toThrow(/detail/);
    expect(() => restBenchResponseShape(name, batch(legacy, legacy), "2.2.0")).toThrow(/detail/);
    expect(() => restBenchResponseShape(name, [list])).toThrow(/detail count/);
    expect(() => restBenchResponseShape(name, [...batch(current).slice(0, -1), list])).toThrow(
      /detail envelope/,
    );
    if (count > 1)
      expect(() => restBenchResponseShape(name, batch(current, legacy))).toThrow(/detail/);
  });

  it(`should preserve unrelated fields, the list and other scenarios in ${name}`, () => {
    const reference = restBenchResponseShape(name, batch(legacy, legacy), "2.3.0");
    const extra = restBenchResponseShape(name, batch({ ...current, unexpected: true }));
    expect(extra).not.toEqual(reference);
    expect(extra[0]).toEqual(list);
    expect(restBenchResponseShape("catalog_many", batch(legacy))).toEqual(batch(legacy));
  });
}
