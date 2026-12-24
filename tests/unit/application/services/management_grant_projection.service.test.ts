import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ManagementGrantProjectionService } from "../../../../src/application/services/management_grant_projection.service";
import { ManagementGrant } from "../../../../src/domain/entities/management_grant.entity";

const grantOf = (overrides: {
  readonly profile?: "client" | "owner" | "admin";
  readonly clientId?: string;
  readonly actions: readonly string[];
  readonly agentIds: readonly string[];
}): ManagementGrant =>
  new ManagementGrant({
    id: randomUUID(),
    principalType: overrides.clientId ? "client" : "user",
    profile: overrides.profile ?? "client",
    origin: "https://mcp.example.test",
    proofHash: "a".repeat(64),
    actions: overrides.actions,
    agentIds: overrides.agentIds,
    personaId: overrides.clientId ? randomUUID() : null,
    authorityVersionAtIssue: 1,
    expiresAt: new Date("2027-01-22T22:00:00.000-04:00"),
    revokedAt: null,
    createdAt: new Date(),
    ...(overrides.clientId ? { clientId: overrides.clientId } : { userId: randomUUID() }),
  });

describe("H03 delegated projections", () => {
  const projections = new ManagementGrantProjectionService();

  it("filters agents before pagination and does not reuse an admin catalog", () => {
    const grant = grantOf({
      actions: ["consultar"],
      agentIds: ["agent-a", "agent-c"],
    });
    const page = projections.projectAgents({
      grant,
      items: [
        { agentId: "agent-a", name: "A" },
        { agentId: "agent-b", name: "B" },
        { agentId: "agent-c", name: "C" },
      ],
      offset: 0,
      limit: 1,
    });
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.agentId)).toEqual(["agent-a"]);

    const adminReuse = projections.refuseAdminCatalogForPersonalToken({
      grant,
      catalogKind: "admin",
      supportId: randomUUID(),
    });
    expect(adminReuse.ok).toBe(false);
  });

  it("returns only the minimum attempt when consultar is absent", () => {
    const clientId = randomUUID();
    const grant = grantOf({
      clientId,
      actions: ["primeiro_pedido_selecionados"],
      agentIds: ["agent-a"],
    });
    const result = projections.projectAccessRequests({
      grant,
      items: [
        {
          requestId: randomUUID(),
          clientId,
          agentId: "agent-a",
          estado: "pending",
          roundId: randomUUID(),
          revision: 1,
        },
        {
          requestId: randomUUID(),
          clientId,
          agentId: "agent-b",
          estado: "pending",
          roundId: randomUUID(),
          revision: 1,
        },
      ],
      offset: 0,
      limit: 10,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.total).toBe(1);
    expect(result.value.items).toHaveLength(1);
    const row = result.value.items[0];
    expect(row).toEqual({
      requestId: expect.any(String),
      agentId: "agent-a",
      estado: "pending",
    });
    expect(row).not.toHaveProperty("roundId");
  });

  it("blocks decision through a delegated proof", () => {
    const denied = projections.refuseDecisionByDelegatedProof(randomUUID());
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("GESTAO_FORBIDDEN");
      expect(denied.error.retry).toBe(false);
    }
  });
});
