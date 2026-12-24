import {
  AccountStatusRevision,
  type AccountStatusRevisionReason,
  type ManagementPrincipalType,
} from "../../domain/entities/account_status_revision.entity";
import type { IAccountStatusRevisionRepository } from "../../domain/repositories/account_status_revision.repository.interface";
import { prismaClient } from "../database/prisma/client";

export class PrismaAccountStatusRevisionRepository implements IAccountStatusRevisionRepository {
  async append(revision: AccountStatusRevision): Promise<void> {
    await prismaClient.accountStatusRevision.create({
      data: {
        id: revision.id,
        principalType: revision.principalType,
        userId: revision.userId ?? null,
        clientId: revision.clientId ?? null,
        fromStatus: revision.fromStatus,
        toStatus: revision.toStatus,
        blockedFromStatus: revision.blockedFromStatus ?? null,
        authorityVersion: revision.authorityVersion,
        actorUserId: revision.actorUserId ?? null,
        reason: revision.reason,
        createdAt: revision.createdAt,
      },
    });
  }

  async listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly AccountStatusRevision[]> {
    const rows = await prismaClient.accountStatusRevision.findMany({
      where:
        principalType === "user"
          ? { principalType, userId: principalId }
          : { principalType, clientId: principalId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(
      (row) =>
        new AccountStatusRevision({
          id: row.id,
          principalType: row.principalType,
          fromStatus: row.fromStatus,
          toStatus: row.toStatus,
          authorityVersion: row.authorityVersion,
          reason: row.reason as AccountStatusRevisionReason,
          createdAt: row.createdAt,
          ...(row.userId != null ? { userId: row.userId } : {}),
          ...(row.clientId != null ? { clientId: row.clientId } : {}),
          ...(row.blockedFromStatus != null ? { blockedFromStatus: row.blockedFromStatus } : {}),
          ...(row.actorUserId != null ? { actorUserId: row.actorUserId } : {}),
        }),
    );
  }
}
