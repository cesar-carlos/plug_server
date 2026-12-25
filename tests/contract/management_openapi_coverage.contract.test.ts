import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

import { buildSwaggerSpec } from "../../src/presentation/docs/swagger";
import { supportedAgentRpcMethods } from "../../src/shared/validators/agent_command";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

it("management projection lists every OpenAPI operation and does not replace the execution recorte", () => {
  const spec = buildSwaggerSpec().spec as {
    paths?: Record<string, Record<string, unknown>>;
  };
  const documented = Object.entries(spec.paths ?? {}).flatMap(([path, item]) =>
    METHODS.filter((method) => method in item).map((method) => `${method.toUpperCase()} ${path}`),
  );
  const contract = JSON.parse(
    readFileSync(resolve("contracts/plug-mcp-management-v1.json"), "utf8"),
  ) as {
    doesNotReplaceExecutionContract: boolean;
    reviewedCommit: string | null;
    api: {
      operations: { method: string; path: string }[];
      operationCount: number;
      pathCount: number;
    };
    rpc: { methods: string[] };
    proposed: { status: string; operations: { method: string; path: string }[] };
    firstWave: { reusedOperations: string[] };
  };
  const projected = contract.api.operations.map((row) => `${row.method} ${row.path}`);
  expect(contract.doesNotReplaceExecutionContract).toBe(true);
  expect(contract.reviewedCommit).toBeNull();
  expect(contract.api.operationCount).toBe(84);
  expect(contract.api.pathCount).toBe(76);
  expect(projected).toEqual(
    expect.arrayContaining([
      "GET /admin/directory",
      "POST /admin/registrations/{userId}/decision",
      "POST /admin/agents/{agentId}/transfer",
      "POST /admin/agents/{agentId}/reactivate",
      "GET /admin/activity/audit",
      "GET /admin/activity/devices",
      "POST /admin/activity/devices/{installationId}/revoke",
    ]),
  );
  expect(projected.sort()).toEqual(documented.sort());
  expect(contract.rpc.methods).toEqual([...supportedAgentRpcMethods]);
  expect(contract.proposed.status).toBe("not-mounted");
  const mounted = new Set(projected);
  for (const row of contract.proposed.operations) {
    expect(mounted.has(`${row.method} ${row.path}`)).toBe(false);
  }
  for (const reused of contract.firstWave.reusedOperations) {
    expect(mounted.has(reused)).toBe(true);
  }
  const execution = JSON.parse(
    readFileSync(resolve("contracts/plug-mcp-rest-v2.json"), "utf8"),
  ) as {
    contractVersion: string;
    paths: Record<string, unknown>;
  };
  expect(execution.contractVersion).toBe("2.3.0");
  expect(Object.keys(execution.paths).length).toBe(11);
});
