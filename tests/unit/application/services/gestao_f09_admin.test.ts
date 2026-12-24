import { InMemoryAccountStatusRevisionRepository } from "../../../../src/infrastructure/repositories/in_memory_account_status_revision.repository";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  GestaoF09AdminService,
  type GestaoF09AdminPrincipal,
} from "../../../../src/application/services/gestao_f09_admin.service";
import {
  classifyReactivation,
  resetGestaoF09BlockOrigins,
} from "../../../../src/application/services/gestao_f09_status_origin";
import { AdminSetUserStatusUseCase } from "../../../../src/domain/use_cases/admin_set_user_status.use_case";
import { Agent } from "../../../../src/domain/entities/agent.entity";
import { User } from "../../../../src/domain/entities/user.entity";
import { InMemoryAgentIdentityRepository } from "../../../../src/infrastructure/repositories/in_memory_agent_identity.repository";
import { InMemoryAgentRepository } from "../../../../src/infrastructure/repositories/in_memory_agent.repository";
import { InMemoryClientAgentAccessRepository } from "../../../../src/infrastructure/repositories/in_memory_client_agent_access.repository";
import { InMemoryRefreshTokenRepository } from "../../../../src/infrastructure/repositories/in_memory_refresh_token.repository";
import { InMemoryUserRepository } from "../../../../src/infrastructure/repositories/in_memory_user.repository";

const adminPrincipal = (
  scopes: readonly ("users" | "catalog" | "metrics")[],
): GestaoF09AdminPrincipal => ({
  userId: randomUUID(),
  admin: true,
  scopes,
});

describe("F09 hub admin service (H025 H026 H073 V11)", () => {
  it("H025 lists by AgentIdentity and ignores lastLoginUserId", async () => {
    const agents = new InMemoryAgentRepository();
    const identities = new InMemoryAgentIdentityRepository();
    const access = new InMemoryClientAgentAccessRepository();
    const service = new GestaoF09AdminService(agents, identities, access);
    const ownerId = randomUUID();
    const otherId = randomUUID();
    const owned = Agent.create({
      agentId: randomUUID(),
      name: "Vendas Sul",
      lastLoginUserId: otherId,
    });
    const loggedOnly = Agent.create({
      agentId: randomUUID(),
      name: "Vendas Norte",
      lastLoginUserId: ownerId,
    });
    await agents.save(owned);
    await agents.save(loggedOnly);
    await identities.bindIfUnbound(owned.agentId, ownerId);
    await identities.bindIfUnbound(loggedOnly.agentId, otherId);

    const listed = await service.listUserAgents(adminPrincipal(["users"]), ownerId, {
      search: null,
      status: null,
      page: 1,
      pageSize: 20,
    });
    expect(listed.ok).toBe(true);
    if (!listed.ok) {
      return;
    }
    expect(listed.value.items.map((row) => row.agentId)).toEqual([owned.agentId]);
    expect(listed.value.items[0]?.connectionObservedOnThisInstance).toBe(false);

    const refused = await service.listUserAgents(adminPrincipal(["metrics"]), ownerId, {
      search: null,
      status: null,
      page: 1,
      pageSize: 20,
    });
    expect(refused.ok).toBe(false);
  });

  it("H026 inactivates logically and preserves owner and client bindings", async () => {
    const agents = new InMemoryAgentRepository();
    const identities = new InMemoryAgentIdentityRepository();
    const access = new InMemoryClientAgentAccessRepository();
    const service = new GestaoF09AdminService(agents, identities, access);
    const ownerId = randomUUID();
    const clientId = randomUUID();
    const agent = Agent.create({ agentId: randomUUID(), name: "Filial" });
    await agents.save(agent);
    await identities.bindIfUnbound(agent.agentId, ownerId);
    await access.addAccess(clientId, agent.agentId);

    const result = await service.deactivate(adminPrincipal(["catalog"]), agent.agentId);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toMatchObject({
      status: "inactive",
      ownerBindings: 1,
      clientBindings: 1,
      preserved: true,
    });
    expect(await identities.hasAccess(ownerId, agent.agentId)).toBe(true);
    expect(await access.hasAccess(clientId, agent.agentId)).toBe(true);
  });

  it("H073 returns the authorized summary only to the metrics-scoped Admin token", () => {
    const service = new GestaoF09AdminService(
      new InMemoryAgentRepository(),
      new InMemoryAgentIdentityRepository(),
      new InMemoryClientAgentAccessRepository(),
    );
    const sameAdmin = randomUUID();
    const usersToken = { userId: sameAdmin, admin: true, scopes: ["users"] as const };
    const metricsToken = { userId: sameAdmin, admin: true, scopes: ["metrics"] as const };
    const denied = service.metricsSummary(usersToken, { usersBlocked: 1, agentsInactive: 2 });
    expect(denied.ok).toBe(false);
    const allowed = service.metricsSummary(metricsToken, { usersBlocked: 1, agentsInactive: 2 });
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) {
      return;
    }
    expect(allowed.value.processAlive).toBe(true);
    expect(JSON.stringify(allowed.value)).not.toMatch(/histogram|quantile|socket/i);
  });
});

