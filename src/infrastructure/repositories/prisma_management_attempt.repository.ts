import { Prisma } from "@prisma/client";

import { ManagementAttempt } from "../../domain/entities/management_attempt.entity";
import type { ManagementPrincipalType } from "../../domain/entities/account_status_revision.entity";
import type { IManagementAttemptRepository } from "../../domain/repositories/management_attempt.repository.interface";
import { conflict } from "../../shared/errors/http_errors";
import { prismaClient } from "../database/prisma/client";

export class PrismaManagementAttemptRepository implements IManagementAttemptRepository {
  async findById(id: string): Promise<ManagementAttempt | null> {
    const row = await prismaClient.managementAttempt.findUnique({ where: { id } });
    return row ? this.toDomain(row) : null;
  }

  async save(attempt: ManagementAttempt, exclusive = false): Promise<void> {
    const existing = await prismaClient.managementAttempt.findUnique({ where: { id: attempt.id } });
    if (existing) {
      if (exclusive) throw conflict("Management attempt already exists");
      if (existing.action !== attempt.action || existing.contentHash !== attempt.contentHash) {
        throw conflict("Management attempt content does not match");
      }
      return;
    }
    try {
      await prismaClient.managementAttempt.create({
        data: {
          id: attempt.id,
          principalType: attempt.principalType,
          userId: attempt.userId ?? null,
          clientId: attempt.clientId ?? null,
          action: attempt.action,
          targetType: attempt.targetType,
          targetId: attempt.targetId ?? null,
          requestId: attempt.requestId ?? null,
          expectedRevision: attempt.expectedRevision ?? null,
          contentHash: attempt.contentHash,
          status: attempt.status,
          createdAt: attempt.createdAt,
          expiresAt: attempt.expiresAt ?? null,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw conflict("Management attempt already exists");
      }
      throw error;
    }
  }

  async deleteExpired(now: Date): Promise<number> {
    const result = await prismaClient.managementAttempt.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return result.count;
  }

  private toDomain(row: {
    readonly id: string;
    readonly principalType: ManagementPrincipalType;
    readonly userId: string | null;
    readonly clientId: string | null;
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string | null;
    readonly requestId: string | null;
    readonly expectedRevision: number | null;
    readonly contentHash: string;
    readonly status: string;
    readonly createdAt: Date;
    readonly expiresAt: Date | null;
  }): ManagementAttempt {
    return new ManagementAttempt({
      id: row.id,
      principalType: row.principalType,
      action: row.action,
      targetType: row.targetType,
      contentHash: row.contentHash,
      status: row.status,
      createdAt: row.createdAt,
      ...(row.userId != null ? { userId: row.userId } : {}),
      ...(row.clientId != null ? { clientId: row.clientId } : {}),
      ...(row.targetId != null ? { targetId: row.targetId } : {}),
      ...(row.requestId != null ? { requestId: row.requestId } : {}),
      ...(row.expectedRevision != null ? { expectedRevision: row.expectedRevision } : {}),
      ...(row.expiresAt != null ? { expiresAt: row.expiresAt } : {}),
    });
  }
}
