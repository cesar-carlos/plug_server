import { Prisma } from "@prisma/client";

import type { ManagementPrincipalType } from "../../domain/entities/account_status_revision.entity";
import {
  ManagementGrant,
  type ManagementGrantProfile,
  ManagementNotificationIntent,
} from "../../domain/entities/management_grant.entity";
import type {
  IManagementGrantRepository,
  IManagementNotificationIntentRepository,
} from "../../domain/repositories/management_grant.repository.interface";
import { conflict } from "../../shared/errors/http_errors";
import { prismaClient } from "../database/prisma/client";

const asStringArray = (value: unknown): readonly string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
};

export class PrismaManagementGrantRepository implements IManagementGrantRepository {
  async findById(id: string): Promise<ManagementGrant | null> {
    const row = await prismaClient.managementGrant.findUnique({ where: { id } });
    return row ? this.toDomain(row) : null;
  }

  async findByAttemptId(attemptId: string): Promise<ManagementGrant | null> {
    const row = await prismaClient.managementGrant.findUnique({
      where: { issueAttemptId: attemptId },
    });
    return row ? this.toDomain(row) : null;
  }
  async findActiveByProofHash(proofHash: string): Promise<ManagementGrant | null> {
    const row = await prismaClient.managementGrant.findFirst({
      where: { proofHash, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return row ? this.toDomain(row) : null;
  }

  async listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly ManagementGrant[]> {
    const rows = await prismaClient.managementGrant.findMany({
      where:
        principalType === "user"
          ? { principalType, userId: principalId }
          : { principalType, clientId: principalId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => this.toDomain(row));
  }

  async save(grant: ManagementGrant): Promise<void> {
    try {
      await prismaClient.managementGrant.create({
        data: {
          id: grant.id,
          principalType: grant.principalType,
          userId: grant.userId ?? null,
          clientId: grant.clientId ?? null,
          profile: grant.profile,
          origin: grant.origin,
          proofHash: grant.proofHash,
          ...(grant.issue
            ? {
                issueAttemptId: grant.issue.attemptId,
                issueContentHash: grant.issue.contentHash,
                credentialsAtIssue: new Date(grant.issue.credentialsUpdatedAt),
                bindingRevision: grant.issue.bindingRevision,
              }
            : {}),
          actions: [...grant.actions],
          ...(grant.agentIds === null
            ? { agentIds: Prisma.JsonNull }
            : { agentIds: [...grant.agentIds] }),
          personaId: grant.personaId,
          authorityVersionAtIssue: grant.authorityVersionAtIssue,
          expiresAt: grant.expiresAt,
          revokedAt: grant.revokedAt,
          createdAt: grant.createdAt,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw conflict("Management grant proof already exists");
      }
      throw error;
    }
  }

  async revoke(
    grantId: string,
    actorUserId: string | undefined,
    at: Date,
  ): Promise<ManagementGrant | null> {
    return prismaClient.$transaction(async (tx) => {
      const existing = await tx.managementGrant.findUnique({ where: { id: grantId } });
      if (!existing) {
        return null;
      }
      if (existing.revokedAt !== null) {
        return this.toDomain(existing);
      }
      const updated = await tx.managementGrant.update({
        where: { id: grantId },
        data: { revokedAt: at },
      });
      await tx.managementGrantRevocation.create({
        data: {
          grantId,
          actorUserId: actorUserId ?? null,
          createdAt: at,
        },
      });
      return this.toDomain(updated);
    });
  }

  private toDomain(row: {
    readonly id: string;
    readonly principalType: ManagementPrincipalType;
    readonly userId: string | null;
    readonly clientId: string | null;
    readonly profile: ManagementGrantProfile;
    readonly origin: string;
    readonly issueAttemptId: string | null;
    readonly issueContentHash: string | null;
    readonly credentialsAtIssue: Date | null;
    readonly bindingRevision: number | null;
    readonly proofHash: string;
    readonly actions: unknown;
    readonly agentIds: unknown;
    readonly personaId: string | null;
    readonly authorityVersionAtIssue: number;
    readonly expiresAt: Date;
    readonly revokedAt: Date | null;
    readonly createdAt: Date;
  }): ManagementGrant {
    return new ManagementGrant({
      id: row.id,
      principalType: row.principalType,
      profile: row.profile,
      origin: row.origin,
      proofHash: row.proofHash,
      ...(row.issueAttemptId &&
      row.issueContentHash &&
      row.credentialsAtIssue &&
      row.bindingRevision
        ? {
            issue: {
              attemptId: row.issueAttemptId,
              contentHash: row.issueContentHash,
              credentialsUpdatedAt: row.credentialsAtIssue.getTime(),
              bindingRevision: row.bindingRevision,
            },
          }
        : {}),
      actions: asStringArray(row.actions),
      agentIds: row.agentIds == null ? null : [...asStringArray(row.agentIds)],
      personaId: row.personaId,
      authorityVersionAtIssue: row.authorityVersionAtIssue,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
      ...(row.userId != null ? { userId: row.userId } : {}),
      ...(row.clientId != null ? { clientId: row.clientId } : {}),
    });
  }
}

export class PrismaManagementNotificationIntentRepository implements IManagementNotificationIntentRepository {
  async findByTransitionKey(transitionKey: string): Promise<ManagementNotificationIntent | null> {
    const row = await prismaClient.managementNotificationIntent.findUnique({
      where: { transitionKey },
    });
    return row ? this.toIntent(row) : null;
  }

  async save(intent: ManagementNotificationIntent): Promise<void> {
    await prismaClient.managementNotificationIntent.upsert({
      where: { transitionKey: intent.transitionKey },
      create: {
        id: intent.id,
        transitionKey: intent.transitionKey,
        requestId: intent.requestId ?? null,
        roundId: intent.roundId ?? null,
        fromStatus: intent.fromStatus ?? null,
        toStatus: intent.toStatus,
        createdAt: intent.createdAt,
        expiresAt: intent.expiresAt ?? null,
      },
      update: {},
    });
  }

  async deleteExpired(now: Date): Promise<number> {
    const result = await prismaClient.managementNotificationIntent.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return result.count;
  }

  private toIntent(row: {
    readonly id: string;
    readonly transitionKey: string;
    readonly requestId: string | null;
    readonly roundId: string | null;
    readonly fromStatus: string | null;
    readonly toStatus: string;
    readonly createdAt: Date;
    readonly expiresAt: Date | null;
  }): ManagementNotificationIntent {
    return new ManagementNotificationIntent({
      id: row.id,
      transitionKey: row.transitionKey,
      toStatus: row.toStatus,
      createdAt: row.createdAt,
      ...(row.requestId != null ? { requestId: row.requestId } : {}),
      ...(row.roundId != null ? { roundId: row.roundId } : {}),
      ...(row.fromStatus != null ? { fromStatus: row.fromStatus } : {}),
      ...(row.expiresAt != null ? { expiresAt: row.expiresAt } : {}),
    });
  }
}
