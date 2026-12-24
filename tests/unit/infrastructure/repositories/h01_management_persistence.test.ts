import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ManagementAttempt } from "../../../../src/domain/entities/management_attempt.entity";
import { ManagementGrant } from "../../../../src/domain/entities/management_grant.entity";
import type { AppError } from "../../../../src/shared/errors/app_error";
import { InMemoryManagementAttemptRepository } from "../../../../src/infrastructure/repositories/in_memory_management_attempt.repository";
import { InMemoryManagementGrantRepository } from "../../../../src/infrastructure/repositories/in_memory_management_grant.repository";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const pendingAttempt = (id: string, userId: string, hash = HASH_A): ManagementAttempt =>
  new ManagementAttempt({
    id,
    principalType: "user",
    userId,
    action: "request_access",
    targetType: "agent",
    targetId: "agent-1",
    contentHash: hash,
    status: "pending",
    createdAt: new Date(),
  });

const activeGrant = (id: string, userId: string, proofHash = HASH_A): ManagementGrant =>
  new ManagementGrant({
    id,
    principalType: "user",
    userId,
    profile: "owner",
    origin: "hub:h01",
    proofHash,
    actions: ["read"],
    agentIds: ["agent-1"],
    personaId: null,
    authorityVersionAtIssue: 1,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    createdAt: new Date(),
  });

describe("H01 in-memory management persistence", () => {
  it("rejects a second pending attempt with the same actor, action, target and content", async () => {
    const repo = new InMemoryManagementAttemptRepository();
    const userId = randomUUID();
    await repo.save(pendingAttempt(randomUUID(), userId));
    await expect(repo.save(pendingAttempt(randomUUID(), userId))).rejects.toMatchObject({
      code: "CONFLICT",
    } satisfies Partial<AppError>);
  });

  it("allows the same pending uniqueness key after the first attempt expires and is cleaned", async () => {
    const repo = new InMemoryManagementAttemptRepository();
    const userId = randomUUID();
    const first = new ManagementAttempt({
      ...pendingAttempt(randomUUID(), userId),
      expiresAt: new Date(1),
    });
    await repo.save(first);
    expect(await repo.deleteExpired(new Date())).toBe(1);
    await expect(repo.save(pendingAttempt(randomUUID(), userId))).resolves.toBeUndefined();
  });

  it("rejects a second active grant with the same principal proof", async () => {
    const repo = new InMemoryManagementGrantRepository();
    const userId = randomUUID();
    await repo.save(activeGrant(randomUUID(), userId));
    await expect(repo.save(activeGrant(randomUUID(), userId))).rejects.toMatchObject({
      code: "CONFLICT",
    } satisfies Partial<AppError>);
  });

  it("rejects a second active grant with the same proof for another principal", async () => {
    const repo = new InMemoryManagementGrantRepository();
    await repo.save(activeGrant(randomUUID(), randomUUID()));
    await expect(repo.save(activeGrant(randomUUID(), randomUUID()))).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("allows a new grant with the same proof after revocation", async () => {
    const repo = new InMemoryManagementGrantRepository();
    const userId = randomUUID();
    const firstId = randomUUID();
    await repo.save(activeGrant(firstId, userId, HASH_A));
    await repo.revoke(firstId, userId, new Date());
    await expect(repo.save(activeGrant(randomUUID(), userId, HASH_A))).resolves.toBeUndefined();
    await expect(repo.save(activeGrant(randomUUID(), userId, HASH_B))).resolves.toBeUndefined();
  });
});
