import { matchesAccessSnapshot } from "../../domain/ports/pending_client_agent_access_writer.port";
import { conflict, forbidden } from "../../shared/errors/http_errors";
import type { ClientAgentAccessRequestStatus as PrismaClientAgentAccessRequestStatus } from "@prisma/client";

import type { ClientAgentAccessRequest } from "../../domain/entities/client_agent_access_request.entity";
import type {
  IPendingClientAgentAccessWriter,
  PendingClientAgentAccessWriteItem,
} from "../../domain/ports/pending_client_agent_access_writer.port";
import { prismaClient } from "../database/prisma/client";

const byPairThenId = (
  left: { readonly request: ClientAgentAccessRequest },
  right: { readonly request: ClientAgentAccessRequest },
): number => {
  const client = left.request.clientId.localeCompare(right.request.clientId);
  if (client !== 0) {
    return client;
  }
  const agent = left.request.agentId.localeCompare(right.request.agentId);
  if (agent !== 0) {
    return agent;
  }
  return left.request.id.localeCompare(right.request.id);
};

export class PrismaPendingClientAgentAccessWriter implements IPendingClientAgentAccessWriter {
  async writePendingRequests(
    items: ReadonlyArray<PendingClientAgentAccessWriteItem>,
  ): Promise<void> {
    if (items.length === 0) {
      return;
    }
    const ordered = [...items].sort(byPairThenId);
    await prismaClient.$transaction(async (tx) => {
      for (const {
        request,
        token,
        attempt,
        notificationIntent,
        delegated,
        expectedOwnerId,
        expectedPrior,
      } of ordered) {
        // MANAGEMENT_LOCK_ORDER: client → agent_identity → access_request → grant (delegated only) → attempt → intent
        await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${request.clientId} FOR UPDATE`;
        await tx.$queryRaw`
          SELECT 1 FROM agent_identities WHERE agent_id = ${request.agentId} FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT 1 FROM client_agent_access_requests
          WHERE client_id = ${request.clientId} AND agent_id = ${request.agentId}
          FOR UPDATE
        `;

        // A transfer must also invalidate a request prepared before the lock was acquired.
        if (
          expectedOwnerId &&
          !(await tx.agentIdentity.findFirst({
            where: {
              agentId: request.agentId,
              userId: expectedOwnerId,
              agent: { status: "active" },
            },
            select: { agentId: true },
          }))
        )
          throw conflict("Access request unavailable");
        if (delegated) {
          const { clientId, agentId } = request;
          await tx.$queryRaw`SELECT 1 FROM management_grants WHERE id=${delegated.grantId} FOR UPDATE`;
          const grant = await tx.managementGrant.findUnique({
            where: { id: delegated.grantId },
            select: {
              clientId: true,
              revokedAt: true,
              expiresAt: true,
              credentialsAtIssue: true,
              authorityVersionAtIssue: true,
              revocation: { select: { id: true } },
            },
          });
          const client = await tx.client.findUnique({
            where: { id: clientId },
            select: { status: true, authorityVersion: true, credentialsUpdatedAt: true },
          });
          const owner = await tx.agentIdentity.findUnique({
            where: { agentId },
            select: { userId: true, agent: { select: { status: true } } },
          });
          if (
            !grant ||
            grant.clientId !== clientId ||
            grant.revocation ||
            grant.revokedAt ||
            grant.expiresAt.getTime() <= Date.now() ||
            client?.status !== "active" ||
            grant.authorityVersionAtIssue !== client.authorityVersion ||
            grant.credentialsAtIssue?.getTime() !== client.credentialsUpdatedAt.getTime()
          )
            throw forbidden();
          if (owner?.userId !== delegated.ownerId || owner.agent.status !== "active")
            throw conflict("Access request unavailable");
        }
        const guard = delegated ? delegated.prior : expectedPrior;
        if (guard !== undefined) {
          const { clientId, agentId } = request;
          const prior = await tx.clientAgentAccessRequest.findUnique({
            where: { clientId_agentId: { clientId, agentId } },
            select: { id: true, status: true, revision: true, requestedAt: true },
          });
          const approved = await tx.clientAgentAccess.findFirst({
            where: { clientId, agentId },
            select: { agentId: true },
          });
          if (approved || !matchesAccessSnapshot(guard, prior))
            throw conflict("Access request unavailable");
        }
        const upserted = await tx.clientAgentAccessRequest.upsert({
          where: {
            clientId_agentId: {
              clientId: request.clientId,
              agentId: request.agentId,
            },
          },
          create: {
            id: request.id,
            clientId: request.clientId,
            agentId: request.agentId,
            status: request.status as PrismaClientAgentAccessRequestStatus,
            requestedAt: request.requestedAt,
            ...(request.decidedAt !== undefined ? { decidedAt: request.decidedAt } : {}),
            ...(request.decisionReason !== undefined
              ? { decisionReason: request.decisionReason }
              : {}),
            retryCount: request.retryCount,
            revision: request.revision,
            roundId: request.roundId,
            publicRef: request.publicRef,
            createdAt: request.createdAt,
            updatedAt: request.updatedAt,
          },
          update: {
            status: request.status as PrismaClientAgentAccessRequestStatus,
            requestedAt: request.requestedAt,
            decidedAt: request.decidedAt ?? null,
            decisionReason: request.decisionReason ?? null,
            retryCount: request.retryCount,
            revision: request.revision,
            roundId: request.roundId,
            publicRef: request.publicRef,
            updatedAt: request.updatedAt,
          },
        });
        await tx.clientAgentAccessApprovalToken.upsert({
          where: {
            requestId_roundId: {
              requestId: upserted.id,
              roundId: token.roundId,
            },
          },
          create: {
            id: token.id,
            requestId: upserted.id,
            roundId: token.roundId,
            expiresAt: token.expiresAt,
            createdAt: token.createdAt,
          },
          update: {
            id: token.id,
            expiresAt: token.expiresAt,
          },
        });
        if (attempt !== undefined) {
          await tx.managementAttempt.upsert({
            where: { id: attempt.id },
            create: {
              id: attempt.id,
              principalType: attempt.principalType,
              userId: attempt.userId ?? null,
              clientId: attempt.clientId ?? request.clientId,
              action: attempt.action,
              targetType: attempt.targetType,
              targetId: attempt.targetId ?? request.agentId,
              requestId: upserted.id,
              expectedRevision: attempt.expectedRevision ?? request.revision,
              contentHash: attempt.contentHash,
              status: attempt.status,
              createdAt: attempt.createdAt,
              expiresAt: attempt.expiresAt ?? null,
            },
            update: {},
          });
        }
        if (notificationIntent !== undefined) {
          await tx.managementNotificationIntent.upsert({
            where: { transitionKey: notificationIntent.transitionKey },
            create: {
              id: notificationIntent.id,
              transitionKey: notificationIntent.transitionKey,
              requestId: upserted.id,
              roundId: notificationIntent.roundId ?? request.roundId,
              fromStatus: notificationIntent.fromStatus ?? null,
              toStatus: notificationIntent.toStatus,
              createdAt: notificationIntent.createdAt,
              expiresAt: notificationIntent.expiresAt ?? null,
            },
            update: {},
          });
        }
      }
    });
  }
}
