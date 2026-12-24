import { describe, expect, it, vi } from "vitest";

import { Agent } from "../../../../src/domain/entities/agent.entity";
import { Client } from "../../../../src/domain/entities/client.entity";
import { User } from "../../../../src/domain/entities/user.entity";
import { AuthService } from "../../../../src/application/services/auth.service";
import { AgentAccessService } from "../../../../src/application/services/agent_access.service";
import { InMemoryAgentIdentityRepository } from "../../../../src/infrastructure/repositories/in_memory_agent_identity.repository";
import { InMemoryAgentRepository } from "../../../../src/infrastructure/repositories/in_memory_agent.repository";
import { InMemoryClientAgentAccessRepository } from "../../../../src/infrastructure/repositories/in_memory_client_agent_access.repository";
import { InMemoryClientRepository } from "../../../../src/infrastructure/repositories/in_memory_client.repository";
import { InMemoryUserRepository } from "../../../../src/infrastructure/repositories/in_memory_user.repository";
import { issueUserTokens } from "../../../../src/application/services/user_auth_helpers";
import { verifyAccessToken } from "../../../../src/shared/utils/jwt";
import { InMemoryRefreshTokenRepository } from "../../../../src/infrastructure/repositories/in_memory_refresh_token.repository";
import { effectiveSocketAuthoritySnapshotTtlMs } from "../../../../src/presentation/socket/auth/socket_authority_snapshot";

const makeAuthService = (userRepository: InMemoryUserRepository): AuthService =>
  new AuthService(
    { execute: vi.fn() } as never,
    { execute: vi.fn() } as never,
    { execute: vi.fn() } as never,
    { execute: vi.fn() } as never,
    { save: vi.fn(), revokeAllForUser: vi.fn() } as never,
    userRepository,
    {} as never,
    { loginVersion: async () => 0, assertCurrent: async () => undefined },
  );

