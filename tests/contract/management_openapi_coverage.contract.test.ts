import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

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
  expect(contract.api.operationCount).toBe(92);
  expect(contract.api.pathCount).toBe(83);
  expect(projected).toEqual(
    expect.arrayContaining([
      "GET /admin/directory",
      "POST /admin/datasets/credentials",
      "GET /admin/datasets/{id}",
      "POST /admin/datasets/{id}",
      "GET /datasets/agents",
      "GET /datasets",
      "GET /datasets/{id}",
      "GET /datasets/{id}/schema",
      "POST /datasets/{id}/execute",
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
  expect(execution.contractVersion).toBe("2.7.0");
  expect(spec).toHaveProperty("x-rest-contract-version", execution.contractVersion);
  expect(Object.keys(execution.paths).length).toBe(11);
});

it("documents all three agent pagination fields together and always returns an agent ID", () => {
  const { spec } = buildSwaggerSpec();
  const paging = ["page", "pageSize", "total"];
  const pageProperties = Object.fromEntries(paging.map((key) => [key, { type: "integer" }]));
  for (const route of ["/me/agents", "/users/{userId}/agents", "/agents"]) {
    const schema = [
      "paths",
      route,
      "get",
      "responses",
      "200",
      "content",
      "application/json",
      "schema",
    ];
    expect(spec).toHaveProperty(
      [...schema, "required"],
      expect.arrayContaining(["count", "agents"]),
    );
    expect(spec).toHaveProperty(
      [...schema, "properties"],
      expect.objectContaining(
        Object.fromEntries(
          Object.entries(pageProperties).map(([key, shape]) => [
            key,
            expect.objectContaining(shape),
          ]),
        ),
      ),
    );
    expect(spec).toHaveProperty(
      [...schema, "oneOf"],
      [{ required: paging }, { not: { anyOf: paging.map((key) => ({ required: [key] })) } }],
    );
    expect(spec).toHaveProperty(
      [...schema, "properties", "agents", "items"],
      route === "/agents"
        ? expect.objectContaining({ required: expect.arrayContaining(["agentId"]) })
        : { $ref: "#/components/schemas/UserAgentEnriched" },
    );
  }
  expect(spec).toHaveProperty(
    ["components", "schemas", "UserAgentEnriched", "required"],
    expect.arrayContaining(["agentId"]),
  );
});

it.each(["a".repeat(40), "invalid/revision", "f".repeat(41)])(
  "only publishes a complete build revision matching the approved format (%s)",
  async (revision) => {
    vi.resetModules();
    vi.stubEnv("BUILD_REVISION", revision);
    try {
      const { buildSwaggerSpec: build } = await import("../../src/presentation/docs/swagger");
      const { spec } = build();
      if (revision === "a".repeat(40)) expect(spec).toHaveProperty("x-build-revision", revision);
      else expect(spec).not.toHaveProperty("x-build-revision");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  },
);

it("documents the Client grant fields and the filters for both request lists", () => {
  const { spec } = buildSwaggerSpec();
  const paths = ["/client/me/agent-access-requests", "/me/client-access-requests"];
  for (const [idx, key] of ["agentId", "requestId"].entries()) {
    expect(spec).toHaveProperty(
      ["paths", paths[idx]!, "get", "parameters"],
      expect.arrayContaining([expect.objectContaining({ in: "query", name: key })]),
    );
  }
  for (const key of ["revision", "roundId", "publicRef", "hasAccess", "retryAfter", "canReopen"]) {
    expect(spec).toHaveProperty([
      "components",
      "schemas",
      "ClientAgentAccessRequestRecord",
      "properties",
      key,
    ]);
  }
  expect(spec).toHaveProperty(
    [
      "paths",
      "/client/me/agent-access-requests/{requestId}/retry",
      "post",
      "requestBody",
      "content",
      "application/json",
      "schema",
      "oneOf",
      1,
      "required",
    ],
    expect.arrayContaining(["agentId", "action", "expectedStatus", "expectedRevision"]),
  );
});
