import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildSwaggerSpec } from "../src/presentation/docs/swagger";
import { supportedAgentRpcMethods } from "../src/shared/validators/agent_command";

type JsonRecord = Record<string, unknown>;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const TARGET = resolve(process.cwd(), "contracts", "plug-mcp-management-v1.json");
const EXECUTION_V2 = resolve(process.cwd(), "contracts", "plug-mcp-rest-v2.json");
const EXECUTION_V1 = resolve(process.cwd(), "contracts", "plug-mcp-rest-v1.json");

const FIRST_WAVE_REUSED = [
  "POST /client-auth/login",
  "POST /client-auth/refresh",
  "POST /client-auth/logout",
  "GET /client-auth/me",
  "POST /auth/login",
  "POST /auth/refresh",
  "POST /auth/logout",
  "GET /auth/me",
] as const;

const PROPOSED = [
  { method: "POST", path: "/management/access-requests", owner: "H02" },
  { method: "POST", path: "/management/access-requests/{id}/retry", owner: "H02" },
  { method: "POST", path: "/management/access-requests/{id}/decision", owner: "H02" },
  { method: "GET", path: "/management/attempts/{id}", owner: "H02" },
  { method: "GET", path: "/management/agents", owner: "H03" },
  { method: "GET", path: "/management/access-requests", owner: "H03" },
  { method: "POST", path: "/client-auth/management-grants", owner: "H03" },
  { method: "GET", path: "/client-auth/management-grants", owner: "H03" },
  { method: "DELETE", path: "/client-auth/management-grants/{id}", owner: "H03" },
  { method: "POST", path: "/auth/management-grants", owner: "H03" },
  { method: "GET", path: "/auth/management-grants", owner: "H03" },
  { method: "DELETE", path: "/auth/management-grants/{id}", owner: "H03" },
] as const;

const asRecord = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const row = value as JsonRecord;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

const executionHash = (file: string): string | null =>
  existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;

const buildContract = (): JsonRecord => {
  const spec = { ...buildSwaggerSpec().spec } as {
    openapi?: string;
    info?: { version?: string };
    paths?: JsonRecord;
    "x-build-revision"?: string;
  };
  // Deployments at different revisions can expose the exact same OpenAPI contract.
  delete spec["x-build-revision"];
  const operations = Object.entries(spec.paths ?? {}).flatMap(([path, item]) =>
    METHODS.filter((method) => method in asRecord(item)).map((method) => ({
      method: method.toUpperCase(),
      path,
    })),
  );
  operations.sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
  const mounted = new Set(operations.map((row) => `${row.method} ${row.path}`));
  for (const proposed of PROPOSED) {
    if (mounted.has(`${proposed.method} ${proposed.path}`)) {
      throw new Error(
        `Proposed gestão path is already mounted: ${proposed.method} ${proposed.path}`,
      );
    }
  }
  return {
    contractVersion: "0.1.0",
    status: "provisional",
    kind: "management-projection",
    doesNotReplaceExecutionContract: true,
    reviewedCommit: null,
    executionContracts: {
      v1File: "contracts/plug-mcp-rest-v1.json",
      v2File: "contracts/plug-mcp-rest-v2.json",
      v1Sha256: executionHash(EXECUTION_V1),
      v2Sha256: executionHash(EXECUTION_V2),
    },
    prefixes: {
      hubApi: "/api/v1",
      mcpCliente: "/api/admin",
      mcpGestao: "/api/gestao",
      mcpGestaoMcp: "/mcp/gestao",
      oauthScope: "se7e:gestao",
    },
    modules: {
      H01: "prisma/schema.prisma",
      H02: "access request writers",
      H03: "management grants",
    },
    activation: {
      managementSurfaceEnabled: false,
      previousClientCompatible: true,
      condition: "M02 and H01 register the surface; P00 only publishes the projection",
    },
    api: {
      openapi: spec.openapi ?? "3.0.0",
      infoVersion: spec.info?.version ?? "unknown",
      prefix: "/api/v1",
      pathCount: Object.keys(spec.paths ?? {}).length,
      operationCount: operations.length,
      specSha256: createHash("sha256").update(JSON.stringify(spec)).digest("hex"),
      operations,
    },
    rpc: {
      bridgePath: "POST /agents/commands",
      methods: [...supportedAgentRpcMethods],
    },
    firstWave: {
      consumers: ["H01", "M01", "M02", "W01", "W02", "Q01"],
      reusedOperations: [...FIRST_WAVE_REUSED],
    },
    proposed: {
      status: "not-mounted",
      operations: [...PROPOSED],
    },
  };
};

const contract = buildContract();
const serialized = `${stable(contract)}\n`;
const check = process.argv.includes("--check");
if (check) {
  if (!existsSync(TARGET) || readFileSync(TARGET, "utf8") !== serialized) {
    throw new Error(
      "contracts/plug-mcp-management-v1.json is stale; run npm run contract:management:generate",
    );
  }
} else {
  mkdirSync(resolve(process.cwd(), "contracts"), { recursive: true });
  writeFileSync(TARGET, serialized, "utf8");
}
process.stdout.write(
  JSON.stringify({
    success: true,
    file: "contracts/plug-mcp-management-v1.json",
    operations: (contract.api as JsonRecord).operationCount,
    rpc: ((contract.rpc as JsonRecord).methods as string[]).length,
    status: contract.status,
  }) + "\n",
);