describe("F09 H027 origin of block (H01 history, process-local)", () => {
  it("reactivates only previously active accounts and refuses pending, rejected and unknown", async () => {
    resetGestaoF09BlockOrigins();
    const users = new InMemoryUserRepository();
    const refresh = new InMemoryRefreshTokenRepository();
    const useCase = new AdminSetUserStatusUseCase(
      users,
      refresh,
      new InMemoryAccountStatusRevisionRepository(),
    );
    const admin = User.create({
      email: "admin@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    const active = User.create({
      email: "active@test.com",
      passwordHash: "h",
      role: "user",
      status: "active",
    });
    const pending = User.create({
      email: "pending@test.com",
      passwordHash: "h",
      role: "user",
      status: "pending",
    });
    const rejected = User.create({
      email: "rejected@test.com",
      passwordHash: "h",
      role: "user",
      status: "rejected",
    });
    const unknown = User.create({
      email: "unknown@test.com",
      passwordHash: "h",
      role: "user",
      status: "blocked",
    });
    await users.save(admin);
    await users.save(active);
    await users.save(pending);
    await users.save(rejected);
    await users.save(unknown);

    const blocked = await useCase.execute({
      targetUserId: active.id,
      status: "blocked",
      actorUserId: admin.id,
    });
    expect(blocked.ok).toBe(true);
    const restored = await useCase.execute({
      targetUserId: active.id,
      status: "active",
      actorUserId: admin.id,
    });
    expect(restored.ok).toBe(true);

    await useCase.execute({
      targetUserId: pending.id,
      status: "blocked",
      actorUserId: admin.id,
    });
    const pendingReactivate = await useCase.execute({
      targetUserId: pending.id,
      status: "active",
      actorUserId: admin.id,
    });
    expect(pendingReactivate.ok).toBe(false);

    await useCase.execute({
      targetUserId: rejected.id,
      status: "blocked",
      actorUserId: admin.id,
    });
    const rejectedReactivate = await useCase.execute({
      targetUserId: rejected.id,
      status: "active",
      actorUserId: admin.id,
    });
    expect(rejectedReactivate.ok).toBe(false);

    const unknownReactivate = await useCase.execute({
      targetUserId: unknown.id,
      status: "active",
      actorUserId: admin.id,
    });
    expect(unknownReactivate.ok).toBe(false);
    expect(classifyReactivation(undefined)).toBe("unknown_origin");
  });

  it("refuses reactivation when the actor is no longer Admin", async () => {
    resetGestaoF09BlockOrigins();
    const users = new InMemoryUserRepository();
    const refresh = new InMemoryRefreshTokenRepository();
    const useCase = new AdminSetUserStatusUseCase(
      users,
      refresh,
      new InMemoryAccountStatusRevisionRepository(),
    );
    const admin = User.create({
      email: "admin-lost@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    const target = User.create({
      email: "target@test.com",
      passwordHash: "h",
      role: "user",
      status: "active",
    });
    await users.save(admin);
    await users.save(target);
    await useCase.execute({
      targetUserId: target.id,
      status: "blocked",
      actorUserId: admin.id,
    });
    await users.save(
      new User({
        id: admin.id,
        email: admin.email,
        passwordHash: admin.passwordHash,
        credentialsUpdatedAt: admin.credentialsUpdatedAt,
        role: "user",
        status: "active",
        createdAt: admin.createdAt,
      }),
    );
    const refused = await useCase.execute({
      targetUserId: target.id,
      status: "active",
      actorUserId: admin.id,
    });
    expect(refused.ok).toBe(false);
  });
});
