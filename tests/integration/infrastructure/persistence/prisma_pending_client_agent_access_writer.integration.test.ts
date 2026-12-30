import { randomUUID } from "node:crypto";

import type { Agent, Client, User } from "@prisma/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ClientAgentAccessRequest } from "../../../../src/domain/entities/client_agent_access_request.entity";
import { prismaClient } from "../../../../src/infrastructure/database/prisma/client";
import { deletePrismaTestPrincipals } from "../../../helpers/prisma_test_principal_cleanup";
import { PrismaPendingClientAgentAccessWriter } from "../../../../src/infrastructure/persistence/prisma_pending_client_agent_access.writer";
import { PrismaClientAgentAccessApprovalTokenRepository } from "../../../../src/infrastructure/repositories/prisma_client_agent_access_approval_token.repository";
import { generateOpaqueClientAccessToken } from "../../../../src/shared/utils/client_access_token";

describe("PrismaPendingClientAgentAccessWriter", () => {
  const writer = new PrismaPendingClientAgentAccessWriter();
  const tokenRepository = new PrismaClientAgentAccessApprovalTokenRepository();
  let databaseAvailable = false;

  const createdUserIds = new Set<string>();
  const createdClientIds = new Set<string>();
  const createdAgentIds = new Set<string>();
  const createdRequestIds = new Set<string>();

  const uniqueSuffix = (): string => `${Date.now()}-${randomUUID().slice(0, 8)}`;

  const createUser = async (): Promise<User> => {
    const suffix = uniqueSuffix();
    const user = await prismaClient.user.create({
      data: {
        email: `writer-owner-${suffix}@test.com`,
        passwordHash: "hash",
        role: "user",
        status: "active",
      },
    });
    createdUserIds.add(user.id);
    return user;
  };

  const createClient = async (userId: string): Promise<Client> => {
    const suffix = uniqueSuffix();
    const client = await prismaClient.client.create({
      data: {
        userId,
        email: `writer-client-${suffix}@test.com`,
        passwordHash: "hash",
        name: "Writer",
        lastName: "Client",
        status: "active",
      },
    });
    createdClientIds.add(client.id);
    return client;
  };

  const createAgent = async (): Promise<Agent> => {
    const agentId = randomUUID();
    const agent = await prismaClient.agent.create({
      data: { agentId, name: "Writer Agent", status: "active" },
    });
    createdAgentIds.add(agent.agentId);
    return agent;
  };

  beforeAll(async () => {
    try {
      await prismaClient.$queryRaw<Array<{ ok: number }>>`SELECT 1::int AS ok`;
      databaseAvailable = true;
    } catch {
      databaseAvailable = false;
    }
  });

  beforeEach((ctx) => {
    if (!databaseAvailable) return ctx.skip();
    createdUserIds.clear();
    createdClientIds.clear();
    createdAgentIds.clear();
    createdRequestIds.clear();
  });

  afterEach(async () => {
    if (!databaseAvailable) {
      return;
    }
    await deletePrismaTestPrincipals({
      userIds: Array.from(createdUserIds),
      clientIds: Array.from(createdClientIds),
      agentIds: Array.from(createdAgentIds),
    });
  });

  it("locks delegated requests against concurrent creation and grant revocation", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const { agentId } = await createAgent();
    await prismaClient.agentIdentity.create({ data: { agentId, userId: owner.id } });
    const grant = await prismaClient.managementGrant.create({
      data: {
        clientId: client.id,
        principalType: "client",
        profile: "client",
        origin: "https://mcp.fixture.test",
        issueAttemptId: randomUUID(),
        issueContentHash: "a".repeat(64),
        bindingRevision: 1,
        credentialsAtIssue: client.credentialsUpdatedAt,
        authorityVersionAtIssue: client.authorityVersion,
        proofHash: randomUUID().replaceAll("-", "").repeat(2),
        actions: ["primeiro_pedido_selecionados"],
        agentIds: [agentId],
        personaId: randomUUID(),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const delegated = { grantId: grant.id, ownerId: owner.id, prior: null };
    const request = ClientAgentAccessRequest.create({
      clientId: client.id,
      agentId,
      retryCount: 0,
    });
    const token = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: request.roundId,
      createdAt: new Date(),
      expiresAt: grant.expiresAt,
    };
    const write = (): Promise<void> => writer.writePendingRequests([{ request, token, delegated }]);
    const results = await Promise.allSettled([write(), write()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")?.reason).toMatchObject({
      statusCode: 409,
    });
    const fresh = new ClientAgentAccessRequest({
      ...request,
      roundId: randomUUID(),
      publicRef: randomUUID(),
      revision: request.revision + 1,
    });
    const again = { ...token, id: generateOpaqueClientAccessToken(), roundId: fresh.roundId };
    const data = { request: fresh, token: again, delegated: { ...delegated, prior: request } };
    await writer.writePendingRequests([data]);
    const staleToken = { ...again, id: generateOpaqueClientAccessToken() };
    await expect(
      writer.writePendingRequests([{ ...data, token: staleToken }]),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await tokenRepository.findById(staleToken.id)).toBeNull();
    expect((await tokenRepository.findById(token.id))?.roundId).toEqual(request.roundId);
    expect((await tokenRepository.findById(again.id))?.roundId).toEqual(fresh.roundId);
    await prismaClient.managementGrant.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });
    await expect(
      writer.writePendingRequests([
        { request, token, delegated: { ...delegated, prior: request } },
      ]),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it("serializes concurrent first requests and refuses a stale console resend", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const { agentId } = await createAgent();
    await prismaClient.agentIdentity.create({ data: { agentId, userId: owner.id } });
    const first = ClientAgentAccessRequest.create({ clientId: client.id, agentId, retryCount: 0 });
    const write = (
      request: ClientAgentAccessRequest,
      expectedPrior: ClientAgentAccessRequest | null,
    ): Promise<void> =>
      writer.writePendingRequests([
        {
          request,
          expectedOwnerId: owner.id,
          expectedPrior,
          token: {
            id: generateOpaqueClientAccessToken(),
            requestId: request.id,
            roundId: request.roundId,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 60000),
          },
        },
      ]);
    const results = await Promise.allSettled([write(first, null), write(first, null)]);
    expect(results.map((row) => row.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((row) => row.status === "rejected")?.reason).toMatchObject({
      statusCode: 409,
    });
    const next = new ClientAgentAccessRequest({
      ...first,
      revision: first.revision + 1,
      requestedAt: new Date(),
    });
    await write(next, first);
    await expect(write(next, first)).rejects.toMatchObject({ statusCode: 409 });
    await prismaClient.clientAgentAccessRequest.update({
      where: { id: first.id },
      data: { status: "rejected", decidedAt: new Date() },
    });
    await expect(write(next, next)).rejects.toMatchObject({ statusCode: 409 });
    const stored = await prismaClient.clientAgentAccessRequest.findUnique({
      where: { id: first.id },
    });
    expect(stored).toMatchObject({ status: "rejected", revision: next.revision });
  });

  it("writes request and token in a single transaction", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const agent = await createAgent();

    const request = ClientAgentAccessRequest.create({
      clientId: client.id,
      agentId: agent.agentId,
      retryCount: 0,
    });
    createdRequestIds.add(request.id);

    const token = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: request.roundId,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      createdAt: new Date(),
    };

    await writer.writePendingRequests([{ request, token }]);

    const savedRequest = await prismaClient.clientAgentAccessRequest.findUnique({
      where: { id: request.id },
    });
    expect(savedRequest).not.toBeNull();
    expect(savedRequest?.clientId).toBe(client.id);
    expect(savedRequest?.agentId).toBe(agent.agentId);
    expect(savedRequest?.status).toBe("pending");
    expect(savedRequest?.retryCount).toBe(0);

    const savedToken = await tokenRepository.findById(token.id);
    expect(savedToken).not.toBeNull();
    expect(savedToken?.requestId).toBe(request.id);
  });

  it("preserves approval links from prior rounds when the request id is reused", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const agent = await createAgent();
    const request = ClientAgentAccessRequest.create({
      clientId: client.id,
      agentId: agent.agentId,
      retryCount: 0,
    });
    const token = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: request.roundId,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };
    await writer.writePendingRequests([{ request, token }]);
    const next = new ClientAgentAccessRequest({
      ...request,
      revision: request.revision + 1,
      roundId: randomUUID(),
      publicRef: randomUUID(),
    });
    const fresh = { ...token, id: generateOpaqueClientAccessToken(), roundId: next.roundId };
    await writer.writePendingRequests([{ request: next, token: fresh }]);
    expect((await tokenRepository.findById(token.id))?.roundId).toEqual(request.roundId);
    expect((await tokenRepository.findById(fresh.id))?.roundId).toEqual(next.roundId);
  });

  it("persists retryCount correctly when non-zero", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const agent = await createAgent();

    const request = ClientAgentAccessRequest.create({
      clientId: client.id,
      agentId: agent.agentId,
      retryCount: 2,
    });
    createdRequestIds.add(request.id);

    const token = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: request.roundId,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      createdAt: new Date(),
    };

    await writer.writePendingRequests([{ request, token }]);

    const saved = await prismaClient.clientAgentAccessRequest.findUnique({
      where: { id: request.id },
    });
    expect(saved?.retryCount).toBe(2);
  });

  it("updates retryCount on upsert when request already exists", async () => {
    const owner = await createUser();
    const client = await createClient(owner.id);
    const agent = await createAgent();

    const request = ClientAgentAccessRequest.create({
      clientId: client.id,
      agentId: agent.agentId,
      retryCount: 1,
    });
    createdRequestIds.add(request.id);

    const firstToken = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: request.roundId,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      createdAt: new Date(),
    };
    await writer.writePendingRequests([{ request, token: firstToken }]);

    const reopened = new ClientAgentAccessRequest({
      ...request,
      retryCount: 2,
      requestedAt: new Date(),
      updatedAt: new Date(),
    });
    const secondToken = {
      id: generateOpaqueClientAccessToken(),
      requestId: request.id,
      roundId: reopened.roundId,
      expiresAt: new Date(Date.now() + 7200 * 1000),
      createdAt: new Date(),
    };
    await writer.writePendingRequests([{ request: reopened, token: secondToken }]);

    const saved = await prismaClient.clientAgentAccessRequest.findUnique({
      where: { id: request.id },
    });
    expect(saved?.retryCount).toBe(2);

    const updatedToken = await tokenRepository.findById(secondToken.id);
    expect(updatedToken).not.toBeNull();
  });

  it("is a no-op when called with an empty array", async () => {
    await expect(writer.writePendingRequests([])).resolves.toBeUndefined();
  });
});
