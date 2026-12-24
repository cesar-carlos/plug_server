import { randomUUID } from "node:crypto";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ManagementGrant } from "../../../../src/domain/entities/management_grant.entity";
import { prismaClient } from "../../../../src/infrastructure/database/prisma/client";
import { PrismaManagementGrantRepository } from "../../../../src/infrastructure/repositories/prisma_management_grant.repository";
import { PrismaUserRepository } from "../../../../src/infrastructure/repositories/prisma_user.repository";
import { User } from "../../../../src/domain/entities/user.entity";
import { deletePrismaTestPrincipals } from "../../../helpers/prisma_test_principal_cleanup";
import { AppError } from "../../../../src/shared/errors/app_error";

describe("H03 Prisma management grants", () => {
  const users = new PrismaUserRepository();
  const grants = new PrismaManagementGrantRepository();
  const createdUserIds = new Set<string>();
  let databaseAvailable = false;
  let grantsTableAvailable = false;

  beforeAll(async () => {
    try {
      await prismaClient.$queryRaw<Array<{ ok: number }>>`SELECT 1::int AS ok`;
      databaseAvailable = true;
    } catch {
      databaseAvailable = false;
      return;
    }
    try {
      await prismaClient.$queryRaw`SELECT 1 FROM "management_grants" LIMIT 1`;
      grantsTableAvailable = true;
    } catch {
      grantsTableAvailable = false;
    }
  });

  afterEach(async () => {
    if (!databaseAvailable || !grantsTableAvailable) {
      return;
    }
    const userIds = Array.from(createdUserIds);
    if (userIds.length > 0) {
      const rows = await prismaClient.managementGrant.findMany({
        where: { userId: { in: userIds } },
        select: { id: true },
      });
      const grantIds = rows.map((row) => row.id);
      if (grantIds.length > 0) {
        await prismaClient.managementGrantRevocation.deleteMany({
          where: { grantId: { in: grantIds } },
        });
        await prismaClient.managementGrant.deleteMany({ where: { id: { in: grantIds } } });
      }
    }
    await deletePrismaTestPrincipals({ userIds });
    createdUserIds.clear();
  });

  it("persists uniqueness of an active proof and allows reuse after revoke", async ({ skip }) => {
    if (!databaseAvailable || !grantsTableAvailable) {
      skip("PostgreSQL with management migrations required");
    }

    const user = User.create({
      email: `h03-grant-${randomUUID().slice(0, 8)}@test.com`,
      passwordHash: "hash",
      role: "user",
      status: "active",
    });
    await users.save(user);
    createdUserIds.add(user.id);

    const proofHash = "d".repeat(64);
    const first = new ManagementGrant({
      id: randomUUID(),
      principalType: "user",
      userId: user.id,
      profile: "owner",
      origin: "https://mcp.example.test",
      proofHash,
      actions: ["consultar"],
      agentIds: ["agent-1"],
      personaId: null,
      authorityVersionAtIssue: 1,
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      createdAt: new Date(),
    });
    await grants.save(first);
    await expect(
      grants.save(
        new ManagementGrant({
          ...first,
          id: randomUUID(),
        }),
      ),
    ).rejects.toBeInstanceOf(AppError);

    const other = User.create({
      email: `other-${randomUUID()}@test.com`,
      passwordHash: "hash",
      role: "user",
      status: "active",
    });
    await users.save(other);
    createdUserIds.add(other.id);
    await expect(
      grants.save(new ManagementGrant({ ...first, id: randomUUID(), userId: other.id })),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await grants.revoke(first.id, user.id, new Date());
    await expect(
      grants.save(
        new ManagementGrant({
          ...first,
          id: randomUUID(),
        }),
      ),
    ).resolves.toBeUndefined();

    const issue = {
      attemptId: randomUUID(),
      contentHash: "a".repeat(64),
      credentialsUpdatedAt: Date.now(),
      bindingRevision: 3,
    };
    const durable = new ManagementGrant({
      ...first,
      proofHash: "e".repeat(64),
      id: randomUUID(),
      issue,
    });
    await grants.save(durable);
    const otherReplica = new PrismaManagementGrantRepository();
    expect((await otherReplica.findByAttemptId(issue.attemptId))?.issue).toEqual(issue);
    await expect(
      otherReplica.save(
        new ManagementGrant({ ...durable, proofHash: "f".repeat(64), id: randomUUID() }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const active = await grants.findActiveByProofHash(proofHash);
    expect(active?.userId).toBe(user.id);
    expect(active?.revokedAt).toBeNull();
  });
});
