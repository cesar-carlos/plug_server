/**
 * F09 local contract v1 — H025–H027 and H073.
 * Does not copy F03 listing. Reuses F03 filter/projection shapes.
 * H01 history is process-local; Prisma two replicas and H024 are out of scope.
 */

export const F09_CONTRACT_VERSION = "f09.admin.v1" as const;

export const F09_HUB_ROUTES = {
  userAgents: "GET /users/{userId}/agents",
  deactivateCatalog: "DELETE /agents/catalog/{agentId}",
  userStatus: "PATCH /admin/users/{id}/status",
  metrics: "GET /metrics",
} as const;

export type F09AdminScope = "users" | "catalog" | "metrics";
