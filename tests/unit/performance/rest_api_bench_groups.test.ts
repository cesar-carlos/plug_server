import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { restBenchGroups, selectRestBenchGroup } from "../../performance/rest_api_bench_groups";
const scenarios = [
  "catalog_small",
  "catalog_many",
  "managed_clients",
  "registry_page",
  "etag_poll",
  "remote_presence",
  "refresh_mixed",
  "refresh_saturated",
  "idempotency_capacity",
];

it("runs each REST scenario once in the CI matrix and keeps all trials of a scenario together", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const groups = workflow.match(/rest_group: \[([^\]]+)\]/)?.[1]?.split(", ") ?? [];
  expect(groups).toEqual(Object.keys(restBenchGroups));
  expect(groups.flatMap((group) => selectRestBenchGroup(group, scenarios)).sort()).toEqual(
    [...scenarios].sort(),
  );
  expect(workflow).toContain("REST_BENCH_GROUP: ${{ matrix.rest_group }}");
  expect(workflow).toContain('test "${{ needs.rest-api-bench-group.result }}" = success');
  expect(workflow).toContain("name: rest-api-bench-${{ matrix.rest_group }}");
});
it("rejects stale groups, omitted scenarios and duplicates", () => {
  expect(() => selectRestBenchGroup("missing", scenarios)).toThrow();
  expect(() => selectRestBenchGroup("catalog", [...scenarios, "new"])).toThrow();
  expect(() => selectRestBenchGroup("catalog", scenarios.slice(1))).toThrow();
  expect(() => selectRestBenchGroup("catalog", [...scenarios, "catalog_small"])).toThrow();
});