describe("H01 authority boundary (V02, V03, V22)", () => {
  it("V02: GET me uses the current DB role, not a stale admin JWT claim", async () => {
    const users = new InMemoryUserRepository();
    const admin = User.create({
      id: "admin-1",
      email: "admin@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    await users.save(admin);
    const replicaA = makeAuthService(users);
    const replicaB = makeAuthService(users);

    const profileBefore = await replicaA.getMeProfile({
      sub: admin.id,
      email: admin.email,
      role: "admin",
      principal_type: "user",
      credentials_version: admin.credentialsUpdatedAt.getTime(),
      authority_version: 1,
      tokenType: "access",
    });
    expect(profileBefore.ok).toBe(true);
    if (profileBefore.ok) {
      expect(profileBefore.value.role).toBe("admin");
    }

    await users.save(User.copy(admin, { role: "user", authorityVersion: 2 }));

    const staleJwt = await replicaB.getMeProfile({
      sub: admin.id,
      email: admin.email,
      role: "admin",
      principal_type: "user",
      credentials_version: admin.credentialsUpdatedAt.getTime(),
      authority_version: 1,
      tokenType: "access",
    });
    expect(staleJwt.ok).toBe(false);
    if (!staleJwt.ok) {
      expect(staleJwt.error.code).toBe("INVALID_TOKEN");
    }
  });

  it("V02: agent tokens stay on the data channel even when the User is admin", async () => {
    const users = new InMemoryUserRepository();
    const admin = User.create({
      id: "admin-2",
      email: "admin2@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    await users.save(admin);
    const service = makeAuthService(users);
    const profile = await service.getMeProfile(
      {
        sub: admin.id,
        role: "admin",
        principal_type: "user",
        agent_id: "agent-data",
        credentials_version: admin.credentialsUpdatedAt.getTime(),
        authority_version: 1,
        tokenType: "access",
      },
      admin,
    );
    expect(profile.ok).toBe(true);
    if (profile.ok) {
      expect(profile.value.role).toBe("agent");
      expect(profile.value.agentId).toBe("agent-data");
    }
  });

  it("V03: a management grant proof is not a data-channel access grant", async () => {
    const agents = new InMemoryAgentRepository();
    const identities = new InMemoryAgentIdentityRepository();
    const accesses = new InMemoryClientAgentAccessRepository();
    const clients = new InMemoryClientRepository();
    const agentId = "3183a9f2-429b-46d6-a339-3580e5e5cb31";
    await agents.save(Agent.create({ agentId, name: "Vendas" }));
    const client = Client.create({
      id: "client-sul",
      userId: "manager-not-owner",
      email: "sul@test.com",
      passwordHash: "h",
      name: "Filial",
      lastName: "Sul",
      status: "active",
    });
    await clients.save(client);
    await identities.bindIfUnbound(agentId, "agent-owner");
    const service = new AgentAccessService(agents, identities, accesses);

    const adminJwtAccess = await service.assertPrincipalAccess(
      { type: "user", id: "manager-not-owner", role: "admin" },
      agentId,
    );
    expect(adminJwtAccess.ok).toBe(false);

    const ownerAccess = await service.assertPrincipalAccess(
      { type: "user", id: "agent-owner" },
      agentId,
    );
    expect(ownerAccess.ok).toBe(true);

    const managerAsOwner = await service.assertCurrentAgentOwner("manager-not-owner", agentId);
    expect(managerAsOwner.ok).toBe(false);
    expect((await service.assertCurrentAgentOwner("agent-owner", agentId)).ok).toBe(true);
  });

  it("V22: socket snapshots that authorize access ignore TTL > 0", () => {
    expect(effectiveSocketAuthoritySnapshotTtlMs(0)).toBe(0);
    expect(effectiveSocketAuthoritySnapshotTtlMs(15_000)).toBe(0);
    expect(effectiveSocketAuthoritySnapshotTtlMs(30_000)).toBe(0);
  });

  it("V22: replica B with a warm cache still observes block and role fence from the database", async () => {
    const users = new InMemoryUserRepository();
    const admin = User.create({
      id: "admin-3",
      email: "admin3@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    await users.save(admin);
    const replicaA = makeAuthService(users);
    const replicaB = makeAuthService(users);
    const creds = admin.credentialsUpdatedAt.getTime();

    expect((await replicaA.getActiveAccountUserSnapshot(admin.id, creds, 1)).ok).toBe(true);
    expect((await replicaB.getActiveAccountUserSnapshot(admin.id, creds, 1)).ok).toBe(true);

    await users.save(
      User.copy(admin, {
        role: "user",
        status: "blocked",
        authorityVersion: 2,
        blockedFromStatus: "active",
      }),
    );

    const replicaBAfter = await replicaB.getActiveAccountUserSnapshot(admin.id, creds, 1);
    expect(replicaBAfter.ok).toBe(false);
    if (!replicaBAfter.ok) {
      expect(["FORBIDDEN", "INVALID_TOKEN"]).toContain(replicaBAfter.error.code);
    }
  });

  it("V22: access revocation is visible without waiting for TTL on another replica", async () => {
    const agentId = "agent-bbb";
    const clientId = "client-aaa";
    const agents = new InMemoryAgentRepository();
    await agents.save(Agent.create({ agentId, name: "Test Agent" }));
    const identities = new InMemoryAgentIdentityRepository();
    const accesses = new InMemoryClientAgentAccessRepository();
    await accesses.addAccess(clientId, agentId);
    const replicaA = new AgentAccessService(agents, identities, accesses);
    const replicaB = new AgentAccessService(agents, identities, accesses);

    expect(
      (await replicaA.assertPrincipalAccess({ type: "client", id: clientId }, agentId)).ok,
    ).toBe(true);
    expect(
      (await replicaB.assertPrincipalAccess({ type: "client", id: clientId }, agentId)).ok,
    ).toBe(true);

    await accesses.removeAccess(clientId, agentId);
    replicaA.invalidateAccessCache("client", clientId, agentId);

    const replicaBAfter = await replicaB.assertPrincipalAccess(
      { type: "client", id: clientId },
      agentId,
    );
    expect(replicaBAfter.ok).toBe(false);
  });

  it("issues JWT authority_version from the persisted fence", async () => {
    const user = User.create({
      email: "tok@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
      authorityVersion: 4,
    });
    const tokens = await issueUserTokens(user, new InMemoryRefreshTokenRepository());
    const payload = verifyAccessToken(tokens.accessToken);
    expect(payload.ok).toBe(true);
    if (payload.ok) {
      expect(payload.value.authority_version).toBe(4);
      expect(payload.value.role).toBe("admin");
    }
  });
});
