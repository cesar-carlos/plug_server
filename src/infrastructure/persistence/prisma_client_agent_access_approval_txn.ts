import { randomUUID } from "node:crypto";

import { enqueuePwaDeliveries } from "./enqueue_pwa_deliveries";
import type {
  ClientAgentAccessApproveTxnInput,
  ClientAgentAccessRejectTxnInput,
  ClientAgentAccessRevokeTxnInput,
  IClientAgentAccessApprovalTxn,
} from "../../domain/ports/client_agent_access_approval_txn.port";
import { prismaClient } from "../database/prisma/client";
import { runPrismaTransactionWithRetry } from "./prisma_transaction_retry";

const pendingRoundWhere = (
  requestId: string,
  guard: { readonly expectedRevision?: number; readonly roundId?: string },
): {
  readonly id: string;
  readonly status: "pending";
  readonly revision?: number;
  readonly roundId?: string;
} => ({
  id: requestId,
  status: "pending",
  ...(guard.expectedRevision !== undefined ? { revision: guard.expectedRevision } : {}),
  ...(guard.roundId !== undefined ? { roundId: guard.roundId } : {}),
});

const writeDecisionIntent = async (
  tx: {
    managementNotificationIntent: {
      upsert: (args: {
        where: { transitionKey: string };
        create: {
          id: string;
          transitionKey: string;
          requestId: string;
          roundId: string | null;
          fromStatus: string | null;
          toStatus: string;
          createdAt: Date;
        };
        update: Record<string, never>;
      }) => Promise<unknown>;
    };
  },
  input: {
    readonly requestId: string;
    readonly roundId?: string;
    readonly transitionKey?: string;
    readonly toStatus: string;
  },
): Promise<void> => {
  if (input.transitionKey === undefined) {
    return;
  }
  await tx.managementNotificationIntent.upsert({
    where: { transitionKey: input.transitionKey },
    create: {
      id: randomUUID(),
      transitionKey: input.transitionKey,
      requestId: input.requestId,
      roundId: input.roundId ?? null,
      fromStatus: "pending",
      toStatus: input.toStatus,
      createdAt: new Date(),
    },
    update: {},
  });
};

export class PrismaClientAgentAccessApprovalTxn implements IClientAgentAccessApprovalTxn {
  async approvePendingAndGrantAccess(input: ClientAgentAccessApproveTxnInput): Promise<boolean> {
    return runPrismaTransactionWithRetry("client_agent_access_approve", () =>
      prismaClient.$transaction(async (tx) => {
        const updated = await tx.clientAgentAccessRequest.updateMany({
          where: pendingRoundWhere(input.requestId, input),
          data: {
            status: "approved",
            decidedAt: input.approvedAt,
            decisionReason: null,
          },
        });
        if (updated.count !== 1) {
          return false;
        }

        await tx.clientAgentAccess.upsert({
          where: {
            clientId_agentId: {
              clientId: input.clientId,
              agentId: input.agentId,
            },
          },
          create: {
            clientId: input.clientId,
            agentId: input.agentId,
            approvedAt: input.approvedAt,
          },
          update: {
            approvedAt: input.approvedAt,
          },
        });

        if (input.consumeTokenId !== undefined) {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { id: input.consumeTokenId },
          });
        } else if (input.roundId !== undefined) {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { requestId: input.requestId, roundId: input.roundId },
          });
        } else {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { requestId: input.requestId },
          });
        }

        await writeDecisionIntent(tx, {
          requestId: input.requestId,
          toStatus: "approved",
          ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
          ...(input.notificationTransitionKey !== undefined
            ? { transitionKey: input.notificationTransitionKey }
            : {}),
        });

        if (input.pushEventId) {
          await enqueuePwaDeliveries(tx, input.clientId, {
            type: "access-approved",
            eventId: input.pushEventId,
          });
        }
        return true;
      }),
    );
  }

  async revokeAccess(input: ClientAgentAccessRevokeTxnInput): Promise<boolean> {
    return runPrismaTransactionWithRetry("client_agent_access_revoke", () =>
      prismaClient.$transaction(async (tx) => {
        const removed = await tx.clientAgentAccess.deleteMany({
          where: {
            clientId: input.clientId,
            agentId: input.agentId,
            ...(input.expectedApprovedAt ? { approvedAt: input.expectedApprovedAt } : {}),
          },
        });
        if (input.expectedApprovedAt && !removed.count) return false;
        const requestFilter = {
          clientId: input.clientId,
          agentId: input.agentId,
          status: "approved" as const,
          ...(input.expectedRevision !== undefined ? { revision: input.expectedRevision } : {}),
          ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
        };
        await tx.clientAgentAccessRequest.updateMany({
          where: requestFilter,
          data: { status: "revoked", decisionReason: input.reason, decidedAt: new Date() },
        });
        if (input.notificationTransitionKey !== undefined && input.requestId !== undefined) {
          await writeDecisionIntent(tx, {
            requestId: input.requestId,
            toStatus: "revoked",
            transitionKey: input.notificationTransitionKey,
            ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
          });
        }
        if (removed.count > 0 && input.pushEventId) {
          await enqueuePwaDeliveries(tx, input.clientId, {
            type: "access-revoked",
            eventId: input.pushEventId,
          });
        }
        return removed.count > 0;
      }),
    );
  }

  async rejectPendingAndConsumeToken(input: ClientAgentAccessRejectTxnInput): Promise<boolean> {
    return runPrismaTransactionWithRetry("client_agent_access_reject", () =>
      prismaClient.$transaction(async (tx) => {
        const updated = await tx.clientAgentAccessRequest.updateMany({
          where: pendingRoundWhere(input.requestId, input),
          data: {
            status: "rejected",
            decidedAt: input.decidedAt,
            decisionReason: input.reason ?? null,
          },
        });
        if (updated.count !== 1) {
          return false;
        }

        if (input.consumeTokenId !== undefined) {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { id: input.consumeTokenId },
          });
        } else if (input.roundId !== undefined) {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { requestId: input.requestId, roundId: input.roundId },
          });
        } else {
          await tx.clientAgentAccessApprovalToken.deleteMany({
            where: { requestId: input.requestId },
          });
        }

        await writeDecisionIntent(tx, {
          requestId: input.requestId,
          toStatus: "rejected",
          ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
          ...(input.notificationTransitionKey !== undefined
            ? { transitionKey: input.notificationTransitionKey }
            : {}),
        });

        return true;
      }),
    );
  }
}
