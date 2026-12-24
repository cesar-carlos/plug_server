import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ManagementGrantAccessService } from "../../../../src/application/services/management_grant_access.service";
import {
  ManagementGrantService,
  type ManagementGrantIssueInput,
} from "../../../../src/application/services/management_grant.service";
import type { ManagementPrincipalSnapshot } from "../../../../src/domain/ports/management_principal.port";
import { InMemoryManagementGrantRepository } from "../../../../src/infrastructure/repositories/in_memory_management_grant.repository";
import { InMemoryManagementPrincipalRepository } from "../../../../src/infrastructure/repositories/in_memory_management_principal.repository";
import { ok } from "../../../../src/shared/errors/result";

const ORIGIN = "https://mcp.example.test";
const now = new Date("2026-12-22T22:00:00.000-04:00");
const expiresAt = new Date("2027-01-22T22:00:00.000-04:00");

const snapshot = (
  overrides: Partial<ManagementPrincipalSnapshot> &
    Pick<ManagementPrincipalSnapshot, "principalType" | "principalId">,
): ManagementPrincipalSnapshot => ({
  status: "active",
  role: overrides.principalType === "client" ? "client" : "user",
  authorityVersion: 1,
  credentialsUpdatedAt: now,
  ...overrides,
});

const issueInput = (
  overrides: Partial<ManagementGrantIssueInput> &
    Pick<ManagementGrantIssueInput, "principalType" | "principalId" | "profile">,
): ManagementGrantIssueInput => ({
  attemptId: randomUUID(),
  personaId: overrides.profile === "client" ? randomUUID() : null,
  origin: ORIGIN,
  actions: ["consultar"],
  agentIds: [],
  expiresAt,
  authorityVersion: 1,
  credentialsUpdatedAt: now,
  bindingRevision: 2,
  actor: "human_session",
  ...overrides,
});

describe("H03 grant-gated H02 access cycle", () => {
  it("sends an authorized first request and never decides with the Bearer proof", async () => {
    const grants = new InMemoryManagementGrantRepository();
    const principals = new InMemoryManagementPrincipalRepository();
    const grantService = new ManagementGrantService(
      grants,
      principals,
      new Set([ORIGIN]),
      () => now,
    );
    const clientId = randomUUID();
    const personaId = randomUUID();
    const agentA = randomUUID();
    const requestId = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    const issued = await grantService.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar", "primeiro_pedido_selecionados", "preparar_decisao"],
        agentIds: [agentA],
      }),
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) {
      return;
    }

    let requested: string[] = [];
    const access = new ManagementGrantAccessService(grantService, {
      async readPair(input) {
        return {
          requestId,
          roundId: randomUUID(),
          revision: 1,
          clientId: input.clientId,
          agentId: input.agentId,
          estado: "pending",
        };
      },
      async requestAccess(_clientId, agentIds) {
        requested = [...agentIds];
        return ok({
          requested: agentIds,
          alreadyApproved: [],
          reopened: [],
          newRequests: agentIds,
          debounced: [],
        });
      },
    });

    const sent = await access.requestAccess({
      presentation: {
        proof: issued.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      clientId,
      agentIds: [agentA],
      action: "primeiro_pedido_selecionados",
    });
    expect(sent.ok).toBe(true);
    expect(requested).toEqual([agentA]);

    const prepared = await access.prepareDecision({
      presentation: {
        proof: issued.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      clientId,
      agentId: agentA,
    });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.value.requestId).toBe(requestId);
    }

    const decided = access.decideByDelegatedProof(randomUUID());
    expect(decided.ok).toBe(false);
  });

  it("does not call H02 when the grant cannot send the agent", async () => {
    const grants = new InMemoryManagementGrantRepository();
    const principals = new InMemoryManagementPrincipalRepository();
    const grantService = new ManagementGrantService(
      grants,
      principals,
      new Set([ORIGIN]),
      () => now,
    );
    const clientId = randomUUID();
    const personaId = randomUUID();
    const agentA = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    const issued = await grantService.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar"],
        agentIds: [agentA],
      }),
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) {
      return;
    }
    let called = 0;
    const access = new ManagementGrantAccessService(grantService, {
      async readPair() {
        return null;
      },
      async requestAccess() {
        called += 1;
        return ok({
          requested: [],
          alreadyApproved: [],
          reopened: [],
          newRequests: [],
          debounced: [],
        });
      },
    });
    const denied = await access.requestAccess({
      presentation: {
        proof: issued.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      clientId,
      agentIds: [agentA],
      action: "primeiro_pedido_selecionados",
    });
    expect(denied.ok).toBe(false);
    expect(called).toBe(0);
  });
});
