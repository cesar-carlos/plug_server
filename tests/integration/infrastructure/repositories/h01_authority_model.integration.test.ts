import { randomUUID } from "node:crypto";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AccountStatusRevision } from "../../../../src/domain/entities/account_status_revision.entity";
import { ManagementAttempt } from "../../../../src/domain/entities/management_attempt.entity";
import { ManagementGrant } from "../../../../src/domain/entities/management_grant.entity";
import { prismaClient } from "../../../../src/infrastructure/database/prisma/client";
import { PrismaAccountStatusRevisionRepository } from "../../../../src/infrastructure/repositories/prisma_account_status_revision.repository";
import { PrismaManagementAttemptRepository } from "../../../../src/infrastructure/repositories/prisma_management_attempt.repository";
import { PrismaManagementGrantRepository } from "../../../../src/infrastructure/repositories/prisma_management_grant.repository";
import { PrismaUserRepository } from "../../../../src/infrastructure/repositories/prisma_user.repository";
import { User } from "../../../../src/domain/entities/user.entity";
import {
  blockUserAccount,
  reactivateUserAccount,
} from "../../../../src/domain/policies/account_authority.policy";
import { deletePrismaTestPrincipals } from "../../../helpers/prisma_test_principal_cleanup";
import { AppError } from "../../../../src/shared/errors/app_error";

describe("H01 Prisma authority model", () => {
  const users = new PrismaUserRepository();
  const revisions = new PrismaAccountStatusRevisionRepository();
  const attempts = new PrismaManagementAttemptRepository();
  const grants = new PrismaManagementGrantRepository();
  const createdUserIds = new Set<string>();
  let databaseAvailable = false;

  beforeAll(async () => {
    try {
      await prismaClient.$queryRaw<Array<{ ok: number }>>`SELECT 1::int AS ok`;
      databaseAvailable = true;
    } catch {
      databaseAvailable = false;
    }
  });

  afterEach(async () => {
    if (!databaseAvailable) {
      return;
    }
    await deletePrismaTestPrincipals({ userIds: Array.from(createdUserIds) });
    createdUserIds.clear();
  });

  const createActiveUser = async (): Promise<User> => {
    const user = User.create({
      email: `h01-auth-${randomUUID().slice(0, 8)}@test.com`,
      passwordHash: "hash",
      role: "admin",
      status: "active",
    });
    await users.save(user);
    createdUserIds.add(user.id);
    return user;
  };

  it("persists the authority fence, refuses pending reactivation and unique pending attempts", async ({
    skip,
  }) => {
    if (!databaseAvailable) {
      skip("PostgreSQL with management migrations required");
    }

    const user = await createActiveUser();
    const blocked = blockUserAccount(user);
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) {
      return;
    }
    await users.save(blocked.value);
    await revisions.append(
      AccountStatusRevision.create({
        principalType: "user",
        userId: user.id,
        fromStatus: "active",
        toStatus: "blocked",
        blockedFromStatus: "active",
        authorityVersion: blocked.value.authorityVersion,
        reason: "block",
      }),
    );

    const snapshot = await users.findActiveSnapshotById(user.id);
    expect(snapshot?.authorityVersion).toBe(2);
    expect(snapshot?.status).toBe("blocked");

    const restored = reactivateUserAccount(blocked.value);
    expect(restored.ok).toBe(true);
    if (!restored.ok) {
      return;
    }
    await users.save(restored.value);

    const pendingBlocked = User.copy(restored.value, {
      status: "blocked",
      blockedFromStatus: "pending",
      authorityVersion: restored.value.authorityVersion + 1,
    });
    await users.save(pendingBlocked);
    expect(reactivateUserAccount(pendingBlocked).ok).toBe(false);

    const hash = "c".repeat(64);
    const first = new ManagementAttempt({
      id: randomUUID(),
      principalType: "user",
      userId: user.id,
      action: "request_access",
      targetType: "agent",
      targetId: "agent-1",
      contentHash: hash,
      status: "pending",
      createdAt: new Date(),
    });
    await attempts.save(first);
    await expect(
      attempts.save(
        new ManagementAttempt({
          ...first,
          id: randomUUID(),
        }),
      ),
    ).rejects.toBeInstanceOf(AppError);

    const grant = new ManagementGrant({
      id: randomUUID(),
      principalType: "user",
      userId: user.id,
      profile: "admin",
      origin: "hub:h01",
      proofHash: hash,
      actions: ["manage"],
      agentIds: null,
      personaId: null,
      authorityVersionAtIssue: pendingBlocked.authorityVersion,
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      createdAt: new Date(),
    });
    await grants.save(grant);
    await expect(
      grants.save(
        new ManagementGrant({
          ...grant,
          id: randomUUID(),
        }),
      ),
    ).rejects.toBeInstanceOf(AppError);
  });
});
